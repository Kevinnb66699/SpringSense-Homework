// 备忘录（memos.ts）：单独的 memos.json、增删改和校验、坏文件、旧版本作业备忘（config.memos）的迁移
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sortMemos } from '@shared/memos'
import type { Memo } from '@shared/types'
import { createMemosApi } from '../src/main/api/memos'
import { removeCourse } from '../src/main/core/courses'
import { createMemo, deleteMemo, listMemos, markMemosReminded, migrateAssignmentMemos, updateMemo } from '../src/main/core/memos'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const ID = 'student__2026-TEST'
const KEY = `${ID}/assignment-01`
const T0 = Date.parse('2026-10-24T09:00:00Z')
const MIN = 60e3

let root: string
let ctx: TestContext
let clock: number

const userData = (): string => join(root, 'userData')
const memoFile = (): { version: number; items: Memo[]; migrated: string[] } => JSON.parse(readFileSync(join(userData(), 'memos.json'), 'utf8'))
const configFile = (): Record<string, unknown> => JSON.parse(readFileSync(join(userData(), 'config.json'), 'utf8'))
/** 「重启」：同一个数据目录重新建上下文（重新读 config.json 和 memos.json） */
const restart = (): TestContext => testContext(root, { now: () => new Date(clock) })
const memoEvents = (c: TestContext): number => c.events.filter((e) => e.type === 'memos-changed').length

beforeEach(() => {
  root = makeTempDir('memos-')
  clock = T0
  ctx = restart()
})

afterEach(() => removeDir(root))

describe('备忘录', () => {
  it('新建、修改、删除：去掉标题里的换行和首尾空白，每次都发 memos-changed；存在 memos.json，不进 config.json；重启后还在', async () => {
    const api = createMemosApi(ctx)
    const a = await api.create({ title: '  问助教\n实验数据 ', content: '  第一行\r\n第二行  \n', remindAt: null })
    expect(a).toMatchObject({ title: '问助教 实验数据', content: '第一行\n第二行', done: false, remindAt: null, createdAt: new Date(T0).toISOString() })
    expect(a.updatedAt).toBe(a.createdAt)
    expect(memoEvents(ctx)).toBe(1)

    clock += MIN
    const b = await api.update(a.id, { content: '第一行\n第二行\n第三行' })
    expect(b).toMatchObject({ id: a.id, title: '问助教 实验数据', content: '第一行\n第二行\n第三行', createdAt: a.createdAt, updatedAt: new Date(T0 + MIN).toISOString() })
    expect((await api.update(a.id, { done: true })).done).toBe(true)
    expect(memoEvents(ctx)).toBe(3)
    // 什么都没变：不写文件、不发事件
    const same = await api.update(a.id, { title: '问助教 实验数据', done: true })
    expect(same.updatedAt).toBe(new Date(T0 + MIN).toISOString())
    expect(memoEvents(ctx)).toBe(3)

    const c = await api.create({ title: '交实验报告', content: '', remindAt: '2026-10-25T21:00:00+08:00' })
    // 提醒时间统一存成 UTC
    expect(c.remindAt).toBe('2026-10-25T13:00:00.000Z')
    expect(memoFile()).toMatchObject({ version: 1, items: [{ id: a.id }, { id: c.id }] })
    expect(JSON.stringify(configFile())).not.toContain('问助教')

    expect((await listMemos(restart())).map((m) => m.title)).toEqual(['交实验报告', '问助教 实验数据'])
    await api.delete(a.id)
    // 已经删掉了也算成功
    await api.delete(a.id)
    expect((await listMemos(ctx)).map((m) => m.id)).toEqual([c.id])
    expect(memoFile().items.map((m) => m.id)).toEqual([c.id])
  })

  it('校验：标题必填、最多 200 字，内容最多 2 万字，提醒时间要带时区的 ISO 或 null，完成标记要是 true / false', async () => {
    await expect(createMemo(ctx, { title: ' \n ', content: '', remindAt: null })).rejects.toThrow('请填写标题')
    expect((await createMemo(ctx, { title: '字'.repeat(200), content: '字'.repeat(20000), remindAt: null })).content).toHaveLength(20000)
    await expect(createMemo(ctx, { title: '字'.repeat(201), content: '', remindAt: null })).rejects.toThrow('标题最多 200 个字')
    await expect(createMemo(ctx, { title: 'a', content: '字'.repeat(20001), remindAt: null })).rejects.toThrow('内容最多 20000 个字')
    for (const remindAt of ['明天', '2026-10-25', '2026-10-25T21:00', '2026-13-45T25:00:00Z', 1761400000000])
      await expect(createMemo(ctx, { title: 'a', content: '', remindAt: remindAt as never })).rejects.toThrow('提醒时间的格式不对')
    await expect(createMemo(ctx, { title: 42 as never, content: '', remindAt: null })).rejects.toThrow('备忘的格式不对')
    await expect(createMemo(ctx, null as never)).rejects.toThrow('备忘的格式不对')
    // 没传内容、提醒时间 = 空的、不提醒
    expect(await createMemo(ctx, { title: 'a' } as never)).toMatchObject({ content: '', remindAt: null })

    const m = await createMemo(ctx, { title: 'a', content: '', remindAt: null })
    await expect(updateMemo(ctx, m.id, { done: 'yes' as never })).rejects.toThrow('备忘的格式不对')
    await expect(updateMemo(ctx, m.id, { title: '' })).rejects.toThrow('请填写标题')
    await expect(updateMemo(ctx, m.id, { remindAt: 'x' })).rejects.toThrow('提醒时间的格式不对')
    await expect(updateMemo(ctx, 'nope', { done: true })).rejects.toThrow('找不到这条备忘')
    await expect(updateMemo(ctx, 42 as never, { done: true })).rejects.toThrow('找不到这条备忘')
    await expect(updateMemo(ctx, m.id, null as never)).rejects.toThrow('备忘的格式不对')
    // 出错的都没写进去
    expect((await listMemos(ctx)).map((x) => x.title)).toEqual(['a', 'a', '字'.repeat(200)])
  })

  it('顺序：没完成的在前（有提醒的按提醒时间，没有提醒的新建的在前），已完成的在后（最近改过的在前）', () => {
    const memo = (id: string, patch: Partial<Memo>): Memo => ({
      id,
      title: id,
      content: '',
      done: false,
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
      remindAt: null,
      ...patch
    })
    const at = (min: number): string => new Date(T0 + min * MIN).toISOString()
    const list = [
      memo('old', { createdAt: at(-60) }),
      memo('done-old', { done: true, updatedAt: at(5) }),
      memo('later', { remindAt: at(120) }),
      memo('new', { createdAt: at(10) }),
      memo('done-new', { done: true, updatedAt: at(50), remindAt: at(1) }),
      memo('soon', { remindAt: at(30) }),
      memo('passed', { remindAt: at(-30) })
    ]
    expect(sortMemos(list).map((m) => m.id)).toEqual(['passed', 'soon', 'later', 'new', 'old', 'done-new', 'done-old'])
  })

  it('改了提醒时间就重新提醒（清掉发过的标记）；同一个时刻换一种写法不算改', async () => {
    const m = await createMemo(ctx, { title: 'a', content: '', remindAt: '2026-10-24T18:00:00+08:00' })
    markMemosReminded(ctx, [m])
    expect((await listMemos(ctx))[0].remindedFor).toBe('2026-10-24T10:00:00.000Z')
    // 同一时刻
    let next = await updateMemo(ctx, m.id, { remindAt: '2026-10-24T10:00:00Z', content: '改了内容' })
    expect(next.remindedFor).toBe('2026-10-24T10:00:00.000Z')
    next = await updateMemo(ctx, m.id, { remindAt: '2026-10-24T19:00:00+08:00' })
    expect(next.remindedFor).toBeUndefined()
    expect(next.remindAt).toBe('2026-10-24T11:00:00.000Z')
    markMemosReminded(ctx, [next])
    next = await updateMemo(ctx, m.id, { remindAt: null })
    expect(next).toMatchObject({ remindAt: null })
    expect(next.remindedFor).toBeUndefined()
    // 发提醒的路上改了提醒时间：不记到新的时间上
    const n = await updateMemo(ctx, m.id, { remindAt: '2026-10-24T12:00:00Z' })
    await updateMemo(ctx, m.id, { remindAt: '2026-10-24T13:00:00Z' })
    markMemosReminded(ctx, [n])
    expect((await listMemos(ctx))[0].remindedFor).toBeUndefined()
  })

  it('文件坏了：另存为 .bak（已经有 .bak 的不覆盖），从空的开始，照常能写；单条坏掉的只丢那一条', async () => {
    mkdirSync(userData(), { recursive: true })
    writeFileSync(join(userData(), 'memos.json'), '{ 不是 JSON')
    expect(await listMemos(restart())).toEqual([])
    expect(readFileSync(join(userData(), 'memos.json.bak'), 'utf8')).toBe('{ 不是 JSON')
    const fresh = restart()
    await createMemo(fresh, { title: '重新开始', content: '', remindAt: null })
    expect(memoFile().items.map((m) => m.title)).toEqual(['重新开始'])

    writeFileSync(join(userData(), 'memos.json'), JSON.stringify({ version: 1, items: 'x' }))
    expect(await listMemos(restart())).toEqual([])
    const baks = readdirSync(userData()).filter((f) => f.endsWith('.bak')).sort()
    expect(baks).toHaveLength(2)
    expect(readFileSync(join(userData(), 'memos.json.bak'), 'utf8')).toBe('{ 不是 JSON')

    const good = { id: 'm1', title: '好的', content: '内容', done: true, createdAt: '2026-10-20T08:00:00Z', remindAt: '2026-10-21T08:00:00+08:00', assignmentKey: KEY }
    writeFileSync(
      join(userData(), 'memos.json'),
      JSON.stringify({ version: 1, items: [good, { id: 'm2', title: 3 }, null, { ...good, title: '重复的 id' }], migrated: [KEY, 7] })
    )
    const again = restart()
    expect(await listMemos(again)).toEqual([
      { id: 'm1', title: '好的', content: '内容', done: true, createdAt: '2026-10-20T08:00:00.000Z', updatedAt: '2026-10-20T08:00:00.000Z', remindAt: '2026-10-21T00:00:00.000Z', assignmentKey: KEY }
    ])
  })

  it('写文件失败：说清楚没保存，内存里还是原来的', async () => {
    await createMemo(ctx, { title: '已有的', content: '', remindAt: null })
    // 临时文件的位置被一个文件夹占着：写不进去
    mkdirSync(join(userData(), 'memos.json.tmp'))
    await expect(createMemo(ctx, { title: '新的', content: '', remindAt: null })).rejects.toThrow('备忘没能保存到这台电脑上')
    expect((await listMemos(ctx)).map((m) => m.title)).toEqual(['已有的'])
  })
})

describe('旧版本的作业备忘搬进备忘录', () => {
  beforeEach(async () => {
    await cloneFixtureCourse(ctx, await createCourseFixture(root))
    ctx.config.update((c) => {
      c.memos = {
        [KEY]: '第 3 题还没做完\n周五问助教',
        [`${ID}/nope`]: '作业文件夹不见了',
        'student__2026-GONE/assignment-09': '课已经移除了',
        [`${ID}/assignment-02`]: '   ',
        [`${ID}/CODE`]: 42 as never
      }
    })
    ctx = restart()
  })

  it('每个作业一条：标题「作业标题（课程名）」，读不出标题时用文件夹名；内容是原来的备忘，记下是哪个作业；config.memos 原样留着', async () => {
    const list = await listMemos(ctx)
    expect(list.map((m) => [m.title, m.content, m.assignmentKey])).toEqual([
      ['assignment-09', '课已经移除了', 'student__2026-GONE/assignment-09'],
      ['nope（2026-TEST）', '作业文件夹不见了', `${ID}/nope`],
      ['作业 1（2026-TEST）', '第 3 题还没做完\n周五问助教', KEY]
    ])
    expect(list.every((m) => !m.done && m.remindAt === null)).toBe(true)
    expect(memoEvents(ctx)).toBe(1)
    // 空的、不是文字的不搬（也不记下：旧版本以后在那里写了备忘照样搬）
    expect(memoFile().migrated).toEqual(['student__2026-GONE/assignment-09', KEY, `${ID}/nope`])
    // 热更新退回 0.2.5 时它还读 config.memos：不删
    expect(configFile().memos).toMatchObject({ [KEY]: '第 3 题还没做完\n周五问助教' })
  })

  it('只搬一次：重启不重复；搬过的在 config.memos 里又改了、在备忘录里删掉了都不再搬；旧版本后来新写的（新的作业）下次启动时搬过来', async () => {
    const first = await listMemos(ctx)
    expect(first).toHaveLength(3)
    expect(await migrateAssignmentMemos(ctx)).toBe(0)
    let again = restart()
    expect(await listMemos(again)).toEqual(first)

    await deleteMemo(again, first.find((m) => m.assignmentKey === `${ID}/nope`)!.id)
    // 热更新退回 0.2.5 期间：改了作业一的备忘，又给作业二写了一条
    again.config.update((c) => {
      c.memos = { ...c.memos, [KEY]: '旧版本里改过的', [`${ID}/assignment-02`]: '旧版本里新写的' }
    })
    clock += MIN
    again = restart()
    const list = await listMemos(again)
    expect(list.map((m) => [m.title, m.content])).toEqual([
      ['作业 2（2026-TEST）', '旧版本里新写的'],
      ['assignment-09', '课已经移除了'],
      ['作业 1（2026-TEST）', '第 3 题还没做完\n周五问助教']
    ])
    expect(await listMemos(restart())).toHaveLength(3)
  })

  it('刚启动就写备忘：等搬完再写，两边都在', async () => {
    await createMemo(ctx, { title: '新的', content: '', remindAt: null })
    expect((await listMemos(ctx)).map((m) => m.title)).toContain('新的')
    expect(await listMemos(ctx)).toHaveLength(4)
    expect(memoFile().items).toHaveLength(4)
  })

  it('移除课程：config.memos 里那门课的照旧删掉，备忘录里的不动（作业不在了就不显示「打开作业」）', async () => {
    await listMemos(ctx)
    await removeCourse(ctx, ID, { deleteLocal: false })
    expect(ctx.config.get().memos).toEqual({ 'student__2026-GONE/assignment-09': '课已经移除了' })
    expect(await listMemos(ctx)).toHaveLength(3)
    expect(existsSync(join(userData(), 'memos.json'))).toBe(true)
  })
})
