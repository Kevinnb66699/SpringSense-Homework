// 复制进文件树（从 Finder 拖进来 / 粘贴）：files.importPaths（本地路径）与 files.importData（没有路径的文件内容）
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Course } from '@shared/types'
import { withWorktreeLock } from '../src/main/core/context'
import * as files from '../src/main/core/files'
import { cloneFixtureCourse, createCourseFixture, DEFAULT_COURSE_FILES, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

describe('importPaths / importData', () => {
  let root = ''
  let ctx: TestContext
  let course: Course
  /** 电脑上（仓库外）要拖进来的文件 */
  let desk = ''

  afterEach(() => {
    removeDir(root)
  })

  async function setup(): Promise<void> {
    root = makeTempDir('file-import-')
    const fx = await createCourseFixture(root, { ...DEFAULT_COURSE_FILES, 'assignment-01/data/input.txt': '1 2 3\n' })
    ctx = testContext(root)
    course = await cloneFixtureCourse(ctx, fx)
    desk = join(root, 'Desktop')
    mkdirSync(desk)
  }

  /** 在「桌面」上建文件：内容为 null 时建文件夹 */
  const onDesk = (entries: Record<string, string | null>): void => {
    for (const [rel, content] of Object.entries(entries)) {
      if (content === null) mkdirSync(join(desk, rel), { recursive: true })
      else {
        mkdirSync(join(desk, rel, '..'), { recursive: true })
        writeFileSync(join(desk, rel), content)
      }
    }
  }
  const repoFile = (rel: string): string => readFileSync(join(course.localPath, rel), 'utf8')
  const repoHas = (rel: string): boolean => existsSync(join(course.localPath, rel))

  it('复制文件和整个文件夹（含子文件夹）到选中的文件夹，新文件在树里是未提交的新文件', async () => {
    await setup()
    onDesk({ '答案.md': '# 我的答案\n', '资料/图 1.png': 'png', '资料/代码/main.py': 'print(1)\n', '资料/空文件夹': null })
    const r = await files.importPaths(ctx, course.id, 'assignment-01/data', [join(desk, '答案.md'), join(desk, '资料')])
    expect(r).toEqual({
      items: [
        { path: 'assignment-01/data/答案.md', type: 'file' },
        { path: 'assignment-01/data/资料', type: 'dir' }
      ],
      skipped: []
    })
    expect(repoFile('assignment-01/data/答案.md')).toBe('# 我的答案\n')
    expect(repoFile('assignment-01/data/资料/图 1.png')).toBe('png')
    expect(repoFile('assignment-01/data/资料/代码/main.py')).toBe('print(1)\n')
    expect(readdirSync(join(course.localPath, 'assignment-01/data/资料/空文件夹'))).toEqual([])
    // 原文件还在（是复制不是移动）
    expect(readFileSync(join(desk, '答案.md'), 'utf8')).toBe('# 我的答案\n')

    const t = await files.tree(ctx, course.id, 'assignment-01')
    const data = t.children!.find((c) => c.name === 'data')!
    expect(data.children!.find((c) => c.name === '答案.md')).toMatchObject({ gitStatus: 'untracked' })
    expect(data.children!.find((c) => c.name === '资料')!.children!.map((c) => c.name)).toEqual(['代码', '空文件夹', '图 1.png'])
  })

  it('重名时自动改名（（2）、（3）），不覆盖已有的文件；文件夹不拆扩展名', async () => {
    await setup()
    onDesk({ 'input.txt': 'new', '.gitignore': 'x', 'v1.0/a.md': 'a', 'other/input.txt': 'other' })
    const dest = 'assignment-01/data'
    const r1 = await files.importPaths(ctx, course.id, dest, [join(desk, 'input.txt'), join(desk, 'other', 'input.txt')])
    expect(r1.items).toEqual([
      { path: `${dest}/input（2）.txt`, type: 'file', renamedFrom: 'input.txt' },
      { path: `${dest}/input（3）.txt`, type: 'file', renamedFrom: 'input.txt' }
    ])
    expect(repoFile(`${dest}/input.txt`)).toBe('1 2 3\n')
    expect(repoFile(`${dest}/input（2）.txt`)).toBe('new')
    expect(repoFile(`${dest}/input（3）.txt`)).toBe('other')

    await files.importPaths(ctx, course.id, dest, [join(desk, '.gitignore'), join(desk, 'v1.0')])
    const r2 = await files.importPaths(ctx, course.id, dest, [join(desk, '.gitignore'), join(desk, 'v1.0')])
    expect(r2.items.map((i) => i.path)).toEqual([`${dest}/.gitignore（2）`, `${dest}/v1.0（2）`])
    expect(repoFile(`${dest}/v1.0（2）/a.md`)).toBe('a')
    // 文件夹拖到它所在的文件夹 = 复制一份
    const r3 = await files.importPaths(ctx, course.id, 'assignment-01', [join(course.localPath, 'assignment-01', 'data')])
    expect(r3.items).toEqual([{ path: 'assignment-01/data（2）', type: 'dir', renamedFrom: 'data' }])
    expect(repoFile('assignment-01/data（2）/input.txt')).toBe('1 2 3\n')
  })

  it.runIf(process.platform !== 'win32')('符号链接不复制（不会在仓库里留下指到仓库外的链接），.git 跳过，.DS_Store 忽略', async () => {
    await setup()
    onDesk({ 'secret.txt': 'SECRET', '项目/main.py': 'x', '项目/.DS_Store': 'junk', '项目/.git/HEAD': 'ref: refs/heads/main\n' })
    symlinkSync(join(desk, 'secret.txt'), join(desk, '项目', 'link.txt'))
    symlinkSync(join(desk, '项目'), join(desk, '项目的替身'))
    const r = await files.importPaths(ctx, course.id, 'assignment-01', [join(desk, '项目'), join(desk, '项目的替身')])
    expect(r.items).toEqual([{ path: 'assignment-01/项目', type: 'dir' }])
    expect(r.skipped).toEqual(['项目/.git', '项目/link.txt', '项目的替身'])
    expect(readdirSync(join(course.localPath, 'assignment-01/项目'))).toEqual(['main.py'])
    expect(repoHas('assignment-01/项目的替身')).toBe(false)

    // 只有跳过的东西：什么都不复制
    const only = await files.importPaths(ctx, course.id, 'assignment-01', [join(desk, '项目', 'link.txt')])
    expect(only).toEqual({ items: [], skipped: ['link.txt'] })
  })

  it('超过 100MB 的文件、一次太多：一个都不复制', async () => {
    await setup()
    onDesk({ '视频/a.md': 'a', '视频/big.mp4': '' })
    truncateSync(join(desk, '视频/big.mp4'), files.MAX_FILE_SIZE + 1) // 稀疏文件，不占空间
    await expect(files.importPaths(ctx, course.id, 'assignment-01', [join(desk, '视频')])).rejects.toThrow(
      '「视频/big.mp4」有 100.0 MB，超过了 GitHub 单个文件 100MB 的上限'
    )
    expect(repoHas('assignment-01/视频')).toBe(false)

    const many: Record<string, string> = {}
    for (let i = 0; i < 2000; i++) many[`很多/${i}.txt`] = ''
    onDesk(many)
    await expect(files.importPaths(ctx, course.id, 'assignment-01', [join(desk, '很多')])).rejects.toThrow('一次最多复制 2000 个文件和文件夹')
    expect(repoHas('assignment-01/很多')).toBe(false)
  })

  it('路径安全：目标要在仓库里（不经符号链接出去），来源必须是绝对路径，不能把文件夹复制到它自己里面', async () => {
    await setup()
    onDesk({ 'a.txt': 'a' })
    const src = [join(desk, 'a.txt')]
    for (const dest of ['../x', '/tmp', '.git', 'assignment-01/../../x']) await expect(files.importPaths(ctx, course.id, dest, src)).rejects.toThrow('非法路径')
    if (process.platform !== 'win32') {
      symlinkSync(join(root, 'Desktop'), join(course.localPath, 'assignment-01', 'out'))
      await expect(files.importPaths(ctx, course.id, 'assignment-01/out', src)).rejects.toThrow('非法路径')
    }
    for (const bad of [['a.txt'], ['./a.txt'], [''], [join(desk, 'a\0.txt')], 'x', [1]])
      await expect(files.importPaths(ctx, course.id, 'assignment-01', bad as string[])).rejects.toThrow('非法路径')
    await expect(files.importPaths(ctx, course.id, 'assignment-01/README.md', src)).rejects.toThrow('要复制到的位置不是文件夹')
    await expect(files.importPaths(ctx, course.id, 'assignment-01', [join(desk, 'gone.txt')])).rejects.toThrow('找不到「gone.txt」')

    // 整个作业文件夹拖进它自己的子文件夹
    await expect(files.importPaths(ctx, course.id, 'assignment-01/data', [join(course.localPath, 'assignment-01')])).rejects.toThrow(
      '不能把「assignment-01」复制到它自己里面'
    )
    await expect(files.importPaths(ctx, course.id, '', [course.localPath])).rejects.toThrow('复制到它自己里面')
    expect(readdirSync(join(course.localPath, 'assignment-01/data'))).toEqual(['input.txt'])
  })

  it('树里还显示着、磁盘上已经没有的文件夹：建出来再复制进去', async () => {
    await setup()
    onDesk({ 'a.txt': 'a' })
    const r = await files.importPaths(ctx, course.id, 'assignment-01/新文件夹/子', [join(desk, 'a.txt')])
    expect(r.items).toEqual([{ path: 'assignment-01/新文件夹/子/a.txt', type: 'file' }])
    expect(repoFile('assignment-01/新文件夹/子/a.txt')).toBe('a')
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('复制到一半读不了：删掉这次新建的，提示没有权限', async () => {
    await setup()
    onDesk({ '资料/a.txt': 'a', '资料/b.txt': 'b' })
    chmodSync(join(desk, '资料/b.txt'), 0o000)
    await expect(files.importPaths(ctx, course.id, 'assignment-01', [join(desk, '资料')])).rejects.toThrow('没有权限读取「资料/b.txt」')
    expect(repoHas('assignment-01/资料')).toBe(false)
    chmodSync(join(desk, '资料/b.txt'), 0o644)
  })

  it('importData：按内容保存，清理名字，重名改名，超过 100MB 拒收', async () => {
    await setup()
    const png = new Uint8Array([137, 80, 78, 71])
    expect(await files.importData(ctx, course.id, 'assignment-01', '截图 2026-10-23 14.05.png', png)).toEqual({
      items: [{ path: 'assignment-01/截图 2026-10-23 14.05.png', type: 'file' }],
      skipped: []
    })
    expect(new Uint8Array(readFileSync(join(course.localPath, 'assignment-01/截图 2026-10-23 14.05.png')))).toEqual(png)
    expect((await files.importData(ctx, course.id, 'assignment-01', '截图 2026-10-23 14.05.png', png)).items).toEqual([
      { path: 'assignment-01/截图 2026-10-23 14.05（2）.png', type: 'file', renamedFrom: '截图 2026-10-23 14.05.png' }
    ])
    expect((await files.importData(ctx, course.id, 'assignment-01', '../../evil.png', png)).items[0].path).toBe('assignment-01/..-..-evil.png')
    for (const name of ['..', '.git', '', '  '])
      expect((await files.importData(ctx, course.id, 'assignment-01/data', name, png)).items[0].path).toMatch(/^assignment-01\/data\/未命名/)
    await expect(files.importData(ctx, course.id, '../x', 'a.png', png)).rejects.toThrow('非法路径')
    await expect(files.importData(ctx, course.id, 'assignment-01', 'big.bin', new Uint8Array(files.MAX_FILE_SIZE + 1))).rejects.toThrow('超过了 GitHub 单个文件 100MB 的上限')
    expect(repoHas('assignment-01/big.bin')).toBe(false)
  })

  it('等工作区锁（不插进同步中间），完成后通知刷新', async () => {
    await setup()
    onDesk({ 'a.txt': 'a' })
    let release!: () => void
    const held = withWorktreeLock(ctx, course.id, () => new Promise<void>((r) => (release = r)))
    const ops = [
      files.importPaths(ctx, course.id, 'assignment-01', [join(desk, 'a.txt')]),
      files.importData(ctx, course.id, 'assignment-01', 'b.png', new Uint8Array([1]))
    ]
    await new Promise((r) => setTimeout(r, 50))
    expect([repoHas('assignment-01/a.txt'), repoHas('assignment-01/b.png')]).toEqual([false, false])
    release()
    await held
    await Promise.all(ops)
    expect([repoHas('assignment-01/a.txt'), repoHas('assignment-01/b.png')]).toEqual([true, true])
    await new Promise((r) => setTimeout(r, 1200))
    expect(ctx.events.some((e) => e.type === 'assignments-changed')).toBe(true)
  })
})
