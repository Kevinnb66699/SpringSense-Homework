import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Course, FileNode } from '@shared/types'
import { withWorktreeLock } from '../src/main/core/context'
import * as fileHistory from '../src/main/core/fileHistory'
import * as files from '../src/main/core/files'
import { statusEntries } from '../src/main/core/repo'
import { submit } from '../src/main/core/submit'
import {
  cloneFixtureCourse,
  createCourseFixture,
  DEFAULT_COURSE_FILES,
  git,
  makeTempDir,
  removeDir,
  testContext,
  writeLocal,
  type TestContext
} from './helpers/fixtures'

describe('resolveInRepo', () => {
  const course = { localPath: '/repo' } as Course

  it.each(['', '.', './', '/etc/passwd', '..', '../x', 'a/../../x', '.git', '.git/config', 'a/.GIT/HEAD', 'a\\..\\..\\x', 'C:/x', 'a\0b'])(
    'rejects %j',
    (p) => {
      expect(() => files.resolveInRepo(course, p)).toThrow('非法路径')
    }
  )

  it('accepts paths inside the repo', () => {
    expect(files.resolveInRepo(course, 'assignment-01/我的 答案.md')).toBe(join('/repo', 'assignment-01', '我的 答案.md'))
    expect(files.resolveInRepo(course, './a/../b.md')).toBe(join('/repo', 'b.md'))
    expect(files.resolveInRepo(course, 'assignment-01/')).toBe(join('/repo', 'assignment-01'))
    expect(files.resolveInRepo(course, '.gitignore')).toBe(join('/repo', '.gitignore'))
    expect(files.resolveInRepo(course, '', true)).toBe('/repo')
  })
})

describe('files on a fixture course', () => {
  let root = ''
  let ctx: TestContext
  let course: Course
  const NOW = new Date(2026, 9, 16, 9, 30, 5) // 本地时间 2026-10-16 09:30:05

  afterEach(() => {
    vi.useRealTimers()
    removeDir(root)
  })

  async function setup(): Promise<void> {
    root = makeTempDir('files-test-')
    const fx = await createCourseFixture(root, {
      ...DEFAULT_COURSE_FILES,
      'assignment-01/template.md': '模板\n',
      'assignment-01/data/input.txt': '1 2 3\n'
    })
    ctx = testContext(root, { now: () => NOW })
    course = await cloneFixtureCourse(ctx, fx)
  }

  const names = (n: FileNode): string[] => (n.children ?? []).map((c) => c.name)
  const child = (n: FileNode, name: string): FileNode => n.children!.find((c) => c.name === name)!

  it('tree: sorting, chinese names, git status, deleted tracked files, skips .DS_Store', async () => {
    await setup()
    writeLocal(course, {
      'assignment-01/答案 10.md': 'b',
      'assignment-01/答案 2.md': 'a',
      'assignment-01/图片/a.png': 'x',
      'assignment-01/.DS_Store': 'x',
      'assignment-01/template.md': '改了\n',
      'assignment-01/README.md': null
    })
    rmSync(join(course.localPath, 'assignment-01/data'), { recursive: true })

    const t = await files.tree(ctx, course.id, 'assignment-01')
    expect(t).toMatchObject({ name: 'assignment-01', path: 'assignment-01', type: 'dir' })
    // SPEC 规定的 zh-CN 排序：目录在前；中文排在拉丁字母前；数字按数值比较
    expect(names(t)).toEqual(['图片', 'data', '答案 2.md', '答案 10.md', 'README.md', 'template.md'])
    expect(child(t, 'data')).toEqual({
      name: 'data',
      path: 'assignment-01/data',
      type: 'dir',
      children: [{ name: 'input.txt', path: 'assignment-01/data/input.txt', type: 'file', gitStatus: 'deleted' }]
    })
    expect(child(t, '图片').children).toEqual([{ name: 'a.png', path: 'assignment-01/图片/a.png', type: 'file', size: 1, gitStatus: 'untracked' }])
    expect(child(t, 'README.md')).toMatchObject({ type: 'file', gitStatus: 'deleted' })
    expect(child(t, 'template.md')).toMatchObject({ gitStatus: 'modified', size: Buffer.byteLength('改了\n') })
    expect(child(t, '答案 2.md')).toMatchObject({ path: 'assignment-01/答案 2.md', size: 1, gitStatus: 'untracked' })

    const whole = await files.tree(ctx, course.id, '')
    expect(whole.path).toBe('')
    expect(names(whole)).toEqual(['assignment-01', 'assignment-02', 'CODE', 'README.md'])
    expect(child(whole, 'README.md').gitStatus).toBeUndefined()
    await expect(files.tree(ctx, course.id, '../')).rejects.toThrow('非法路径')
  })

  it('tree: Thumbs.db、desktop.ini 这类系统放的新文件照常显示，但不标新文件（和提交面板一样不算改动）；提交过的改了照常标', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/旧/Thumbs.db': 'x' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', '以前提交过的'])
    writeLocal(course, { 'assignment-01/图片/Thumbs.db': 'x', 'assignment-01/图片/desktop.ini': 'x', 'assignment-01/旧/Thumbs.db': 'y' })
    const t = await files.tree(ctx, course.id, 'assignment-01')
    expect(child(t, '图片').children!.map((c) => [c.name, c.gitStatus])).toEqual([
      ['desktop.ini', undefined],
      ['Thumbs.db', undefined]
    ])
    expect(child(child(t, '旧'), 'Thumbs.db').gitStatus).toBe('modified')
  })

  it('read: text, binary, large and missing files', async () => {
    await setup()
    writeFileSync(join(course.localPath, 'assignment-01/bin.dat'), Buffer.from([1, 2, 0, 3]))
    writeFileSync(join(course.localPath, 'assignment-01/big.txt'), Buffer.alloc(5 * 1024 * 1024 + 1, 97))
    expect(await files.read(ctx, course.id, 'assignment-01/README.md')).toEqual({ kind: 'text', content: DEFAULT_COURSE_FILES['assignment-01/README.md'] })
    expect(await files.read(ctx, course.id, 'assignment-01/bin.dat')).toEqual({ kind: 'binary', size: 4 })
    expect(await files.read(ctx, course.id, 'assignment-01/big.txt')).toEqual({ kind: 'binary', size: 5 * 1024 * 1024 + 1 })
    await expect(files.read(ctx, course.id, 'assignment-01/nope.md')).rejects.toThrow('文件不存在')
    await expect(files.read(ctx, course.id, 'assignment-01')).rejects.toThrow('文件不存在')
    await expect(files.read(ctx, course.id, '.git/config')).rejects.toThrow('非法路径')
  })

  it('write: creates parent dirs and notifies after a 1s debounce', async () => {
    await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await files.write(ctx, course.id, 'assignment-01/新建/答案.md', '# 你好\n')
    await files.write(ctx, course.id, 'assignment-01/新建/答案.md', '# 你好！\n')
    expect(readFileSync(join(course.localPath, 'assignment-01/新建/答案.md'), 'utf8')).toBe('# 你好！\n')
    vi.advanceTimersByTime(999)
    expect(ctx.events).toEqual([])
    vi.advanceTimersByTime(1)
    vi.useRealTimers()
    await vi.waitFor(() => expect(ctx.events.filter((e) => e.type === 'assignments-changed')).toHaveLength(1))
    await vi.waitFor(() => expect(ctx.events.some((e) => e.type === 'course-status')).toBe(true))
  })

  it('create, rename and remove (removed items are held, not trashed)', async () => {
    await setup()
    await files.create(ctx, course.id, 'assignment-01/sub/new.md', 'file')
    await files.create(ctx, course.id, 'assignment-01/空文件夹', 'dir')
    expect(readFileSync(join(course.localPath, 'assignment-01/sub/new.md'), 'utf8')).toBe('')
    expect(existsSync(join(course.localPath, 'assignment-01/空文件夹'))).toBe(true)
    await expect(files.create(ctx, course.id, 'assignment-01/README.md', 'file')).rejects.toThrow('已存在同名文件或文件夹')
    await expect(files.create(ctx, course.id, 'assignment-01/sub', 'dir')).rejects.toThrow('已存在同名文件或文件夹')

    await files.rename(ctx, course.id, 'assignment-01/sub/new.md', 'assignment-01/moved/答案.md')
    expect(existsSync(join(course.localPath, 'assignment-01/moved/答案.md'))).toBe(true)
    expect(existsSync(join(course.localPath, 'assignment-01/sub/new.md'))).toBe(false)
    await expect(files.rename(ctx, course.id, 'assignment-01/moved/答案.md', 'assignment-01/README.md')).rejects.toThrow('已存在同名文件或文件夹')
    await expect(files.rename(ctx, course.id, 'assignment-01/nope.md', 'assignment-01/x.md')).rejects.toThrow('文件不存在')
    // 只改大小写
    await files.rename(ctx, course.id, 'assignment-01/template.md', 'assignment-01/Template.md')
    expect(readdirSync(join(course.localPath, 'assignment-01'))).toContain('Template.md')

    const remove = (paths: string[]) => fileHistory.remove(ctx, course.id, { dir: 'assignment-01', paths })
    expect(await remove(['assignment-01/moved'])).toMatchObject({ removed: ['assignment-01/moved'], failed: [] })
    expect(existsSync(join(course.localPath, 'assignment-01/moved'))).toBe(false)
    expect(ctx.trashed).toEqual([])
    expect((await remove(['assignment-01/moved'])).failed).toEqual([{ path: 'assignment-01/moved', error: '「moved」已经不在了（可能在别的程序里移动或删除了）' }])
    await expect(remove([''])).rejects.toThrow('非法路径')
  })

  it('saveImage: naming and paths relative to the markdown file', async () => {
    await setup()
    const data = new Uint8Array([137, 80, 78, 71])
    const p = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${NOW.getFullYear()}${p(NOW.getMonth() + 1)}${p(NOW.getDate())}-${p(NOW.getHours())}${p(NOW.getMinutes())}${p(NOW.getSeconds())}`

    const a = await files.saveImage(ctx, course.id, 'assignment-01/README.md', 'image.png', data)
    expect(a).toEqual({ path: `assignment-01/assets/image-${stamp}.png`, relativePath: `assets/image-${stamp}.png` })
    expect(new Uint8Array(readFileSync(join(course.localPath, a.path)))).toEqual(data)

    const b = await files.saveImage(ctx, course.id, 'assignment-01/README.md', 'image', data)
    expect(b.path).toBe(`assignment-01/assets/image-${stamp}-1.png`)
    const c = await files.saveImage(ctx, course.id, 'assignment-01/README.md', '剪贴板', data)
    expect(c.path).toBe(`assignment-01/assets/image-${stamp}-2.png`)

    const d = await files.saveImage(ctx, course.id, 'assignment-01/sub/deep/answer.md', 'my pic (1).PNG', data)
    expect(d).toEqual({ path: 'assignment-01/assets/my-pic-1.PNG', relativePath: '../../assets/my-pic-1.PNG' })
    const e = await files.saveImage(ctx, course.id, 'assignment-01/sub/answer.md', '求导 图（2）', data)
    expect(e).toEqual({ path: 'assignment-01/assets/求导-图-2.png', relativePath: '../assets/求导-图-2.png' })
    const f = await files.saveImage(ctx, course.id, 'notes.md', '../../evil.png', data)
    expect(f).toEqual({ path: 'assets/evil.png', relativePath: 'assets/evil.png' })
    await expect(files.saveImage(ctx, course.id, '../x.md', 'a.png', data)).rejects.toThrow('非法路径')
  })

  it.runIf(process.platform !== 'win32')('symlinks that lead outside the repo are rejected for read and write', async () => {
    await setup()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'SECRET')
    const a1 = join(course.localPath, 'assignment-01')
    symlinkSync('../../../../outside/secret.txt', join(a1, 'link.md')) // 相对链接，同仓库里提交的一样
    symlinkSync(outside, join(a1, 'assets')) // 图片目录被换成指向仓库外的链接
    symlinkSync(join(outside, 'created-by-app.md'), join(a1, 'dangling.md')) // 悬空链接：写入会在仓库外新建文件
    symlinkSync('README.md', join(a1, 'inside.md')) // 仓库内的链接照常可用
    expect(readFileSync(join(a1, 'link.md'), 'utf8')).toBe('SECRET') // 链接本身确实通到仓库外

    await expect(files.read(ctx, course.id, 'assignment-01/link.md')).rejects.toThrow('非法路径')
    await expect(files.write(ctx, course.id, 'assignment-01/link.md', 'answer')).rejects.toThrow('非法路径')
    await expect(files.write(ctx, course.id, 'assignment-01/dangling.md', 'answer')).rejects.toThrow('非法路径')
    await expect(files.create(ctx, course.id, 'assignment-01/assets/new.md', 'file')).rejects.toThrow('非法路径')
    await expect(files.saveImage(ctx, course.id, 'assignment-01/README.md', 'a.png', new Uint8Array([1]))).rejects.toThrow('非法路径')
    await expect(files.tree(ctx, course.id, 'assignment-01/assets')).rejects.toThrow('非法路径')
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('SECRET')
    expect(readdirSync(outside)).toEqual(['secret.txt'])

    expect(await files.read(ctx, course.id, 'assignment-01/inside.md')).toEqual({ kind: 'text', content: DEFAULT_COURSE_FILES['assignment-01/README.md'] })
  })

  it('write, create, rename, remove and saveImage wait for the worktree lock (no interleaving with sync)', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/old.md': 'x', 'assignment-01/bye.md': 'x' })
    let release!: () => void
    const held = withWorktreeLock(ctx, course.id, () => new Promise<void>((r) => (release = r)))
    const ops = [
      files.write(ctx, course.id, 'assignment-01/w.md', 'w'),
      files.create(ctx, course.id, 'assignment-01/c.md', 'file'),
      files.rename(ctx, course.id, 'assignment-01/old.md', 'assignment-01/new.md'),
      fileHistory.remove(ctx, course.id, { dir: 'assignment-01', paths: ['assignment-01/bye.md'] }),
      files.saveImage(ctx, course.id, 'assignment-01/README.md', 'shot.png', new Uint8Array([1]))
    ]
    await new Promise((r) => setTimeout(r, 50))
    const p = (rel: string): string => join(course.localPath, rel)
    expect([p('assignment-01/w.md'), p('assignment-01/c.md'), p('assignment-01/new.md'), p('assignment-01/assets/shot.png')].map(existsSync)).toEqual([
      false,
      false,
      false,
      false
    ])
    expect(existsSync(p('assignment-01/bye.md'))).toBe(true)
    release()
    await held
    await Promise.all(ops)
    expect([p('assignment-01/w.md'), p('assignment-01/c.md'), p('assignment-01/new.md'), p('assignment-01/assets/shot.png')].map(existsSync)).toEqual([
      true,
      true,
      true,
      true
    ])
    expect(existsSync(p('assignment-01/bye.md'))).toBe(false)
  })

  it('write, create, rename, remove and saveImage do not wait for the course lock', async () => {
    await setup()
    writeLocal(course, { 'assignment-01/old.md': 'x', 'assignment-01/bye.md': 'x' })
    let release!: () => void
    const held = ctx.withCourseLock(course.id, () => new Promise<void>((r) => (release = r)))
    await files.write(ctx, course.id, 'assignment-01/w.md', 'w')
    await files.create(ctx, course.id, 'assignment-01/c.md', 'file')
    await files.rename(ctx, course.id, 'assignment-01/old.md', 'assignment-01/new.md')
    await fileHistory.remove(ctx, course.id, { dir: 'assignment-01', paths: ['assignment-01/bye.md'] })
    await files.saveImage(ctx, course.id, 'assignment-01/README.md', 'shot.png', new Uint8Array([1]))
    expect(existsSync(join(course.localPath, 'assignment-01/assets/shot.png'))).toBe(true)
    release()
    await held
  })

  it('a save completes while a push is stalled on the network', async () => {
    await setup()
    let pushing!: () => void
    const pushStarted = new Promise<void>((r) => (pushing = r))
    let unblock!: () => void
    const network = new Promise<void>((r) => (unblock = r))
    const run = ctx.git.run
    ctx.git.run = async (args, opts) => {
      if (args[0] === 'push') {
        pushing()
        await network
      }
      return run(args, opts)
    }
    writeLocal(course, { 'assignment-01/answer.md': 'v1' })
    const submitting = submit(ctx, course.id, { paths: ['assignment-01/answer.md'], message: 'answer' })
    await pushStarted
    const saved = await Promise.race([
      files.write(ctx, course.id, 'assignment-01/answer.md', 'v2').then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 3000))
    ])
    expect(saved).toBe(true)
    expect(readFileSync(join(course.localPath, 'assignment-01/answer.md'), 'utf8')).toBe('v2')
    unblock()
    expect(await submitting).toMatchObject({ committed: true, pushed: true })
    expect((await git(course.localPath, ['show', 'HEAD:assignment-01/answer.md'])).toString()).toBe('v1')
  })

  it.runIf(process.platform !== 'win32')('symlinks that point outside the repo or nowhere can still be renamed and removed', async () => {
    await setup()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    const a1 = join(course.localPath, 'assignment-01')
    symlinkSync(outside, join(a1, 'shared')) // 指到仓库外的文件夹
    symlinkSync('../../../../missing/data.csv', join(a1, 'dangling.csv')) // 悬空
    await expect(files.write(ctx, course.id, 'assignment-01/shared/x.md', 'x')).rejects.toThrow('非法路径')

    await files.rename(ctx, course.id, 'assignment-01/shared', 'assignment-01/shared-old')
    expect(lstatSync(join(a1, 'shared-old')).isSymbolicLink()).toBe(true)
    const remove = (paths: string[]) => fileHistory.remove(ctx, course.id, { dir: 'assignment-01', paths })
    expect((await remove(['assignment-01/shared-old', 'assignment-01/dangling.csv'])).removed).toEqual(['assignment-01/shared-old', 'assignment-01/dangling.csv'])
    expect(readdirSync(a1)).not.toContain('dangling.csv')
    expect(readdirSync(a1)).not.toContain('shared-old')
    expect(existsSync(outside)).toBe(true) // 只移走链接本身
    // 父目录经链接指到仓库外的仍然拒绝
    symlinkSync(outside, join(a1, 'shared'))
    writeFileSync(join(outside, 'inner.md'), 'x')
    expect((await remove(['assignment-01/shared/inner.md'])).failed).toEqual([{ path: 'assignment-01/shared/inner.md', error: '不能经过符号链接（替身）移动' }])
    expect(readdirSync(outside)).toContain('inner.md')
    await expect(files.rename(ctx, course.id, 'assignment-01/README.md', 'assignment-01/shared/README.md')).rejects.toThrow('非法路径')
  })
})

describe('添加到 .gitignore', () => {
  it('gitignoreEntry：从仓库根目录算、只匹配这一个路径；通配符和结尾的空格转义，文件夹后面加 /', () => {
    expect(files.gitignoreEntry('assignment-01/答案.md', false)).toBe('/assignment-01/答案.md')
    expect(files.gitignoreEntry('assignment-01/data', true)).toBe('/assignment-01/data/')
    expect(files.gitignoreEntry('a1/[ab].txt', false)).toBe(String.raw`/a1/\[ab].txt`)
    expect(files.gitignoreEntry('a1/s*x?y', false)).toBe(String.raw`/a1/s\*x\?y`)
    expect(files.gitignoreEntry(String.raw`a1/back\slash`, false)).toBe(String.raw`/a1/back\\slash`)
    expect(files.gitignoreEntry('a1/trail  ', false)).toBe(String.raw`/a1/trail\ \ `)
    expect(files.gitignoreEntry('a1/a b.md', false)).toBe('/a1/a b.md')
    // 规则以 / 开头：# 和 ! 不在行首，不是注释也不是取反
    expect(files.gitignoreEntry('a1/#hash', false)).toBe('/a1/#hash')
    expect(files.gitignoreEntry('a1/!bang', false)).toBe('/a1/!bang')
  })

  describe('on a fixture course', () => {
    let root = ''
    let ctx: TestContext
    let course: Course
    afterEach(() => removeDir(root))

    async function setup(): Promise<void> {
      root = makeTempDir('gitignore-test-')
      const fx = await createCourseFixture(root, { ...DEFAULT_COURSE_FILES, 'assignment-01/data/input.txt': '1 2 3\n' })
      ctx = testContext(root)
      course = await cloneFixtureCourse(ctx, fx)
    }
    const untracked = async (): Promise<string[]> =>
      (await statusEntries(ctx, course.localPath))
        .filter((e) => e.status === 'untracked')
        .map((e) => e.path)
        .sort()
    const gitignore = (): string => readFileSync(join(course.localPath, '.gitignore'), 'utf8')

    it('特殊的名字也只忽略它自己（用真的 git 检查），文件夹整个忽略；没有 .gitignore 就新建', async () => {
      await setup()
      const special = ['a b ', '#hash', '!bang', '[ab].txt', 'star*x', 'q?x', 'trail ', '中文 文件.md', 'sub/x y.md']
      // 规则没转义好的话会被一起忽略的
      const decoys = ['a.txt', 'b.txt', 'star-x', 'qzx', 'trail', 'a b', 'sub/xy.md', 'dir 1/k.md']
      writeLocal(course, Object.fromEntries([...special, ...decoys, 'dir [1]/k.md'].map((n) => [`assignment-01/${n}`, 'x'])))
      for (const n of special) expect(await files.addToGitignore(ctx, course.id, `assignment-01/${n}`)).toEqual({ already: false })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/dir [1]')).toEqual({ already: false })
      expect(await untracked()).toEqual([...decoys.map((n) => `assignment-01/${n}`), '.gitignore'].sort())
      expect(gitignore().split('\n')).toEqual([...special.map((n) => files.gitignoreEntry(`assignment-01/${n}`, false)), String.raw`/assignment-01/dir \[1]/`, ''])
      expect(gitignore()).toContain(String.raw`/assignment-01/\[ab].txt` + '\n' + String.raw`/assignment-01/star\*x` + '\n')
    })

    it('原来的 .gitignore 一个字节不动：没有结尾换行先补上，CRLF 的接着用 CRLF', async () => {
      await setup()
      writeLocal(course, { '.gitignore': '*.log', 'assignment-01/a.md': 'a', 'assignment-01/b.md': 'b' })
      await files.addToGitignore(ctx, course.id, 'assignment-01/a.md')
      expect(gitignore()).toBe('*.log\n/assignment-01/a.md\n')
      writeLocal(course, { '.gitignore': '# 老师的\r\n*.log' })
      await files.addToGitignore(ctx, course.id, 'assignment-01/b.md')
      expect(gitignore()).toBe('# 老师的\r\n*.log\r\n/assignment-01/b.md\r\n')
    })

    it('已经被忽略的不重复加：被别的规则忽略的文件、被忽略的文件夹和里面的文件、加过一次的', async () => {
      await setup()
      writeLocal(course, { '.gitignore': '*.log\n/assignment-01/build/\n', 'assignment-01/run.log': 'x', 'assignment-01/build/sub/a.o': 'x', 'assignment-01/c.md': 'c' })
      const before = gitignore()
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/run.log')).toEqual({ already: true })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/build')).toEqual({ already: true })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/build/sub')).toEqual({ already: true })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/build/sub/a.o')).toEqual({ already: true })
      expect(gitignore()).toBe(before)
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/c.md')).toEqual({ already: false })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/c.md')).toEqual({ already: true })
      expect(gitignore()).toBe(`${before}/assignment-01/c.md\n`)
    })

    it('文件夹里碰巧全是被别的规则忽略的文件：照样给文件夹加一条，之后放进去的新文件也被忽略', async () => {
      await setup()
      writeLocal(course, { '.gitignore': '*.log\n', 'assignment-01/output/run.log': 'x' })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/output')).toEqual({ already: false })
      expect(gitignore()).toBe('*.log\n/assignment-01/output/\n')
      writeLocal(course, { 'assignment-01/output/result.csv': 'x' })
      expect(await untracked()).toEqual(['.gitignore'])
    })

    it('只是暂存了、还没提交过的（如提交失败后留下的）：移出暂存区（文件留着）再加规则，不说「已经提交过了」', async () => {
      await setup()
      writeLocal(course, { 'assignment-01/a.csv': 'x', 'assignment-01/out/b.csv': 'y' })
      await git(course.localPath, ['add', '-A'])
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/a.csv')).toEqual({ already: false })
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/out')).toEqual({ already: false })
      expect(gitignore()).toBe('/assignment-01/a.csv\n/assignment-01/out/\n')
      expect((await git(course.localPath, ['ls-files', 'assignment-01'])).split('\n').filter(Boolean)).toEqual(['assignment-01/README.md', 'assignment-01/data/input.txt'])
      expect(readFileSync(join(course.localPath, 'assignment-01/a.csv'), 'utf8')).toBe('x')
      expect(await untracked()).toEqual(['.gitignore'])
    })

    it('不能忽略的：提交过的文件和含有提交过的文件的文件夹、.gitignore 本身、不存在的、仓库外和 .git 里的', async () => {
      await setup()
      writeLocal(course, { 'assignment-01/data/new.csv': 'x', 'assignment-01/.gitignore': '' })
      await expect(files.addToGitignore(ctx, course.id, 'assignment-01/README.md')).rejects.toThrow(
        '「README.md」已经提交过了，加到 .gitignore 也不会把它从作业库里去掉'
      )
      await expect(files.addToGitignore(ctx, course.id, 'assignment-01/data')).rejects.toThrow('「data」里有已经提交过的文件，加到 .gitignore 也不会把它们从作业库里去掉')
      await expect(files.addToGitignore(ctx, course.id, 'assignment-01/.gitignore')).rejects.toThrow('.gitignore 本身不能加进 .gitignore')
      await expect(files.addToGitignore(ctx, course.id, '.gitignore')).rejects.toThrow('.gitignore 本身不能加进 .gitignore')
      await expect(files.addToGitignore(ctx, course.id, 'assignment-01/nope.md')).rejects.toThrow('文件不存在')
      await expect(files.addToGitignore(ctx, course.id, '../x')).rejects.toThrow('非法路径')
      await expect(files.addToGitignore(ctx, course.id, 'assignment-01/.git')).rejects.toThrow('非法路径')
      expect(existsSync(join(course.localPath, '.gitignore'))).toBe(false)
      expect(await files.addToGitignore(ctx, course.id, 'assignment-01/data/new.csv')).toEqual({ already: false })
    })

    it('在工作区锁内写（不会插进同步的暂存和恢复中间），写完通知刷新', async () => {
      await setup()
      writeLocal(course, { 'assignment-01/a.md': 'a' })
      let release!: () => void
      const held = withWorktreeLock(ctx, course.id, () => new Promise<void>((r) => (release = r)))
      const adding = files.addToGitignore(ctx, course.id, 'assignment-01/a.md')
      await new Promise((r) => setTimeout(r, 50))
      expect(existsSync(join(course.localPath, '.gitignore'))).toBe(false)
      release()
      await held
      await adding
      expect(gitignore()).toBe('/assignment-01/a.md\n')
      await vi.waitFor(() => expect(ctx.events).toContainEqual({ type: 'assignments-changed' }), { timeout: 3000 })
    })
  })
})
