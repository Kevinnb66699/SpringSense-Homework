// 文件树里拖动移动（#38）：主进程的 move，撤销 / 重做走文件栏的撤销历史（fileHistory.undo / redo）。路径只能在作业文件夹里、不经过符号链接，
// 重名时先问（替换 / 保留两者 / 不移动），替换掉的先放在应用数据目录里，撤销时放回，不再能撤销时（退出应用等）移到废纸篓；移到一半出错时说清楚哪些移了
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { keepBothName } from '@shared/fileMove'
import type { Course, MoveResult } from '@shared/types'
import { withWorktreeLock } from '../src/main/core/context'
import * as fileHistory from '../src/main/core/fileHistory'
import * as fileMove from '../src/main/core/fileMove'
import { cloneFixtureCourse, createCourseFixture, DEFAULT_COURSE_FILES, makeTempDir, removeDir, testContext, writeLocal, type TestContext } from './helpers/fixtures'

// 应用数据目录和课程文件夹不在同一块磁盘上：改名到 / 从暂存文件夹会报 EXDEV（只在打开开关的用例里）
const exdev = vi.hoisted(() => ({ on: false, refused: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const rename = async (a: Parameters<typeof real.rename>[0], b: Parameters<typeof real.rename>[1]): Promise<void> => {
    if (exdev.on && (String(a).includes('move-held') || String(b).includes('move-held'))) {
      exdev.refused++
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
    }
    return real.rename(a, b)
  }
  return { ...real, default: { ...real, rename }, rename }
})

const A = 'assignment-01'

describe('keepBothName：保留两者时的名字（和 Finder 一样）', () => {
  const none = (): boolean => false
  it('文件在扩展名前面加「 2」，文件夹直接加；被占了就接着往上数', () => {
    expect(keepBothName('笔记.md', false, none)).toBe('笔记 2.md')
    expect(keepBothName('图片', true, none)).toBe('图片 2')
    expect(keepBothName('a.b', true, none)).toBe('a.b 2')
    expect(keepBothName('Makefile', false, none)).toBe('Makefile 2')
    expect(keepBothName('.gitignore', false, none)).toBe('.gitignore 2')
    const taken = new Set(['笔记 2.md', '笔记 3.md'])
    expect(keepBothName('笔记.md', false, (n) => taken.has(n))).toBe('笔记 4.md')
  })
  it('本来就叫「笔记 2.md」的接着往上数，不变成「笔记 2 2.md」', () => {
    expect(keepBothName('笔记 2.md', false, none)).toBe('笔记 3.md')
    expect(keepBothName('图片 9', true, none)).toBe('图片 10')
    expect(keepBothName('第2题.md', false, none)).toBe('第2题 2.md')
  })
})

describe('files.move（撤销 / 重做走 fileHistory）on a fixture course', () => {
  let root = ''
  let ctx: TestContext
  let course: Course

  afterEach(async () => {
    exdev.on = false
    await fileHistory.trashHeldFiles(ctx)
    removeDir(root)
  })

  async function setup(files: Record<string, string> = {}): Promise<void> {
    root = makeTempDir('file-move-')
    const fx = await createCourseFixture(root, DEFAULT_COURSE_FILES)
    ctx = testContext(root)
    course = await cloneFixtureCourse(ctx, fx)
    writeLocal(course, {
      [`${A}/笔记.md`]: '我的笔记\n',
      [`${A}/答案.md`]: '答案\n',
      [`${A}/images/a.png`]: 'png-a',
      [`${A}/images/old/b.png`]: 'png-b',
      [`${A}/docs/readme.txt`]: 'docs\n',
      ...files
    })
  }

  const p = (rel: string): string => join(course.localPath, rel)
  const text = (rel: string): string => readFileSync(p(rel), 'utf8')
  const move = (paths: string[], dest: string, resolutions?: Record<string, 'replace' | 'keepBoth' | 'skip'>): Promise<MoveResult> =>
    fileMove.move(ctx, course.id, { dir: A, paths, dest, resolutions })
  const held = (): string[] => (existsSync(join(ctx.paths.userData, 'move-held')) ? readdirSync(join(ctx.paths.userData, 'move-held')) : [])
  const undo = (id: unknown, courseId = course.id) => fileHistory.undo(ctx, courseId, A, id)
  const redo = (id: unknown) => fileHistory.redo(ctx, course.id, A, id)
  const moves = (list: [string, string][]) => list.map(([from, to]) => ({ from: `${A}/${from}`, to: `${A}/${to}` }))

  it('一个文件移到文件夹里，撤销后放回原处、重做再移过去；仓库变了会通知', async () => {
    await setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = await move([`${A}/笔记.md`], `${A}/images`)
    expect(r).toMatchObject({ conflicts: [], moved: [{ from: `${A}/笔记.md`, to: `${A}/images/笔记.md`, type: 'file' }], replaced: [], skipped: [], failed: null })
    expect(r.undoId).toMatch(/^[0-9a-f-]{36}$/)
    expect(text(`${A}/images/笔记.md`)).toBe('我的笔记\n')
    expect(existsSync(p(`${A}/笔记.md`))).toBe(false)
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(ctx.events.some((e) => e.type === 'assignments-changed')).toBe(true))

    expect(fileHistory.peek(ctx, course.id, A).undo).toEqual({ id: r.undoId, kind: 'move', names: ['笔记.md'], moving: [`${A}/images/笔记.md`], holding: [] })
    const u = await undo(r.undoId)
    expect(u).toEqual({ kind: 'move', names: ['笔记.md'], moves: moves([['images/笔记.md', '笔记.md']]), restored: [], removed: [], failed: [] })
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    expect(existsSync(p(`${A}/images/笔记.md`))).toBe(false)
    // 撤销过了不能再撤销；能重做
    await expect(undo(r.undoId)).rejects.toThrow('这一步已经撤销过了，或者之后又有了别的操作')
    expect((await redo(r.undoId)).moves).toEqual(moves([['笔记.md', 'images/笔记.md']]))
    expect(text(`${A}/images/笔记.md`)).toBe('我的笔记\n')
    expect(ctx.trashed).toEqual([])
  })

  it('文件夹连同里面的一起移动；选了文件夹又选了它里面的只移动文件夹；几项一起移动、撤销', async () => {
    await setup()
    const r = await move([`${A}/images`, `${A}/images/a.png`, `${A}/答案.md`], `${A}/docs`)
    expect(r.moved).toEqual([
      { from: `${A}/images`, to: `${A}/docs/images`, type: 'dir' },
      { from: `${A}/答案.md`, to: `${A}/docs/答案.md`, type: 'file' }
    ])
    expect(text(`${A}/docs/images/old/b.png`)).toBe('png-b')
    expect(text(`${A}/docs/答案.md`)).toBe('答案\n')
    // 移到作业文件夹本身（树的根）
    const up = await move([`${A}/docs/images/old`], A)
    expect(up.moved).toEqual([{ from: `${A}/docs/images/old`, to: `${A}/old`, type: 'dir' }])
    // 后移动的先撤销
    await expect(undo(r.undoId)).rejects.toThrow('这一步已经撤销过了')
    await undo(up.undoId)
    const u = await undo(r.undoId)
    expect(u.failed).toEqual([])
    expect(u.moves).toEqual(moves([['docs/答案.md', '答案.md'], ['docs/images', 'images']]))
    expect(text(`${A}/images/old/b.png`)).toBe('png-b')
    expect(readdirSync(p(`${A}/docs`))).toEqual(['readme.txt'])
  })

  it('已经在目标文件夹里的不动；不能移到自己里面、作业文件夹外面；路径越界、.git、不存在的拒绝', async () => {
    await setup()
    expect(await move([`${A}/images/a.png`], `${A}/images`)).toMatchObject({ moved: [], undoId: null })
    await expect(move([`${A}/images`], `${A}/images`)).rejects.toThrow('不能把「images」移到它自己里面')
    await expect(move([`${A}/images`], `${A}/images/old`)).rejects.toThrow('不能把「images」移到它自己里面')
    await expect(move([`${A}/笔记.md`], 'assignment-02')).rejects.toThrow('只能移到这份作业的文件夹里')
    await expect(move([`${A}/笔记.md`], '')).rejects.toThrow('只能移到这份作业的文件夹里')
    await expect(move(['assignment-02/README.md'], A)).rejects.toThrow('只能移动这份作业文件夹里的文件和文件夹')
    await expect(move([A], `${A}/docs`)).rejects.toThrow('只能移动这份作业文件夹里的文件和文件夹')
    await expect(move([`${A}/../README.md`], `${A}/docs`)).rejects.toThrow('只能移动这份作业文件夹里的文件和文件夹')
    await expect(move(['../outside.md'], A)).rejects.toThrow('非法路径')
    await expect(move([`${A}/笔记.md`], `${A}/../../x`)).rejects.toThrow('非法路径')
    await expect(move([`${A}/.git/config`], `${A}/docs`)).rejects.toThrow('非法路径')
    await expect(move([`${A}/没有.md`], `${A}/docs`)).rejects.toThrow('「没有.md」不存在或已被删除')
    await expect(move([`${A}/笔记.md`], `${A}/答案.md`)).rejects.toThrow('要移到的位置不是文件夹')
    await expect(move([], A)).rejects.toThrow('一次最多移动')
    await expect(fileMove.move(ctx, course.id, { dir: A, paths: [`${A}/笔记.md`], dest: A, resolutions: { [`${A}/笔记.md`]: 'merge' } })).rejects.toThrow('参数不对')
    await expect(fileMove.move(ctx, course.id, null)).rejects.toThrow('参数不对')
    await expect(undo(42)).rejects.toThrow('参数不对')
    // 两个同名的放不进同一个文件夹
    writeLocal(course, { [`${A}/docs/笔记.md`]: 'x' })
    await expect(move([`${A}/笔记.md`, `${A}/docs/笔记.md`], `${A}/images`)).rejects.toThrow('要移动的里面不止一个叫「笔记.md」')
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    // 树里还显示着、磁盘上已经没有的文件夹：建出来再移进去
    const r = await move([`${A}/笔记.md`], `${A}/没有/了`)
    expect(r.moved).toEqual([{ from: `${A}/笔记.md`, to: `${A}/没有/了/笔记.md`, type: 'file' }])
  })

  it.runIf(process.platform !== 'win32')('不经过符号链接：链接到别处的文件夹不能当目标、链接里面的不能移；链接本身照样能移（只移链接）', async () => {
    await setup()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'SECRET')
    symlinkSync(outside, p(`${A}/out`)) // 指到仓库外
    symlinkSync('../../assignment-02', p(`${A}/docs/a2`)) // 指到仓库里别的作业
    await expect(move([`${A}/笔记.md`], `${A}/out`)).rejects.toThrow('不能经过符号链接')
    await expect(move([`${A}/笔记.md`], `${A}/docs/a2`)).rejects.toThrow('不能经过符号链接')
    await expect(move([`${A}/out/secret.txt`], `${A}/docs`)).rejects.toThrow(/非法路径|不能经过符号链接/)
    await expect(move([`${A}/docs/a2/README.md`], `${A}/docs`)).rejects.toThrow('不能经过符号链接')
    expect(existsSync(p('assignment-02/README.md'))).toBe(true)
    expect(readdirSync(outside)).toEqual(['secret.txt'])

    const r = await move([`${A}/out`], `${A}/images`)
    expect(r.moved).toEqual([{ from: `${A}/out`, to: `${A}/images/out`, type: 'file' }])
    expect(lstatSync(p(`${A}/images/out`)).isSymbolicLink()).toBe(true)
    expect(readlinkSync(p(`${A}/images/out`))).toBe(outside)
    expect(readdirSync(outside)).toEqual(['secret.txt'])
  })

  it('重名：先一项都不动、返回冲突；选「取消」的留在原处，「保留两者」改名为「笔记 2.md」，别的照常移动', async () => {
    await setup({ [`${A}/images/笔记.md`]: '旧笔记\n', [`${A}/images/笔记 2.md`]: '旧笔记 2\n', [`${A}/images/答案.md`]: '旧答案\n' })
    const paths = [`${A}/笔记.md`, `${A}/答案.md`, `${A}/docs`]
    const first = await move(paths, `${A}/images`)
    expect(first).toMatchObject({ moved: [], undoId: null })
    expect(first.conflicts).toEqual([
      { from: `${A}/笔记.md`, type: 'file', existing: `${A}/images/笔记.md`, existingType: 'file', canReplace: true },
      { from: `${A}/答案.md`, type: 'file', existing: `${A}/images/答案.md`, existingType: 'file', canReplace: true }
    ])
    expect(existsSync(p(`${A}/docs`))).toBe(true)
    // 只答了一个：还是一项都不动，只返回没答的
    expect((await move(paths, `${A}/images`, { [`${A}/笔记.md`]: 'keepBoth' })).conflicts.map((c) => c.from)).toEqual([`${A}/答案.md`])

    const r = await move(paths, `${A}/images`, { [`${A}/笔记.md`]: 'keepBoth', [`${A}/答案.md`]: 'skip' })
    expect(r.moved).toEqual([
      { from: `${A}/笔记.md`, to: `${A}/images/笔记 3.md`, type: 'file' },
      { from: `${A}/docs`, to: `${A}/images/docs`, type: 'dir' }
    ])
    expect(r.skipped).toEqual([`${A}/答案.md`])
    expect(text(`${A}/images/笔记.md`)).toBe('旧笔记\n')
    expect(text(`${A}/images/笔记 3.md`)).toBe('我的笔记\n')
    expect(text(`${A}/答案.md`)).toBe('答案\n')
    await undo(r.undoId)
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    expect(existsSync(p(`${A}/images/笔记 3.md`))).toBe(false)
  })

  it('保留两者的新名字不抢这次别的项目自己的名字（「笔记 2.md」也一起移过去时改叫「笔记 3.md」）', async () => {
    await setup({ [`${A}/x/笔记.md`]: 'x 的笔记\n', [`${A}/y/笔记 2.md`]: 'y 的笔记 2\n', [`${A}/docs/笔记.md`]: '旧笔记\n' })
    const paths = [`${A}/x/笔记.md`, `${A}/y/笔记 2.md`]
    expect((await move(paths, `${A}/docs`)).conflicts.map((c) => c.from)).toEqual([`${A}/x/笔记.md`])
    const r = await move(paths, `${A}/docs`, { [`${A}/x/笔记.md`]: 'keepBoth' })
    expect(r.failed).toBeNull()
    expect(r.moved).toEqual([
      { from: `${A}/x/笔记.md`, to: `${A}/docs/笔记 3.md`, type: 'file' },
      { from: `${A}/y/笔记 2.md`, to: `${A}/docs/笔记 2.md`, type: 'file' }
    ])
    expect(text(`${A}/docs/笔记 3.md`)).toBe('x 的笔记\n')
    expect(text(`${A}/docs/笔记 2.md`)).toBe('y 的笔记 2\n')
    expect(text(`${A}/docs/笔记.md`)).toBe('旧笔记\n')
  })

  it('撤销认的是移过去的那一个：在别的程序里被换掉了，不把别的放回原处，说清楚原因；之后又移过来替换掉它的，按顺序撤销两个都回来', async () => {
    await setup({ [`${A}/x/a.md`]: 'A 原来的\n', [`${A}/y/a.md`]: 'B 别的\n' })
    const first = await move([`${A}/x/a.md`], `${A}/docs`)
    // 另一个 a.md 移过去、替换掉了第一次移过去的那个；按顺序撤销：两个都回到原来的位置
    const second = await move([`${A}/y/a.md`], `${A}/docs`, { [`${A}/y/a.md`]: 'replace' })
    expect(second.replaced).toEqual([`${A}/docs/a.md`])
    const u2 = await undo(second.undoId)
    expect(u2).toMatchObject({ moves: moves([['docs/a.md', 'y/a.md']]), restored: [`${A}/docs/a.md`], failed: [] })
    expect(text(`${A}/y/a.md`)).toBe('B 别的\n')
    expect(text(`${A}/docs/a.md`)).toBe('A 原来的\n')
    await redo(second.undoId)
    await undo(second.undoId)
    expect((await undo(first.undoId)).failed).toEqual([])
    expect(text(`${A}/x/a.md`)).toBe('A 原来的\n')

    // 在别的程序里删掉再建了一个同名的（不是移过去的那一个了）：不动它，这一步不再记着
    const again = await move([`${A}/x/a.md`], `${A}/docs`)
    rmSync(p(`${A}/docs/a.md`))
    writeFileSync(p(`${A}/docs/a.md`), '别的程序写的\n')
    const u = await undo(again.undoId)
    expect(u.moves).toEqual([])
    expect(u.failed).toEqual([{ path: `${A}/docs/a.md`, error: '「a.md」已经被换掉了（在别的程序里替换过，或者之后又移动、替换过），没有动它' }])
    expect(existsSync(p(`${A}/x/a.md`))).toBe(false)
    expect(text(`${A}/docs/a.md`)).toBe('别的程序写的\n')
    expect(fileHistory.peek(ctx, course.id, A).redo).toBeNull()
    expect(ctx.trashed).toEqual([])
  })

  it('撤销认的是移过去的那一个：在原处保存过（改了内容）、所在的文件夹里有变化的照样能放回去', async () => {
    await setup()
    const r = await move([`${A}/笔记.md`, `${A}/images`], `${A}/docs`)
    writeFileSync(p(`${A}/docs/笔记.md`), '改过的笔记\n')
    writeFileSync(p(`${A}/docs/images/新的.png`), 'new')
    const u = await undo(r.undoId)
    expect(u.failed).toEqual([])
    expect(text(`${A}/笔记.md`)).toBe('改过的笔记\n')
    expect(text(`${A}/images/新的.png`)).toBe('new')
  })

  it('替换：被替换的先放在应用数据目录里，撤销时放回、重做时再放进去；提示收起也不移到废纸篓，退出应用时才以原来的名字移过去，暂存文件夹删掉', async () => {
    await setup({ [`${A}/images/笔记.md`]: '旧笔记\n', [`${A}/images/docs/old.txt`]: '旧文件夹\n' })
    const res = { [`${A}/笔记.md`]: 'replace', [`${A}/docs`]: 'replace' } as const
    const r = await move([`${A}/笔记.md`, `${A}/docs`], `${A}/images`, res)
    expect(r.replaced).toEqual([`${A}/images/笔记.md`, `${A}/images/docs`])
    expect(text(`${A}/images/笔记.md`)).toBe('我的笔记\n')
    expect(readdirSync(p(`${A}/images/docs`))).toEqual(['readme.txt'])
    expect(held()).toEqual([r.undoId])
    expect(ctx.trashed).toEqual([])
    expect(fileHistory.peek(ctx, course.id, A).undo).toMatchObject({ moving: [`${A}/images/笔记.md`, `${A}/images/docs`], holding: [] })

    const u = await undo(r.undoId)
    expect(u.failed).toEqual([])
    expect(u.restored).toEqual([`${A}/images/docs`, `${A}/images/笔记.md`])
    expect(text(`${A}/笔记.md`)).toBe('我的笔记\n')
    expect(text(`${A}/images/笔记.md`)).toBe('旧笔记\n')
    expect(text(`${A}/images/docs/old.txt`)).toBe('旧文件夹\n')
    expect(text(`${A}/docs/readme.txt`)).toBe('docs\n')
    expect(held()).toEqual([])
    // 重做：被替换的又放进去（重做前看得到会拿走它们）
    expect(fileHistory.peek(ctx, course.id, A).redo).toMatchObject({ moving: [`${A}/笔记.md`, `${A}/docs`], holding: [`${A}/images/笔记.md`, `${A}/images/docs`] })
    const again = await redo(r.undoId)
    expect(again).toMatchObject({ removed: [`${A}/images/笔记.md`, `${A}/images/docs`], failed: [] })
    expect(text(`${A}/images/笔记.md`)).toBe('我的笔记\n')
    expect(held()).toEqual([r.undoId])

    // 这次不撤销：退出应用时移到废纸篓
    await fileHistory.trashHeldFiles(ctx)
    expect(ctx.trashed.map((t) => t.slice(t.indexOf('move-held')))).toEqual([join('move-held', r.undoId!, '0', '笔记.md'), join('move-held', r.undoId!, '1', 'docs')])
    expect(existsSync(join(ctx.paths.userData, 'move-held'))).toBe(false)
    await expect(undo(r.undoId)).rejects.toThrow('这一步已经撤销过了')
  })

  it('文件替换文件夹（和 Finder 一样整个替换，撤销时文件夹回来）；已有的那个是要移动的项目所在的文件夹时不能替换', async () => {
    await setup({ [`${A}/docs/images/x.txt`]: '旧图片文件夹\n', [`${A}/a/a/inner.md`]: 'inner\n' })
    const c = await move([`${A}/images`], `${A}/docs`)
    expect(c.conflicts).toEqual([{ from: `${A}/images`, type: 'dir', existing: `${A}/docs/images`, existingType: 'dir', canReplace: true }])

    // a/a 移到作业文件夹：已有的 a 就是它所在的文件夹
    const inner = await move([`${A}/a/a`], A)
    expect(inner.conflicts).toEqual([{ from: `${A}/a/a`, type: 'dir', existing: `${A}/a`, existingType: 'dir', canReplace: false }])
    await expect(move([`${A}/a/a`], A, { [`${A}/a/a`]: 'replace' })).rejects.toThrow('「a」里面有要移动的项目，不能替换它')
    const both = await move([`${A}/a/a`], A, { [`${A}/a/a`]: 'keepBoth' })
    expect(both.moved).toEqual([{ from: `${A}/a/a`, to: `${A}/a 2`, type: 'dir' }])

    // 文件替换文件夹
    writeFileSync(p(`${A}/docs/notes`), '文件\n')
    mkdirSync(p(`${A}/images/notes`))
    writeFileSync(p(`${A}/images/notes/1.md`), '文件夹里的\n')
    const r = await move([`${A}/docs/notes`], `${A}/images`, { [`${A}/docs/notes`]: 'replace' })
    expect(r.replaced).toEqual([`${A}/images/notes`])
    expect(text(`${A}/images/notes`)).toBe('文件\n')
    await undo(r.undoId)
    expect(text(`${A}/images/notes/1.md`)).toBe('文件夹里的\n')
    expect(text(`${A}/docs/notes`)).toBe('文件\n')
  })

  const caseInsensitive = (): boolean => {
    const dir = makeTempDir('case-')
    writeFileSync(join(dir, 'a'), '')
    const yes = existsSync(join(dir, 'A'))
    removeDir(dir)
    return yes
  }

  it.runIf(caseInsensitive())('不区分大小写的磁盘：只是大小写不同也算重名，显示已有的名字；替换后撤销，两个都回到原来的名字', async () => {
    await setup({ [`${A}/Notes.md`]: '新的\n', [`${A}/images/notes.md`]: '旧的\n' })
    const c = await move([`${A}/Notes.md`], `${A}/images`)
    expect(c.conflicts).toEqual([{ from: `${A}/Notes.md`, type: 'file', existing: `${A}/images/notes.md`, existingType: 'file', canReplace: true }])
    const r = await move([`${A}/Notes.md`], `${A}/images`, { [`${A}/Notes.md`]: 'replace' })
    expect(r.moved).toEqual([{ from: `${A}/Notes.md`, to: `${A}/images/Notes.md`, type: 'file' }])
    expect(readdirSync(p(`${A}/images`))).toContain('Notes.md')
    expect(readdirSync(p(`${A}/images`))).not.toContain('notes.md')
    await undo(r.undoId)
    expect(readdirSync(p(A))).toContain('Notes.md')
    expect(readdirSync(p(`${A}/images`))).toContain('notes.md')
    expect(text(`${A}/images/notes.md`)).toBe('旧的\n')
    // 保留两者：改名时也不区分大小写
    const b = await move([`${A}/Notes.md`], `${A}/images`, { [`${A}/Notes.md`]: 'keepBoth' })
    expect(b.moved[0].to).toBe(`${A}/images/Notes 2.md`)
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('移到一半出错：说清楚哪一项、为什么，后面的没有移动，前面移动了的照样能撤销；替换掉的放回原处', async () => {
    await setup({ [`${A}/ro/y.md`]: 'y', [`${A}/images/y.md`]: '旧 y', [`${A}/z.md`]: 'z' })
    chmodSync(p(`${A}/ro`), 0o555)
    try {
      const r = await move([`${A}/笔记.md`, `${A}/ro/y.md`, `${A}/z.md`], `${A}/images`, { [`${A}/ro/y.md`]: 'replace' })
      expect(r.moved).toEqual([{ from: `${A}/笔记.md`, to: `${A}/images/笔记.md`, type: 'file' }])
      expect(r.failed).toEqual({ from: `${A}/ro/y.md`, error: '没有权限移动「y.md」' })
      expect(r.notMoved).toEqual([`${A}/z.md`])
      expect(r.replaced).toEqual([])
      expect(text(`${A}/images/y.md`)).toBe('旧 y')
      expect(text(`${A}/z.md`)).toBe('z')
      const u = await undo(r.undoId)
      expect(u).toMatchObject({ moves: moves([['images/笔记.md', '笔记.md']]), restored: [], failed: [] })
    } finally {
      chmodSync(p(`${A}/ro`), 0o755)
    }
  })

  it('撤销时原来的位置又有了同名的：这一项留在新位置并说原因（不覆盖），别的照常放回；重做只管放回去了的', async () => {
    await setup()
    const r = await move([`${A}/笔记.md`, `${A}/答案.md`], `${A}/docs`)
    writeFileSync(p(`${A}/笔记.md`), '新写的\n')
    const u = await undo(r.undoId)
    expect(u.moves).toEqual(moves([['docs/答案.md', '答案.md']]))
    expect(u.failed).toEqual([{ path: `${A}/docs/笔记.md`, error: '「assignment-01」里已经有「笔记.md」了，没有覆盖它' }])
    expect(text(`${A}/docs/笔记.md`)).toBe('我的笔记\n')
    expect(text(`${A}/笔记.md`)).toBe('新写的\n')
    // 不再记着的那一项不再算进名字里
    expect(fileHistory.peek(ctx, course.id, A).redo).toMatchObject({ names: ['答案.md'], moving: [`${A}/答案.md`] })
    expect((await redo(r.undoId)).moves).toEqual(moves([['答案.md', 'docs/答案.md']]))
    expect(text(`${A}/笔记.md`)).toBe('新写的\n')
  })

  it('应用数据目录在另一块磁盘上（EXDEV）：替换掉的复制过去再删掉，撤销时复制回来', async () => {
    await setup({ [`${A}/images/docs/old.txt`]: '旧文件夹\n' })
    exdev.on = true
    const r = await move([`${A}/docs`], `${A}/images`, { [`${A}/docs`]: 'replace' })
    expect(r.replaced).toEqual([`${A}/images/docs`])
    expect(readdirSync(join(ctx.paths.userData, 'move-held', r.undoId!, '0', 'docs'))).toEqual(['old.txt'])
    await undo(r.undoId)
    expect(text(`${A}/images/docs/old.txt`)).toBe('旧文件夹\n')
    expect(text(`${A}/docs/readme.txt`)).toBe('docs\n')
    expect(held()).toEqual([])
    expect(exdev.refused).toBe(2)
  })

  it('撤销只认这门课；退出应用时（trashHeldFiles）还放着的替换掉的、上次留下的都移到废纸篓', async () => {
    await setup({ [`${A}/images/笔记.md`]: '旧笔记\n' })
    const r = await move([`${A}/笔记.md`], `${A}/images`, { [`${A}/笔记.md`]: 'replace' })
    await expect(undo(r.undoId, 'someone__else')).rejects.toThrow()
    // 上次运行（崩溃了）留下的
    mkdirSync(join(ctx.paths.userData, 'move-held', 'old-run', '0'), { recursive: true })
    writeFileSync(join(ctx.paths.userData, 'move-held', 'old-run', '0', '旧.md'), 'x')
    expect(fileHistory.hasHeldFiles(ctx)).toBe(true)
    await fileHistory.trashHeldFiles(ctx)
    expect(ctx.trashed.map((t) => t.slice(t.indexOf('move-held')))).toEqual([
      join('move-held', r.undoId!, '0', '笔记.md'),
      join('move-held', 'old-run', '0', '旧.md')
    ])
    expect(fileHistory.hasHeldFiles(ctx)).toBe(false)
    await expect(undo(r.undoId)).rejects.toThrow('这一步已经撤销过了')
  })

  it('等工作区锁（不和同步、提交撞车）', async () => {
    await setup()
    let release!: () => void
    const lock = withWorktreeLock(ctx, course.id, () => new Promise<void>((r) => (release = r)))
    const moving = move([`${A}/笔记.md`], `${A}/docs`)
    await new Promise((r) => setTimeout(r, 50))
    expect(existsSync(p(`${A}/笔记.md`))).toBe(true)
    release()
    await lock
    expect((await moving).moved).toHaveLength(1)
    expect(existsSync(p(`${A}/docs/笔记.md`))).toBe(true)
  })
})
