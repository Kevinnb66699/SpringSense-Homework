// 文件栏的撤销 / 重做（主进程 core/fileHistory.ts）：每份作业最近 20 步、新的操作清掉重做、挤出去的和不能再重做的放着的移到废纸篓；
// 删除、重命名、新建、复制进来、移动（见 fileMove.test.ts）的撤销 / 重做，那里已经有同名的、在别的程序里换掉 / 删掉了的不覆盖、说原因；
// 每次都重新检查路径（作业文件夹里、不经过符号链接、不碰 .git）、等工作区锁；退出应用、下次启动时放着的移到废纸篓
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Course } from '@shared/types'
import { createFilesApi } from '../src/main/api/files'
import { withWorktreeLock } from '../src/main/core/context'
import * as fileHistory from '../src/main/core/fileHistory'
import * as fileMove from '../src/main/core/fileMove'
import * as files from '../src/main/core/files'
import { cloneFixtureCourse, createCourseFixture, DEFAULT_COURSE_FILES, makeTempDir, removeDir, testContext, writeLocal, type TestContext } from './helpers/fixtures'

const A = 'assignment-01'
const B = 'assignment-02'

describe('文件栏的撤销 / 重做（fileHistory）', () => {
  let root = ''
  let ctx: TestContext
  let course: Course

  afterEach(async () => {
    await fileHistory.trashHeldFiles(ctx)
    removeDir(root)
  })

  async function setup(local: Record<string, string> = {}): Promise<void> {
    root = makeTempDir('file-history-')
    const fx = await createCourseFixture(root, DEFAULT_COURSE_FILES)
    ctx = testContext(root)
    course = await cloneFixtureCourse(ctx, fx)
    writeLocal(course, { [`${A}/笔记.md`]: '我的笔记\n', [`${A}/答案.md`]: '答案\n', [`${A}/docs/readme.txt`]: 'docs\n', ...local })
  }

  const p = (rel: string): string => join(course.localPath, rel)
  const text = (rel: string): string => readFileSync(p(rel), 'utf8')
  const has = (rel: string): boolean => existsSync(p(rel))
  const heldRoot = (): string => join(ctx.paths.userData, 'move-held')
  const held = (): string[] => (existsSync(heldRoot()) ? readdirSync(heldRoot()) : [])
  const peek = (dir = A) => fileHistory.peek(ctx, course.id, dir)
  const undo = async (dir = A) => fileHistory.undo(ctx, course.id, dir, peek(dir).undo?.id)
  const redo = async (dir = A) => fileHistory.redo(ctx, course.id, dir, peek(dir).redo?.id)
  const remove = (paths: string[], dir = A) => fileHistory.remove(ctx, course.id, { dir, paths })
  const rename = (from: string, to: string, dir = A) => fileHistory.rename(ctx, course.id, `${A}/${from}`, `${A}/${to}`, dir)

  it('删除：不直接移到废纸篓，先放着；撤销放回原处（内容不变），重做再拿走；一次删几项算一步，选了文件夹又选了里面的只删文件夹', async () => {
    await setup()
    const r = await remove([`${A}/笔记.md`, `${A}/docs`, `${A}/docs/readme.txt`])
    expect(r).toEqual({ removed: [`${A}/笔记.md`, `${A}/docs`], failed: [], undoId: expect.any(String) })
    expect(has(`${A}/笔记.md`) || has(`${A}/docs`)).toBe(false)
    expect(held()).toEqual([r.undoId])
    expect(readFileSync(join(heldRoot(), r.undoId!, '0', '笔记.md'), 'utf8')).toBe('我的笔记\n')
    expect(ctx.trashed).toEqual([])
    expect(peek().undo).toEqual({ id: r.undoId, kind: 'delete', names: ['笔记.md', 'docs'], moving: [], holding: [] })

    const u = await undo()
    expect(u).toEqual({ kind: 'delete', names: ['笔记.md', 'docs'], moves: [], restored: [`${A}/docs`, `${A}/笔记.md`], removed: [], failed: [] })
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    expect(text(`${A}/docs/readme.txt`)).toBe('docs\n')
    expect(held()).toEqual([])
    expect(peek()).toEqual({ undo: null, redo: { id: r.undoId, kind: 'delete', names: ['笔记.md', 'docs'], moving: [], holding: [`${A}/笔记.md`, `${A}/docs`] } })

    const again = await redo()
    expect(again).toMatchObject({ removed: [`${A}/笔记.md`, `${A}/docs`], failed: [] })
    expect(has(`${A}/笔记.md`)).toBe(false)
    expect(held()).toEqual([r.undoId])
    await undo()
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    expect(ctx.trashed).toEqual([])
  })

  it('删除：不存在的、作业文件夹外面的、.git、不经过符号链接；删不了的说原因，别的照常删', async () => {
    await setup()
    const r = await remove([`${A}/没有.md`, `${A}/答案.md`])
    expect(r.removed).toEqual([`${A}/答案.md`])
    expect(r.failed).toEqual([{ path: `${A}/没有.md`, error: '「没有.md」已经不在了（可能在别的程序里移动或删除了）' }])
    // 一项都没删掉：不记
    const before = peek().undo
    expect((await remove([`${A}/没有.md`])).undoId).toBeNull()
    expect(peek().undo).toEqual(before)
    await expect(remove([`${B}/README.md`])).rejects.toThrow('只能删除这份作业文件夹里的文件和文件夹')
    await expect(remove([A])).rejects.toThrow('只能删除这份作业文件夹里的文件和文件夹')
    await expect(remove([`${A}/.git/config`])).rejects.toThrow('非法路径')
    await expect(remove([`${A}/../README.md`])).rejects.toThrow()
    await expect(remove([])).rejects.toThrow('一次最多删除')
    await expect(fileHistory.remove(ctx, course.id, null)).rejects.toThrow('参数不对')
    await expect(fileHistory.remove(ctx, course.id, { dir: 1, paths: [`${A}/笔记.md`] })).rejects.toThrow('参数不对')
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
  })

  it('撤销删除时原来的位置又有了同名的：不覆盖，放着的那个移到废纸篓（不会丢），说清楚；这一步不再记着', async () => {
    await setup()
    await remove([`${A}/笔记.md`])
    writeFileSync(p(`${A}/笔记.md`), '新写的\n')
    const u = await undo()
    expect(u.restored).toEqual([])
    expect(u.failed).toEqual([{ path: `${A}/笔记.md`, error: '「assignment-01」里已经有「笔记.md」了，没有覆盖它；删掉的那个「笔记.md」已经移到废纸篓，可以从废纸篓里拖回来' }])
    expect(text(`${A}/笔记.md`)).toBe('新写的\n')
    expect(ctx.trashed).toHaveLength(1)
    expect(ctx.trashed[0].endsWith(join('0', '笔记.md'))).toBe(true)
    expect(peek()).toEqual({ undo: null, redo: null })
    expect(held()).toEqual([])
  })

  it('撤销删除时原来的位置上是之后的操作顺手建出来的空文件夹（往删掉了的文件夹里新建、移动，又撤销了）：去掉空的，放回来', async () => {
    await setup({ [`${A}/docs/mine.md`]: '我的\n' })
    // 往删掉的文件夹里新建：建出了 docs，撤销新建后留下空的
    await remove([`${A}/docs`])
    await fileHistory.create(ctx, course.id, `${A}/docs/a.md`, 'file', A)
    expect((await undo()).removed).toEqual([`${A}/docs/a.md`])
    expect(readdirSync(p(`${A}/docs`))).toEqual([])
    expect(await undo()).toMatchObject({ restored: [`${A}/docs`], failed: [] })
    expect(text(`${A}/docs/mine.md`)).toBe('我的\n')
    expect(text(`${A}/docs/readme.txt`)).toBe('docs\n')

    // 往删掉的文件夹里移：移动建出了 docs，撤销移动后留下空的
    await remove([`${A}/docs`])
    await fileMove.move(ctx, course.id, { dir: A, paths: [`${A}/笔记.md`], dest: `${A}/docs` })
    await undo()
    expect(readdirSync(p(`${A}/docs`))).toEqual([])
    expect(await undo()).toMatchObject({ restored: [`${A}/docs`], failed: [] })
    expect(text(`${A}/docs/mine.md`)).toBe('我的\n')
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    // 两步再重做、再撤销：照样
    await redo()
    await redo()
    expect(readdirSync(p(`${A}/docs`))).toEqual(['笔记.md'])
    await undo()
    expect((await undo()).failed).toEqual([])
    expect(text(`${A}/docs/mine.md`)).toBe('我的\n')
    // 移到废纸篓的只有撤销掉的新建（又删了一次，不能再重做了）
    expect(ctx.trashed.map((t) => t.split('/').slice(-2).join('/'))).toEqual(['0/a.md'])
    expect(held()).toEqual([])
  })

  it('撤销时那里是文件夹但里面有东西、要放回的是文件而那里是空文件夹：照旧不覆盖、不去掉；说的是删掉的那个移到了废纸篓', async () => {
    await setup()
    await remove([`${A}/docs`])
    mkdirSync(p(`${A}/docs`))
    writeFileSync(p(`${A}/docs/新.md`), '新\n')
    expect((await undo()).failed).toEqual([{ path: `${A}/docs`, error: '「assignment-01」里已经有「docs」了，没有覆盖它；删掉的那个「docs」已经移到废纸篓，可以从废纸篓里拖回来' }])
    expect(readdirSync(p(`${A}/docs`))).toEqual(['新.md'])
    expect(ctx.trashed).toHaveLength(1)

    await remove([`${A}/答案.md`])
    mkdirSync(p(`${A}/答案.md`))
    expect((await undo()).failed).toHaveLength(1)
    expect(readdirSync(p(`${A}/答案.md`))).toEqual([])
    expect(ctx.trashed).toHaveLength(2)
    expect(ctx.trashed[1].endsWith(join('0', '答案.md'))).toBe(true)
  })

  it('有项目没能撤销（不再记着）：这次的提示说整步，之后的只说留下的；替换掉的放不回去时说是被替换掉的那个', async () => {
    await setup()
    await remove([`${A}/笔记.md`, `${A}/答案.md`])
    writeFileSync(p(`${A}/笔记.md`), '新写的\n')
    const u = await undo()
    expect(u).toMatchObject({ names: ['笔记.md', '答案.md'], restored: [`${A}/答案.md`] })
    expect(peek().redo?.names).toEqual(['答案.md'])
    expect((await redo()).names).toEqual(['答案.md'])
    expect(peek().undo?.names).toEqual(['答案.md'])

    // 移动时替换了 docs/重名.md；之后原来的位置又有了同名的：移不回去，替换掉的也放不回去（移过去的还占着）
    writeLocal(course, { [`${A}/重名.md`]: '新的\n', [`${A}/docs/重名.md`]: '旧的\n' })
    await fileMove.move(ctx, course.id, { dir: A, paths: [`${A}/重名.md`], dest: `${A}/docs`, resolutions: { [`${A}/重名.md`]: 'replace' } })
    writeFileSync(p(`${A}/重名.md`), '又写的\n')
    const m = await undo()
    expect(m.failed.map((f) => f.error)).toEqual([
      '「assignment-01」里已经有「重名.md」了，没有覆盖它',
      '「docs」里已经有「重名.md」了，没有覆盖它；被替换掉的那个「重名.md」已经移到废纸篓，可以从废纸篓里拖回来'
    ])
    expect(ctx.trashed.at(-1)!.endsWith(join('0', '重名.md'))).toBe(true)
    expect(text(`${A}/docs/重名.md`)).toBe('新的\n')
  })

  it('重命名：撤销改回原来的名字、重做再改过去；在别的程序里删掉 / 换掉了的不动；只改大小写的照样能撤销', async () => {
    await setup({ [`${A}/Template.md`]: 't\n' })
    await rename('笔记.md', '我的笔记.md')
    expect(peek().undo).toMatchObject({ kind: 'rename', names: ['笔记.md'], moving: [`${A}/我的笔记.md`], holding: [] })
    expect((await undo()).moves).toEqual([{ from: `${A}/我的笔记.md`, to: `${A}/笔记.md` }])
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    expect((await redo()).moves).toEqual([{ from: `${A}/笔记.md`, to: `${A}/我的笔记.md` }])
    // 在别的程序里删掉了
    rmSync(p(`${A}/我的笔记.md`))
    expect((await undo()).failed).toEqual([{ path: `${A}/我的笔记.md`, error: '「我的笔记.md」已经不在了（可能在别的程序里移动或删除了）' }])
    expect(peek()).toEqual({ undo: null, redo: null })

    // 文件夹改名：里面的跟着走
    await rename('docs', '资料')
    expect(text(`${A}/资料/readme.txt`)).toBe('docs\n')
    await undo()
    expect(text(`${A}/docs/readme.txt`)).toBe('docs\n')

    // 只改大小写（不区分大小写的磁盘上那里就是它自己）
    await rename('Template.md', 'template.md')
    expect(readdirSync(p(A))).toContain('template.md')
    expect((await undo()).failed).toEqual([])
    expect(readdirSync(p(A))).toContain('Template.md')

    // 名字没变：不记；作业文件夹外面的拒绝
    const before = peek()
    await rename('答案.md', '答案.md')
    expect(peek()).toEqual(before)
    await expect(fileHistory.rename(ctx, course.id, `${A}/答案.md`, `${B}/答案.md`, A)).rejects.toThrow('只能改这份作业文件夹里的文件和文件夹')
    await expect(fileHistory.rename(ctx, course.id, `${A}/答案.md`, `${A}/.git`, A)).rejects.toThrow('非法路径')
  })

  it('新建：撤销 = 拿走放着（写进去的内容一起），重做 = 放回来；新建的文件夹里放了东西也一起', async () => {
    await setup()
    await fileHistory.create(ctx, course.id, `${A}/新的.md`, 'file', A)
    writeFileSync(p(`${A}/新的.md`), '后来写的\n')
    expect(peek().undo).toMatchObject({ kind: 'create', names: ['新的.md'], moving: [], holding: [`${A}/新的.md`] })
    expect(await undo()).toMatchObject({ removed: [`${A}/新的.md`], failed: [] })
    expect(has(`${A}/新的.md`)).toBe(false)
    expect(held()).toHaveLength(1)
    expect(await redo()).toMatchObject({ restored: [`${A}/新的.md`], failed: [] })
    expect(text(`${A}/新的.md`)).toBe('后来写的\n')
    expect(held()).toEqual([])

    await fileHistory.create(ctx, course.id, `${A}/sub/空的`, 'dir', A)
    writeFileSync(p(`${A}/sub/空的/x.txt`), 'x')
    await undo()
    expect(has(`${A}/sub/空的`)).toBe(false)
    await redo()
    expect(text(`${A}/sub/空的/x.txt`)).toBe('x')

    await expect(fileHistory.create(ctx, course.id, `${B}/x.md`, 'file', A)).rejects.toThrow('只能建在这份作业的文件夹里')
    await expect(fileHistory.create(ctx, course.id, `${A}/x.md`, 'file', 42)).rejects.toThrow('参数不对')
    expect(has(`${B}/x.md`)).toBe(false)
  })

  it('复制进来（Finder 拖进来 / 粘贴）：一次复制进来的算一步，撤销拿走、重做放回来；只能复制到这份作业的文件夹里', async () => {
    await setup()
    const desk = join(root, 'Desktop')
    mkdirSync(join(desk, '资料'), { recursive: true })
    writeFileSync(join(desk, '图.png'), 'png')
    writeFileSync(join(desk, '资料', 'a.txt'), 'a')
    const r = await files.importPaths(ctx, course.id, `${A}/docs`, [join(desk, '图.png'), join(desk, '资料')], fileHistory.importTracker(ctx, course.id, A, `${A}/docs`))
    expect(r.items.map((i) => i.path)).toEqual([`${A}/docs/图.png`, `${A}/docs/资料`])
    expect(peek().undo).toMatchObject({ kind: 'import', names: ['图.png', '资料'], holding: [`${A}/docs/图.png`, `${A}/docs/资料`] })
    expect((await undo()).removed).toEqual([`${A}/docs/资料`, `${A}/docs/图.png`])
    expect(has(`${A}/docs/图.png`) || has(`${A}/docs/资料`)).toBe(false)
    expect((await redo()).restored).toEqual([`${A}/docs/图.png`, `${A}/docs/资料`])
    expect(text(`${A}/docs/资料/a.txt`)).toBe('a')

    // 没有路径的（截图）：走 API 的 importData
    const api = createFilesApi(ctx)
    const shot = await api.importData(course.id, A, '截图.png', new Uint8Array([1, 2]), A)
    expect(shot.items).toEqual([{ path: `${A}/截图.png`, type: 'file' }])
    expect(peek().undo).toMatchObject({ kind: 'import', names: ['截图.png'] })
    await undo()
    expect(has(`${A}/截图.png`)).toBe(false)
    await redo()
    expect(has(`${A}/截图.png`)).toBe(true)

    expect(() => fileHistory.importTracker(ctx, course.id, A, B)).toThrow('只能复制到这份作业的文件夹里')
    await expect(api.importData(course.id, B, 'x.png', new Uint8Array([1]), A)).rejects.toThrow('只能复制到这份作业的文件夹里')
    expect(has(`${B}/x.png`)).toBe(false)
  })

  it('有了新的操作就不能再重做：撤销掉的新建（放着的）移到废纸篓；撤销掉的删除已经放回去了，没什么要移的', async () => {
    await setup()
    await fileHistory.create(ctx, course.id, `${A}/草稿.md`, 'file', A)
    await undo()
    expect(peek().redo).toMatchObject({ kind: 'create' })
    await rename('答案.md', '答案2.md')
    expect(peek().redo).toBeNull()
    expect(ctx.trashed).toHaveLength(1)
    expect(ctx.trashed[0].endsWith(join('0', '草稿.md'))).toBe(true)
    expect(held()).toEqual([])
    await expect(fileHistory.redo(ctx, course.id, A, 'whatever')).rejects.toThrow('这一步已经重做过了，或者之后又有了别的操作')

    await remove([`${A}/笔记.md`])
    await undo()
    await rename('答案2.md', '答案.md')
    expect(ctx.trashed).toHaveLength(1)
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
  })

  it('最多记 20 步：第 21 步记下时最早那步不再记着，它放着的移到废纸篓；撤销 20 次之后没有可以撤销的了', async () => {
    await setup(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`${A}/f${i}.md`, `f${i}\n`])))
    for (let i = 0; i < 21; i++) await remove([`${A}/f${i}.md`])
    expect(ctx.trashed).toHaveLength(1)
    expect(ctx.trashed[0].endsWith(join('0', 'f0.md'))).toBe(true)
    expect(held()).toHaveLength(20)
    for (let i = 20; i >= 1; i--) {
      expect(peek().undo?.names).toEqual([`f${i}.md`])
      expect((await undo()).restored).toEqual([`${A}/f${i}.md`])
    }
    expect(peek().undo).toBeNull()
    expect(has(`${A}/f0.md`)).toBe(false)
    expect(has(`${A}/f1.md`)).toBe(true)
    // 全部重做回去：还是 20 步
    for (let i = 1; i <= 20; i++) await redo()
    expect(peek().redo).toBeNull()
    expect(held()).toHaveLength(20)
    expect(fileHistory.MAX_STEPS).toBe(20)
  })

  it('每份作业一份历史；页面重新加载（新的渲染进程，API 照样是这一个）还在；撤销哪一步要说清楚（不是最近的一步就不做）', async () => {
    await setup({ [`${B}/b.md`]: 'b\n' })
    await remove([`${A}/笔记.md`])
    await remove([`${B}/b.md`], B)
    expect(peek(A).undo?.names).toEqual(['笔记.md'])
    expect(peek(B).undo?.names).toEqual(['b.md'])
    // 这门课的另一份作业的那一步不能在这里撤销
    await expect(fileHistory.undo(ctx, course.id, A, peek(B).undo!.id)).rejects.toThrow('这一步已经撤销过了')
    await expect(fileHistory.undo(ctx, course.id, A, 42)).rejects.toThrow('参数不对')
    await expect(fileHistory.undo(ctx, course.id, 42, peek(A).undo!.id)).rejects.toThrow('参数不对')
    // 渲染进程拿到的 API（history / undo / redo）
    const api = createFilesApi(ctx)
    const step = (await api.history(course.id, A)).undo!
    expect((await api.undo(course.id, A, step.id)).restored).toEqual([`${A}/笔记.md`])
    expect((await createFilesApi(ctx).history(course.id, A)).redo?.id).toBe(step.id)
    expect(peek(B).undo?.names).toEqual(['b.md'])
    await undo(B)
    expect(text(`${B}/b.md`)).toBe('b\n')
  })

  it('撤销 / 重做时每个路径都重新检查：原来所在的文件夹换成了指到别处的符号链接，不经过它放回去', async () => {
    await setup({ [`${A}/x/a.md`]: 'a\n' })
    const outside = join(root, 'outside')
    mkdirSync(outside)
    await fileMove.move(ctx, course.id, { dir: A, paths: [`${A}/x/a.md`], dest: `${A}/docs` })
    renameSync(p(`${A}/x`), p(`${A}/x-old`))
    symlinkSync(outside, p(`${A}/x`))
    const u = await undo()
    expect(u.failed).toEqual([{ path: `${A}/docs/a.md`, error: '不能经过符号链接（替身）移动' }])
    expect(readdirSync(outside)).toEqual([])
    expect(text(`${A}/docs/a.md`)).toBe('a\n')
  })

  it('撤销 / 重做等工作区锁（不和同步、提交撞车）', async () => {
    await setup()
    await remove([`${A}/笔记.md`])
    let release!: () => void
    const lock = withWorktreeLock(ctx, course.id, () => new Promise<void>((r) => (release = r)))
    const undoing = undo()
    await new Promise((r) => setTimeout(r, 50))
    expect(has(`${A}/笔记.md`)).toBe(false)
    release()
    await lock
    expect((await undoing).restored).toEqual([`${A}/笔记.md`])
  })

  it('退出应用时：还记着的放着的都移到废纸篓、历史清空；启动时：上次留下的（应用崩溃了）移到废纸篓；移不了的留着（不删），下次再试', async () => {
    await setup()
    await remove([`${A}/笔记.md`])
    await fileHistory.create(ctx, course.id, `${A}/新的.md`, 'file', A)
    await undo()
    expect(held()).toHaveLength(2)
    expect(fileHistory.hasHeldFiles(ctx)).toBe(true)
    await fileHistory.trashHeldFiles(ctx)
    expect(ctx.trashed.map((t) => t.split('/').slice(-2).join('/')).sort()).toEqual(['0/新的.md', '0/笔记.md'])
    expect(peek()).toEqual({ undo: null, redo: null })
    expect(fileHistory.hasHeldFiles(ctx)).toBe(false)

    // 下次启动：上次留下的移到废纸篓
    mkdirSync(join(heldRoot(), 'old-run', '0'), { recursive: true })
    writeFileSync(join(heldRoot(), 'old-run', '0', '旧.md'), 'x')
    ctx.trashed.length = 0
    await fileHistory.trashHeldFiles(ctx)
    expect(ctx.trashed.map((t) => t.slice(t.indexOf('move-held')))).toEqual([join('move-held', 'old-run', '0', '旧.md')])
    expect(existsSync(heldRoot())).toBe(false)

    // 移到废纸篓失败：留在应用数据目录里（不删），下次再试
    await remove([`${A}/答案.md`])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const trash = ctx.shell.trash
    ctx.shell.trash = async () => {
      throw new Error('不让移')
    }
    await fileHistory.trashHeldFiles(ctx)
    expect(held()).toHaveLength(1)
    expect(fileHistory.hasHeldFiles(ctx)).toBe(true)
    ctx.shell.trash = trash
    await fileHistory.trashHeldFiles(ctx)
    expect(held()).toEqual([])
    vi.restoreAllMocks()
  })
})
