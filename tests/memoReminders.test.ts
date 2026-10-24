// 备忘提醒（memoReminders.ts）：到点发通知、重启不重复、补发、已完成的不提醒、改时间重新提醒、睡眠醒来
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Memo } from '@shared/types'
import { createMemoReminderScheduler, memoReminderText, type MemoReminderScheduler } from '../src/main/core/memoReminders'
import { createMemo, listMemos, updateMemo } from '../src/main/core/memos'
import { updateReminders } from '../src/main/core/reminders'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const NOW = Date.parse('2026-10-20T12:00:00+08:00')
const MIN = 60e3
const H = 3600e3

let root: string
let ctx: TestContext
let sched: MemoReminderScheduler

const at = (ms: number): string => new Date(ms).toISOString()
const titles = (c: TestContext = ctx): string[] => c.notifications.map((n) => n.title)
const memo = (title: string, remindAt: number | null, content = ''): Promise<Memo> =>
  createMemo(ctx, { title, content, remindAt: remindAt === null ? null : at(remindAt) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
  root = makeTempDir('memo-reminders-')
  ctx = testContext(root)
  sched = createMemoReminderScheduler(ctx)
  // 和主进程入口一样：每个事件都交给定时器
  const emit = ctx.emit
  ctx.emit = (e) => {
    emit(e)
    sched.onEvent(e)
  }
})

afterEach(() => {
  sched.stop()
  vi.useRealTimers()
  removeDir(root)
})

describe('备忘提醒', () => {
  it('到点发一条通知（标题、内容前几行），点通知打开这条备忘；记下发过了，界面收到 memos-changed', async () => {
    const m = await memo('问助教', NOW + 30 * MIN, '实验数据\n第 3 题')
    sched.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30 * MIN - 1_001)
    expect(ctx.notifications).toHaveLength(0)
    const before = ctx.events.length
    await vi.advanceTimersByTimeAsync(1)
    expect(ctx.notifications).toEqual([{ title: '备忘提醒：问助教', body: '实验数据\n第 3 题', openMemo: m.id }])
    expect((await listMemos(ctx))[0].remindedFor).toBe(m.remindAt)
    expect(ctx.events.slice(before)).toContainEqual({ type: 'memos-changed' })
    await vi.advanceTimersByTimeAsync(2 * H)
    expect(ctx.notifications).toHaveLength(1)
  })

  it('重启后不重复；应用没开着时过了提醒时间的，打开后补一条（写上原来的提醒时间），只补一次', async () => {
    await memo('交报告', NOW - 2 * H, '记得附图')
    await memo('还早', NOW + 5 * H)
    sched.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(titles()).toEqual(['备忘提醒：交报告'])
    expect(ctx.notifications[0].body).toMatch(/^记得附图\n提醒时间 10月\d+日 周[一二三四五六日] \d\d:\d\d$/)
    await sched.check()
    expect(ctx.notifications).toHaveLength(1)

    // 重启：同一个数据目录
    sched.stop()
    const again = testContext(root)
    const s2 = createMemoReminderScheduler(again)
    s2.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(again.notifications).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5 * H)
    expect(titles(again)).toEqual(['备忘提醒：还早'])
    s2.stop()
  })

  it('已完成的不提醒；到点照样记下（标上当时没有提醒），之后取消完成也不补这条过时的提醒', async () => {
    const a = await memo('已经做完了', NOW - H)
    const b = await memo('下午做完', NOW + H)
    await updateMemo(ctx, a.id, { done: true })
    await updateMemo(ctx, b.id, { done: true })
    sched.start()
    await vi.advanceTimersByTimeAsync(2 * H)
    expect(ctx.notifications).toHaveLength(0)
    const reminded = Object.fromEntries((await listMemos(ctx)).map((m) => [m.id, [m.remindedFor, m.remindSkipped]]))
    expect(reminded).toEqual({ [a.id]: [a.remindAt, true], [b.id]: [b.remindAt, true] })
    await updateMemo(ctx, a.id, { done: false })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(ctx.notifications).toHaveLength(0)
    expect((await listMemos(ctx)).find((m) => m.id === a.id)).toMatchObject({ done: false, remindSkipped: true })
    // 想要提醒就改一下提醒时间
    await updateMemo(ctx, a.id, { remindAt: at(Date.now() + MIN) })
    await vi.advanceTimersByTimeAsync(MIN)
    expect(titles()).toEqual(['备忘提醒：已经做完了'])
  })

  it('改了提醒时间重新提醒；去掉提醒时间就不提醒；没完成的改了内容不重复提醒', async () => {
    const m = await memo('问助教', NOW + MIN)
    sched.start()
    await vi.advanceTimersByTimeAsync(MIN)
    expect(ctx.notifications).toHaveLength(1)
    await updateMemo(ctx, m.id, { content: '改了内容' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(ctx.notifications).toHaveLength(1)

    await updateMemo(ctx, m.id, { remindAt: at(Date.now() + 10 * MIN) })
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(titles()).toEqual(['备忘提醒：问助教', '备忘提醒：问助教'])

    await updateMemo(ctx, m.id, { remindAt: at(Date.now() + 10 * MIN) })
    await updateMemo(ctx, m.id, { remindAt: null })
    await vi.advanceTimersByTimeAsync(H)
    expect(ctx.notifications).toHaveLength(2)

    // 改到更早：不用等原来约好的检查
    await updateMemo(ctx, m.id, { remindAt: at(Date.now() + 3 * H) })
    await vi.advanceTimersByTimeAsync(2_000)
    await updateMemo(ctx, m.id, { remindAt: at(Date.now() + 2 * MIN) })
    await vi.advanceTimersByTimeAsync(2 * MIN)
    expect(ctx.notifications).toHaveLength(3)
  })

  it('电脑睡眠醒来：约好的检查还没到（睡眠时计时器停着），醒来马上检查，不等刷新', async () => {
    await memo('睡醒了', NOW + 3 * H)
    sched.start()
    await vi.advanceTimersByTimeAsync(1_000)
    // 睡了 3 小时 10 分钟：钟表时间往前走了，计时器没走（最多 15 分钟检查一次，还要等将近 15 分钟）
    vi.setSystemTime(Date.now() + 190 * MIN)
    sched.resumed()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(titles()).toEqual(['备忘提醒：睡醒了'])
    expect(ctx.notifications[0].body).toMatch(/^提醒时间 /)

    // 醒来时没收到通知（没有 resumed）：两次检查最多隔 15 分钟
    await memo('第二条', Date.now() + 2 * H)
    await vi.advanceTimersByTimeAsync(1_000)
    vi.setSystemTime(Date.now() + 3 * H)
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(titles().at(-1)).toBe('备忘提醒：第二条')
  })

  it('截止提醒关掉了，备忘提醒照样发', async () => {
    updateReminders(ctx, { enabled: false })
    await memo('问助教', NOW + MIN)
    sched.start()
    await vi.advanceTimersByTimeAsync(MIN)
    expect(titles()).toEqual(['备忘提醒：问助教'])
  })

  it('记下提醒时写文件失败：不发（免得重复），1 分钟后再试，到时照样发；后面的提醒照常按时发', async () => {
    await memo('现在', NOW - MIN)
    await memo('一小时后', NOW + H)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    // 临时文件的位置被一个文件夹占着：memos.json 写不进去
    const tmp = join(root, 'userData', 'memos.json.tmp')
    mkdirSync(tmp)
    sched.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications).toHaveLength(0)
    expect(err).toHaveBeenCalledTimes(1)
    // 一直写不进去：每分钟再试，不会就此没了定时
    await vi.advanceTimersByTimeAsync(60_000)
    expect(err).toHaveBeenCalledTimes(2)
    rmSync(tmp, { recursive: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(titles()).toEqual(['备忘提醒：现在'])
    await vi.advanceTimersByTimeAsync(NOW + H - 1 - Date.now())
    expect(ctx.notifications).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(titles()).toEqual(['备忘提醒：现在', '备忘提醒：一小时后'])
    err.mockRestore()
  })

  it('发通知出错：已记下，不会反复发；还没 start 时 check 也能用（E2E 的 __ssReminderCheck）', async () => {
    await memo('a', NOW - MIN)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    ctx.shell.notify = () => {
      throw new Error('no notifications')
    }
    await sched.check()
    await sched.check()
    expect(err).toHaveBeenCalledTimes(1)
    expect((await listMemos(ctx))[0].remindedFor).toBeDefined()
    err.mockRestore()
  })
})

describe('备忘提醒的文字', () => {
  const m = (content: string, remindAt = NOW): Memo => ({
    id: 'x',
    title: '标题',
    content,
    done: false,
    createdAt: at(NOW),
    updatedAt: at(NOW),
    remindAt: at(remindAt)
  })
  const now = new Date(NOW)

  it('正文是内容的前三行（去掉空行），太长截断；没有内容时说点一下打开；晚了 5 分钟以上写上原来的提醒时间', () => {
    expect(memoReminderText(m('第一行\n\n  第二行  \n第三行'), now)).toEqual({ title: '备忘提醒：标题', body: '第一行\n第二行\n第三行' })
    expect(memoReminderText(m('1\n2\n3\n4'), now).body).toBe('1\n2\n3…')
    const long = memoReminderText(m('字'.repeat(300)), now).body
    expect(long).toHaveLength(120)
    expect(long.endsWith('…')).toBe(true)
    expect(memoReminderText(m(''), now).body).toBe('点一下打开备忘录')
    expect(memoReminderText(m('', NOW - 4 * MIN), now).body).toBe('点一下打开备忘录')
    expect(memoReminderText(m('内容', NOW - 6 * MIN), now).body).toMatch(/^内容\n提醒时间 10月(19|20|21)日 周[一二三] \d\d:\d\d$/)
  })
})
