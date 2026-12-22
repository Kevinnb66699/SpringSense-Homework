// 「笔记」页的文件夹（core/notes.ts）：默认的用到时才建，换文件夹的规则，换了之后旧编号一律不认；
// 文件操作和作业的共用（files / fileHistory / fileMove），作业文件夹是 ''（整个笔记文件夹），不碰 git、不通知看板
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Course, FileNode } from '@shared/types'
import * as fileHistory from '../src/main/core/fileHistory'
import * as fileMove from '../src/main/core/fileMove'
import * as files from '../src/main/core/files'
import { isNotesId, notesFolder, setNotesFolder } from '../src/main/core/notes'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

// 下一次 writeFile 只写进去这些就失败（磁盘满了）
const failWrite = vi.hoisted(() => ({ next: null as string | null }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const writeFile = async (...args: Parameters<typeof real.writeFile>): Promise<void> => {
    if (failWrite.next === null) return real.writeFile(...args)
    const part = failWrite.next
    failWrite.next = null
    await real.writeFile(args[0], part)
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  }
  return { ...real, writeFile }
})

let root = ''
let ctx: TestContext
let defaultDir = ''

beforeEach(() => {
  root = makeTempDir('notes-test-')
  ctx = testContext(root)
  mkdirSync(ctx.paths.home, { recursive: true })
  defaultDir = join(root, 'home', 'SpringSense 笔记')
})
afterEach(async () => {
  await fileHistory.trashHeldFiles(ctx)
  vi.useRealTimers()
  removeDir(root)
})

const put = (dir: string, map: Record<string, string>): void => {
  for (const [rel, content] of Object.entries(map)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), content)
  }
}
/** 树里的路径（文件夹以 / 结尾） */
const paths = (n: FileNode): string[] => (n.children ?? []).flatMap((c) => (c.type === 'dir' ? [`${c.path}/`, ...paths(c)] : [c.path]))
const id = (): string => notesFolder(ctx).id
const own = (name: string): string => {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

describe('笔记文件夹在哪', () => {
  it('默认是个人文件夹里的「SpringSense 笔记」；只是看看不建，新建第一篇时才建', async () => {
    const f = notesFolder(ctx)
    expect(f).toEqual({ id: expect.stringMatching(/^~notes-[0-9a-f]{12}$/), path: defaultDir, name: 'SpringSense 笔记', isDefault: true, missing: false })
    expect(isNotesId(f.id)).toBe(true)
    expect(isNotesId('student__2026-TEST')).toBe(false)
    expect(await files.tree(ctx, f.id, '')).toEqual({ name: 'SpringSense 笔记', path: '', type: 'dir', children: [] })
    expect(existsSync(defaultDir)).toBe(false)
    await fileHistory.create(ctx, f.id, '线代.md', 'file', '')
    expect(existsSync(join(defaultDir, '线代.md'))).toBe(true)
    expect(paths(await files.tree(ctx, f.id, ''))).toEqual(['线代.md'])
  })

  it('换成别的文件夹：记在配置里，编号跟着变；旧编号来保存、撤销的都不认，新的文件夹里什么都没写进去', async () => {
    const old = id()
    await files.write(ctx, old, 'a.md', '旧的')
    const mine = own('我的笔记')
    put(mine, { 'a.md': '新文件夹里的' })
    const f = setNotesFolder(ctx, mine)
    expect(f).toMatchObject({ path: mine, name: '我的笔记', isDefault: false, missing: false })
    expect(f.id).not.toBe(old)
    expect(ctx.config.get().notesFolder).toBe(mine)
    await expect(files.write(ctx, old, 'a.md', '晚到的保存')).rejects.toThrow('笔记文件夹已经换了')
    await expect(files.tree(ctx, old, '')).rejects.toThrow('笔记文件夹已经换了')
    expect(readFileSync(join(mine, 'a.md'), 'utf8')).toBe('新文件夹里的')
    // 用回默认的：编号和原来一样，原来的笔记都在
    expect(setNotesFolder(ctx, null)).toMatchObject({ id: old, isDefault: true })
    expect('notesFolder' in ctx.config.get()).toBe(false)
    expect(await files.read(ctx, old, 'a.md')).toEqual({ kind: 'text', content: '旧的' })
    // 选的就是默认的那个文件夹：当成用回默认的
    expect(setNotesFolder(ctx, defaultDir)).toMatchObject({ id: old, isDefault: true })
  })

  it('默认的文件夹用着的时候不见了（在 Finder 里改了名）：和自己选的一样说找不到，不悄悄另建一个空的；重新建一个才从头开始', async () => {
    const n = id()
    await files.write(ctx, n, 'a.md', '一')
    renameSync(defaultDir, `${defaultDir}-moved`)
    expect(notesFolder(ctx)).toMatchObject({ id: n, isDefault: true, missing: true })
    await expect(files.write(ctx, n, 'a.md', '二', '一')).rejects.toThrow('找不到笔记文件夹')
    await expect(files.read(ctx, n, 'a.md')).rejects.toThrow('找不到笔记文件夹')
    expect(existsSync(defaultDir)).toBe(false)
    renameSync(`${defaultDir}-moved`, defaultDir)
    expect(notesFolder(ctx).missing).toBe(false)
    expect(await files.write(ctx, n, 'a.md', '二', '一')).toBeNull()
    renameSync(defaultDir, `${defaultDir}-moved`)
    expect(setNotesFolder(ctx, null)).toMatchObject({ id: n, missing: false })
    await files.write(ctx, n, 'b.md', '三')
    expect(paths(await files.tree(ctx, n, ''))).toEqual(['b.md'])
  })

  it('自己选的文件夹不见了：说找不到，不在原来的位置另建一个；放回来就又能用', async () => {
    const mine = own('U盘')
    const f = setNotesFolder(ctx, mine)
    renameSync(mine, `${mine}-moved`)
    expect(notesFolder(ctx)).toMatchObject({ id: f.id, missing: true })
    await expect(files.write(ctx, f.id, 'a.md', 'x')).rejects.toThrow(`找不到笔记文件夹：${mine}`)
    await expect(files.tree(ctx, f.id, '')).rejects.toThrow('找不到笔记文件夹')
    expect(existsSync(mine)).toBe(false)
    renameSync(`${mine}-moved`, mine)
    expect(notesFolder(ctx).missing).toBe(false)
    await files.write(ctx, f.id, 'a.md', 'x')
  })

  it('不能选的文件夹：不存在的、不是文件夹、没有权限、整个个人文件夹、应用自己的数据、课程仓库里面', () => {
    writeFileSync(join(root, 'file.txt'), '')
    const repo = own('courses/phy1')
    mkdirSync(join(repo, 'assignment-01'))
    ctx.config.update((c) => void c.courses.push({ id: 'me__phy1', name: '物理', localPath: repo } as Course))
    const locked = own('locked')
    const cases: [unknown, string][] = [
      [undefined, '请选择一个文件夹'],
      ['相对/路径', '请选择一个文件夹'],
      [join(root, 'nope'), '找不到这个文件夹'],
      [join(root, 'file.txt'), '找不到这个文件夹'],
      [ctx.paths.home, '太大了'],
      [root, '太大了'],
      [ctx.paths.userData, '应用自己的数据文件夹'],
      [repo, '课程「物理」的仓库里面'],
      [join(repo, 'assignment-01'), '课程「物理」的仓库里面']
    ]
    for (const [path, message] of cases) expect(() => setNotesFolder(ctx, path), String(path)).toThrow(message)
    chmodSync(locked, 0o500)
    try {
      expect(() => setNotesFolder(ctx, locked)).toThrow('没有权限')
    } finally {
      chmodSync(locked, 0o700)
    }
    expect(notesFolder(ctx).isDefault).toBe(true)
  })

  it('东西太多的文件夹不让选（不显示的不算）', () => {
    const big = own('big')
    mkdirSync(join(big, '.git'))
    for (let i = 0; i < 10_001; i++) writeFileSync(join(big, '.git', String(i)), '')
    expect(setNotesFolder(ctx, big).isDefault).toBe(false)
    mkdirSync(join(big, 'data'))
    for (let i = 0; i < 10_000; i++) writeFileSync(join(big, 'data', String(i)), '')
    expect(() => setNotesFolder(ctx, big)).toThrow('太多了')
  })
})

describe('在别处改过的不盖掉（自动保存带上编辑器上次读到的内容）', () => {
  it('磁盘上还是上次读到的：直接写；已经被改过：那一份另存在旁边，重名的接着编号', async () => {
    const n = id()
    put(defaultDir, { '数学/线代.md': '一', '数学/没有扩展名': '一' })
    expect(await files.write(ctx, n, '数学/线代.md', '一二', '一')).toBeNull()
    put(defaultDir, { '数学/线代.md': '手机上改的' })
    expect(await files.write(ctx, n, '数学/线代.md', '一二三', '一二')).toBe('数学/线代（别处改的）.md')
    expect(readFileSync(join(defaultDir, '数学/线代.md'), 'utf8')).toBe('一二三')
    expect(readFileSync(join(defaultDir, '数学/线代（别处改的）.md'), 'utf8')).toBe('手机上改的')
    put(defaultDir, { '数学/线代.md': '又改了' })
    expect(await files.write(ctx, n, '数学/线代.md', '四', '一二三')).toBe('数学/线代（别处改的）（2）.md')
    put(defaultDir, { '数学/没有扩展名': '二' })
    expect(await files.write(ctx, n, '数学/没有扩展名', '三', '一')).toBe('数学/没有扩展名（别处改的）')
  })

  it('不用另存的：改成了一样的、删掉了、清空了；作业的保存（不带）照旧直接写', async () => {
    const n = id()
    put(defaultDir, { 'a.md': '新' })
    expect(await files.write(ctx, n, 'a.md', '新', '旧')).toBeNull()
    put(defaultDir, { 'a.md': '' })
    expect(await files.write(ctx, n, 'a.md', '新', '旧')).toBeNull()
    expect(await files.write(ctx, n, 'gone.md', '新', '旧')).toBeNull()
    put(defaultDir, { 'a.md': '别处的' })
    expect(await files.write(ctx, n, 'a.md', '新')).toBeNull()
    expect(paths(await files.tree(ctx, n, ''))).toEqual(['a.md', 'gone.md'])
  })

  it('上次自动保存写到一半失败了：剩下的半截是自己写的，不当成别处改的另存', async () => {
    const n = id()
    put(defaultDir, { 'a.md': '一' })
    failWrite.next = '一二'
    await expect(files.write(ctx, n, 'a.md', '一二三', '一')).rejects.toThrow('ENOSPC')
    expect(await files.write(ctx, n, 'a.md', '一二三四', '一')).toBeNull()
    expect(paths(await files.tree(ctx, n, ''))).toEqual(['a.md'])
    // 存好以后别处再改成那半截，就是别处改的了
    put(defaultDir, { 'a.md': '一二' })
    expect(await files.write(ctx, n, 'a.md', '五', '一二三四')).toBe('a（别处改的）.md')
  })

  it('不是 UTF-8 的旧文件（GBK）：不当文本打开，不会被存成乱码；带 BOM 的照常打开', async () => {
    const n = id()
    mkdirSync(defaultDir, { recursive: true })
    const gbk = Buffer.from([0xcf, 0xdf, 0xd0, 0xd4, 0xb4, 0xfa, 0xca, 0xfd])
    writeFileSync(join(defaultDir, '讲义.txt'), gbk)
    expect(await files.read(ctx, n, '讲义.txt')).toEqual({ kind: 'binary', size: 8, notUtf8: true })
    writeFileSync(join(defaultDir, 'bom.md'), '\ufeff线代')
    expect(await files.read(ctx, n, 'bom.md')).toEqual({ kind: 'text', content: '\ufeff线代' })
  })
})

describe('笔记文件夹里正好放着课程仓库', () => {
  let study = ''
  let repo = ''
  beforeEach(() => {
    study = own('Study')
    put(study, { '作业/2026-Math1/assignment-01/README.md': '# 作业', '作业/随笔.md': '', 'a.md': '' })
    repo = join(study, '作业', '2026-Math1')
    ctx.config.update((c) => void c.courses.push({ id: 'me__math1', name: '数学', localPath: repo } as Course))
    setNotesFolder(ctx, study)
  })

  it('装着仓库的文件夹不能删、不能改名、不能移动、不能被替换掉：没提交的作业不会跟着走', async () => {
    const n = id()
    const held = '里面有课程「数学」的仓库'
    const r = await fileHistory.remove(ctx, n, { dir: '', paths: ['作业', 'a.md'] })
    expect(r.removed).toEqual(['a.md'])
    expect(r.failed).toEqual([{ path: '作业', error: expect.stringContaining(held) }])
    await expect(fileHistory.rename(ctx, n, '作业', '旧作业', '')).rejects.toThrow(held)
    mkdirSync(join(study, '归档', '作业'), { recursive: true })
    await expect(fileMove.move(ctx, n, { dir: '', paths: ['作业'], dest: '归档' })).rejects.toThrow(held)
    await expect(fileMove.move(ctx, n, { dir: '', paths: ['归档/作业'], dest: '', resolutions: { '归档/作业': 'replace' } })).rejects.toThrow(held)
    expect(readFileSync(join(repo, 'assignment-01', 'README.md'), 'utf8')).toBe('# 作业')
    // 旁边的笔记照常能动
    await fileHistory.rename(ctx, n, '作业/随笔.md', '作业/日记.md', '')
    expect(existsSync(join(study, '作业', '日记.md'))).toBe(true)
  })

  it('仓库里面的不从笔记页读写、新建、移进去（笔记里写了指向它的链接也一样）', async () => {
    const n = id()
    const own = '这是课程「数学」的仓库'
    const readme = '作业/2026-Math1/assignment-01/README.md'
    await expect(files.read(ctx, n, readme)).rejects.toThrow(own)
    await expect(files.write(ctx, n, readme, 'x', '# 作业')).rejects.toThrow(own)
    await expect(fileHistory.create(ctx, n, '作业/2026-Math1/x.md', 'file', '')).rejects.toThrow(own)
    await expect(fileMove.move(ctx, n, { dir: '', paths: ['a.md'], dest: '作业/2026-Math1' })).rejects.toThrow(own)
    expect(readFileSync(join(study, readme), 'utf8')).toBe('# 作业')
  })
})

describe('笔记里的文件操作', () => {
  it('里面有没权限打开的文件夹：当成空的，别的照常显示', async () => {
    put(defaultDir, { 'a.md': '', '锁着/b.md': '' })
    chmodSync(join(defaultDir, '锁着'), 0o000)
    try {
      expect(paths(await files.tree(ctx, id(), ''))).toEqual(['锁着/', 'a.md'])
    } finally {
      chmodSync(join(defaultDir, '锁着'), 0o700)
    }
  })

  it('读一篇笔记不会把删掉的默认文件夹又建出来', async () => {
    await expect(files.read(ctx, id(), 'a.md')).rejects.toThrow('文件不存在或已被删除')
    expect(existsSync(defaultDir)).toBe(false)
  })

  it('文件树：没有 git 标记，不显示以 . 开头的和正好放在里面的课程仓库', async () => {
    const mine = own('vault')
    put(mine, { '数学/线代.md': '', '灵感.md': '', '.obsidian/app.json': '{}', '数学/.hidden.md': '', 'phy1/README.md': '' })
    ctx.config.update((c) => void c.courses.push({ id: 'me__phy1', name: '物理', localPath: join(mine, 'phy1') } as Course))
    setNotesFolder(ctx, mine)
    const t = await files.tree(ctx, id(), '')
    expect(paths(t)).toEqual(['数学/', '数学/线代.md', '灵感.md'])
    expect(JSON.stringify(t)).not.toContain('gitStatus')
  })

  it('最外层就是撤销历史的范围：新建、改名、移动、删除都能一步一步撤销、重做', async () => {
    const n = id()
    await fileHistory.create(ctx, n, '数学', 'dir', '')
    await fileHistory.create(ctx, n, 'a.md', 'file', '')
    await files.write(ctx, n, 'a.md', '内容')
    await fileHistory.rename(ctx, n, 'a.md', '线代.md', '')
    const m = await fileMove.move(ctx, n, { dir: '', paths: ['线代.md'], dest: '数学' })
    expect(m.moved).toMatchObject([{ from: '线代.md', to: '数学/线代.md' }])
    // 移回最外层（dest 是 ''）
    expect((await fileMove.move(ctx, n, { dir: '', paths: ['数学/线代.md'], dest: '' })).moved).toMatchObject([{ from: '数学/线代.md', to: '线代.md' }])
    const r = await fileHistory.remove(ctx, n, { dir: '', paths: ['线代.md'] })
    expect(r.removed).toEqual(['线代.md'])
    expect(paths(await files.tree(ctx, n, ''))).toEqual(['数学/'])

    const undo = async (): Promise<string[]> => {
      const step = (await fileHistory.peek(ctx, n, '')).undo!
      await fileHistory.undo(ctx, n, '', step.id)
      return paths(await files.tree(ctx, n, ''))
    }
    expect(await undo()).toEqual(['数学/', '线代.md'])
    expect(await undo()).toEqual(['数学/', '数学/线代.md'])
    expect(await undo()).toEqual(['数学/', '线代.md'])
    expect(await undo()).toEqual(['数学/', 'a.md'])
    expect(readFileSync(join(defaultDir, 'a.md'), 'utf8')).toBe('内容')
    const step = (await fileHistory.peek(ctx, n, '')).redo!
    await fileHistory.redo(ctx, n, '', step.id)
    expect(paths(await files.tree(ctx, n, ''))).toEqual(['数学/', '线代.md'])
  })

  it('撤销时最外层已经有同名的：说「笔记文件夹」，不覆盖', async () => {
    const n = id()
    put(defaultDir, { 'a.md': '原来的' })
    await fileHistory.remove(ctx, n, { dir: '', paths: ['a.md'] })
    put(defaultDir, { 'a.md': '后来的' })
    const step = (await fileHistory.peek(ctx, n, '')).undo!
    const r = await fileHistory.undo(ctx, n, '', step.id).catch((err: Error) => ({ failed: [{ error: err.message }] }))
    expect(JSON.stringify(r.failed)).toContain('「笔记文件夹」里已经有「a.md」了')
    expect(readFileSync(join(defaultDir, 'a.md'), 'utf8')).toBe('后来的')
  })

  it('粘贴的图片存到最外层那个文件夹的 assets/；最外层的笔记存到 assets/', async () => {
    const n = id()
    const data = new Uint8Array([1])
    expect(await files.saveImage(ctx, n, 'a.md', 'x.png', data)).toMatchObject({ path: expect.stringMatching(/^assets\//), relativePath: expect.stringMatching(/^assets\//) })
    expect(await files.saveImage(ctx, n, '数学/第一章/b.md', 'x.png', data)).toMatchObject({
      path: expect.stringMatching(/^数学\/assets\//),
      relativePath: expect.stringMatching(/^\.\.\/assets\//)
    })
  })

  it('从 Finder 拖进来：复制到最外层或子文件夹，重名自动改名；没有 GitHub 的 100MB 限制；不查 git', async () => {
    const n = id()
    const src = own('src')
    put(src, { '讲义.pdf': 'pdf' })
    const run = vi.spyOn(ctx.git, 'run')
    expect((await files.importPaths(ctx, n, '', [join(src, '讲义.pdf')])).items).toEqual([{ path: '讲义.pdf', type: 'file' }])
    expect((await files.importPaths(ctx, n, '', [join(src, '讲义.pdf')])).items[0]).toMatchObject({ renamedFrom: '讲义.pdf' })
    expect((await files.importData(ctx, n, '', '大.bin', new Uint8Array(100 * 1024 * 1024 + 1))).items).toEqual([{ path: '大.bin', type: 'file' }])
    expect(run).not.toHaveBeenCalled()
  })

  it('路径只能在笔记文件夹里，也不能经过指到外面的符号链接', async () => {
    const n = id()
    put(defaultDir, { 'a.md': '' })
    put(own('outside'), { 'secret.txt': 's' })
    symlinkSync(join(root, 'outside'), join(defaultDir, 'link'))
    await expect(files.read(ctx, n, '../outside/secret.txt')).rejects.toThrow('非法路径')
    await expect(files.read(ctx, n, 'link/secret.txt')).rejects.toThrow()
    await expect(files.write(ctx, n, 'link/new.txt', 'x')).rejects.toThrow()
    expect(existsSync(join(root, 'outside', 'new.txt'))).toBe(false)
  })

  it('保存、新建笔记不通知看板（作业没有变）', async () => {
    vi.useFakeTimers()
    await files.write(ctx, id(), 'a.md', 'x')
    await fileHistory.create(ctx, id(), 'b.md', 'file', '')
    await vi.advanceTimersByTimeAsync(3000)
    expect(ctx.events).toEqual([])
  })
})
