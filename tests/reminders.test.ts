import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import { createSettingsApi } from '../src/main/api/settings'
import { setAssignmentOverride } from '../src/main/core/assignments'
import {
  createReminderScheduler,
  formatTimeLeft,
  needsReminder,
  reminderSettings,
  reminderText,
  updateReminders,
  type ReminderScheduler
} from '../src/main/core/reminders'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal, type TestContext } from './helpers/fixtures'

const ID = 'student__2026-TEST'
const NOW = Date.parse('2026-10-20T12:00:00+08:00')
const MIN = 60e3
const H = 3600e3

function item(dir: string, patch: Partial<AssignmentInfo> = {}): AssignmentInfo {
  return {
    key: `${ID}/${dir}`,
    courseId: ID,
    courseName: '2026-TEST',
    dir,
    title: `标题 ${dir}`,
    summary: null,
    requirements: [],
    deadline: null,
    deadlineText: null,
    deadlineSource: 'manual',
    isAssignment: true,
    hidden: false,
    archived: false,
    publishedAt: null,
    updatedAt: null,
    status: 'not_submitted',
    lastSubmittedAt: null,
    changedFiles: 0,
    category: 'ongoing',
    extraction: 'skipped',
    override: {},
    time: { aiMinutes: null, aiBasis: null, ai: 'skipped', manualMinutes: null, spentMs: 0 },
    ...patch
  }
}

const at = (ms: number): string => new Date(ms).toISOString()
const refreshDone = { type: 'refresh-state', state: { running: false, lastAt: null } } as const

let root: string
let ctx: TestContext

beforeEach(() => {
  root = makeTempDir('reminders-')
  ctx = testContext(root)
})

afterEach(() => {
  vi.useRealTimers()
  removeDir(root)
})

describe('要不要提醒', () => {
  it('只提醒有截止时间、没隐藏、没归档、还没提交过的；AI 提取中的先不提醒', () => {
    const d = at(NOW + H)
    expect(needsReminder(item('a', { deadline: d }))).toBe(true)
    expect(needsReminder(item('a', { deadline: d, status: 'editing', changedFiles: 2 }))).toBe(true)
    // 只提交在本机、从没推送成功过：还是没交
    expect(needsReminder(item('a', { deadline: d, status: 'unpushed' }))).toBe(true)
    expect(needsReminder(item('a', { deadline: d, status: 'unpushed', lastSubmittedAt: at(NOW - H) }))).toBe(false)
    expect(needsReminder(item('a', { deadline: d, status: 'submitted', lastSubmittedAt: at(NOW - H) }))).toBe(false)
    expect(needsReminder(item('a', { deadline: d, status: 'modified_after_submit', lastSubmittedAt: at(NOW - H) }))).toBe(false)
    expect(needsReminder(item('a', { deadline: d, hidden: true }))).toBe(false)
    expect(needsReminder(item('a', { deadline: d, archived: true }))).toBe(false)
    expect(needsReminder(item('a', { deadline: d, extraction: 'pending' }))).toBe(false)
    expect(needsReminder(item('a', { deadline: null }))).toBe(false)
  })

  it('剩余时间按分钟四舍五入；提醒写明作业、课程、状态和截止时间', () => {
    expect(formatTimeLeft(24 * H)).toBe('1 天')
    expect(formatTimeLeft(24 * H - 2000)).toBe('1 天')
    expect(formatTimeLeft(27 * H)).toBe('1 天 3 小时')
    expect(formatTimeLeft(2 * H)).toBe('2 小时')
    expect(formatTimeLeft(90 * MIN)).toBe('1 小时 30 分钟')
    expect(formatTimeLeft(25 * MIN)).toBe('25 分钟')
    expect(formatTimeLeft(10_000)).toBe('1 分钟')

    const now = new Date(NOW)
    const t = reminderText(item('assignment-01', { deadline: at(NOW + 2 * H) }), now)
    expect(t.title).toBe('还有 2 小时截止：标题 assignment-01')
    expect(t.body).toContain('2026-TEST · 还没提交')
    // 本机时间（跑测试的电脑不一定在北京时间，时区也不一定差整小时，如印度 +5:30）
    expect(t.body).toMatch(/截止时间 10月(19|20|21)日 周[一二三] \d\d:\d\d/)
    if (-new Date(NOW).getTimezoneOffset() !== 480) expect(t.body).toContain('（北京时间 10月20日 14:00）')
    expect(reminderText(item('a', { deadline: at(NOW + H), status: 'editing', changedFiles: 2 }), now).body).toContain('有 2 个文件改了还没提交')
    expect(reminderText(item('a', { deadline: at(NOW + H), status: 'unpushed' }), now).body).toContain('还没推送到作业库')
  })
})

describe('提醒设置', () => {
  it('没设置过：开，提前 1 天和 2 小时；配置里的坏值退回默认', () => {
    expect(reminderSettings(ctx)).toEqual({ enabled: true, leadMinutes: [1440, 120] })
    ctx.config.update((c) => {
      c.reminders = { enabled: 'yes', leadMinutes: 'x' } as never
    })
    expect(reminderSettings(ctx)).toEqual({ enabled: true, leadMinutes: [1440, 120] })
  })

  it('只改传了的项，提前量去重、从大到小；不合法的拒绝', async () => {
    const api = createSettingsApi(ctx)
    let view = await api.setReminders({ leadMinutes: [30, 4320, 30] })
    expect(view.reminders).toEqual({ enabled: true, leadMinutes: [4320, 30] })
    view = await api.setReminders({ enabled: false })
    expect(view.reminders).toEqual({ enabled: false, leadMinutes: [4320, 30] })
    // 一个都不选也可以（等于不提醒）
    expect((await api.setReminders({ enabled: true, leadMinutes: [] })).reminders).toEqual({ enabled: true, leadMinutes: [] })
    await expect(api.setReminders({ leadMinutes: [0] })).rejects.toThrow('提前的时间不对')
    await expect(api.setReminders({ leadMinutes: [1.5] })).rejects.toThrow('提前的时间不对')
    await expect(api.setReminders({ leadMinutes: [30 * 1440] })).rejects.toThrow('提前的时间不对')
    await expect(api.setReminders({ leadMinutes: 'x' as never })).rejects.toThrow('提前的时间不对')
    await expect(api.setReminders({ enabled: 'no' as never })).rejects.toThrow('参数不对')
    expect(reminderSettings(ctx)).toEqual({ enabled: true, leadMinutes: [] })
    // 存在配置的顶层（旧版本读写时原样保留）
    const file = JSON.parse(readFileSync(join(root, 'userData', 'config.json'), 'utf8'))
    expect(file.reminders).toEqual({ enabled: true, leadMinutes: [] })
  })

  it('测试提醒：发一条不带作业的通知；不支持通知时说明', async () => {
    const api = createSettingsApi(ctx)
    const r = await api.testReminder()
    expect(r.ok).toBe(true)
    expect(r.message).toContain('系统设置 → 通知')
    expect(ctx.notifications).toEqual([{ title: '截止提醒测试', body: expect.stringContaining('会像这样提醒你') }])
    ctx.shell.notify = () => false
    expect(await api.testReminder()).toEqual({ ok: false, message: '这台电脑不支持系统通知，没法发截止提醒' })
  })

  it('旧版本的配置（没有 reminders）照常读；新字段和旧版本的作业备忘（memos）在重新读配置后还在', () => {
    ctx.config.update((c) => {
      c.memos = { [`${ID}/assignment-01`]: '旧版本写的备忘' }
    })
    expect(reminderSettings(testContext(root))).toEqual({ enabled: true, leadMinutes: [1440, 120] })
    const fresh = testContext(root)
    fresh.config.update((c) => {
      c.reminders = { enabled: false, leadMinutes: [30] }
      c.remindersSent = { [`${ID}/assignment-01`]: { deadline: at(NOW + H), leads: [1440] } }
    })
    const reread = testContext(root)
    expect(reminderSettings(reread)).toEqual({ enabled: false, leadMinutes: [30] })
    expect(reread.config.get().remindersSent).toEqual({ [`${ID}/assignment-01`]: { deadline: at(NOW + H), leads: [1440] } })
    expect(reread.config.get().memos).toEqual({ [`${ID}/assignment-01`]: '旧版本写的备忘' })
  })
})

describe('定时提醒', () => {
  let list: AssignmentInfo[]
  let calls: number
  let sched: ReminderScheduler

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW })
    list = []
    calls = 0
    sched = createReminderScheduler(ctx, {
      list: async () => {
        calls++
        return list
      }
    })
  })
  afterEach(() => sched.stop())

  it('启动后等第一次刷新结束才检查；之后按提前量准时提醒，每个提前量一条', async () => {
    list = [item('assignment-01', { deadline: at(NOW + 30 * H) })]
    sched.start()
    // 刷新期间作业有变化：还没开始检查，不急着查
    sched.onEvent({ type: 'assignments-changed' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls).toBe(0)
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toBe(1)
    expect(ctx.notifications).toHaveLength(0)

    // 提前 1 天：截止前 24 小时整（现在是启动后 31 秒）
    await vi.advanceTimersByTimeAsync(6 * H - 31_000 - 1)
    expect(ctx.notifications).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 1 天截止：标题 assignment-01'])
    expect(ctx.notifications[0].open).toEqual({ courseId: ID, dir: 'assignment-01' })

    // 提前 2 小时
    await vi.advanceTimersByTimeAsync(22 * H)
    expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 1 天截止：标题 assignment-01', '还有 2 小时截止：标题 assignment-01'])
    // 截止之后不再提醒
    await vi.advanceTimersByTimeAsync(10 * H)
    expect(ctx.notifications).toHaveLength(2)
    expect(ctx.config.get().remindersSent?.[`${ID}/assignment-01`]).toEqual({ deadline: at(NOW + 30 * H), leads: [1440, 120] })
  })

  it('刷新一直没结束：最多等 1 分钟就检查', async () => {
    sched.start()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(calls).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(1)
  })

  it('错过的提醒（应用没开着）：截止时间还没到就补一条，几个提前量都错过了也只发一条；重启后不重复', async () => {
    list = [item('assignment-01', { deadline: at(NOW + 90 * MIN) })]
    await sched.check()
    expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 1 小时 30 分钟截止：标题 assignment-01'])
    await sched.check()
    expect(ctx.notifications).toHaveLength(1)

    // 重启：同一个数据目录重新读配置
    const again = testContext(root)
    const sched2 = createReminderScheduler(again, { list: async () => list })
    await sched2.check()
    expect(again.notifications).toHaveLength(0)
  })

  it('截止时间改了（延期、手动改、AI 重新提取）按新的重新提醒；截止时间写法不同但时刻相同不算改', async () => {
    const deadline = NOW + 90 * MIN
    list = [item('assignment-01', { deadline: at(deadline) })]
    await sched.check()
    expect(ctx.notifications).toHaveLength(1)
    // 同一时刻的北京时间写法
    list = [item('assignment-01', { deadline: new Date(deadline + 8 * H).toISOString().replace('Z', '+08:00') })]
    await sched.check()
    expect(ctx.notifications).toHaveLength(1)
    // 延期到 3 小时后：提前 1 天的已经错过 → 补一条；提前 2 小时的到点再提醒
    list = [item('assignment-01', { deadline: at(NOW + 3 * H) })]
    await sched.check()
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 3 小时截止：标题 assignment-01')
    sched.start()
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(H)
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 2 小时截止：标题 assignment-01')
    expect(ctx.notifications).toHaveLength(3)
  })

  it('设置里后来加了更早的提前量：已经按更近的提前量提醒过就不再补；没提醒过的照常补一条', async () => {
    list = [item('assignment-01', { deadline: at(NOW + 90 * MIN) }), item('assignment-02', { deadline: at(NOW + 10 * H) })]
    await sched.check()
    // 作业一：1 天和 2 小时一起补了一条；作业二：提前 1 天的补了一条，提前 2 小时的还没到
    expect(ctx.notifications.map((n) => n.open?.dir)).toEqual(['assignment-01', 'assignment-02'])
    updateReminders(ctx, { leadMinutes: [4320, 1440, 120] })
    await sched.check()
    expect(ctx.notifications).toHaveLength(2)
    expect(ctx.config.get().remindersSent?.[`${ID}/assignment-01`]?.leads).toEqual([4320, 1440, 120])
    expect(ctx.config.get().remindersSent?.[`${ID}/assignment-02`]?.leads).toEqual([4320, 1440])
    // 加上提前 30 分钟：还没到，到点照常提醒
    updateReminders(ctx, { leadMinutes: [4320, 1440, 120, 30] })
    sched.start()
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(60 * MIN)
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 30 分钟截止：标题 assignment-01')
    expect(ctx.notifications).toHaveLength(3)

    // 从没提醒过的作业（刚加上截止时间），新加的提前量已经过了：补一条
    list = [...list, item('assignment-03', { deadline: at(Date.now() + 5 * H) })]
    await sched.check()
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 5 小时截止：标题 assignment-03')
    expect(ctx.notifications).toHaveLength(4)
  })

  it('电脑睡眠醒来：约好的检查还没到（睡眠时计时器停着），醒来 1 秒内也会检查，补上睡眠时错过的提醒', async () => {
    list = [item('assignment-01', { deadline: at(NOW + 3 * H) })]
    sched.start()
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(1_000)
    // 提前 1 天的已经错过：补一条；提前 2 小时的还要等将近 1 小时（最多 15 分钟检查一次）
    expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 3 小时截止：标题 assignment-01'])
    // 睡了 2 小时 50 分钟：钟表时间往前走了，计时器没走，醒来时约好的检查还要将近 15 分钟
    vi.setSystemTime(Date.now() + 170 * MIN)
    sched.poke()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 3 小时截止：标题 assignment-01', '还有 10 分钟截止：标题 assignment-01'])

    // 醒来时没有收到通知（没有 poke），作业有变化也照样 30 秒内检查，不用等旧的计时器
    list = [...list, item('assignment-02', { deadline: at(Date.now() + 3 * H + 30_000) })]
    await sched.check()
    expect(ctx.notifications).toHaveLength(3)
    vi.setSystemTime(Date.now() + 170 * MIN)
    sched.onEvent({ type: 'assignments-changed' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 10 分钟截止：标题 assignment-02')
    expect(ctx.notifications).toHaveLength(4)
  })

  it('电脑醒来（resumed）：等醒来后的刷新结束再查（提交状态是新的），刷新没来也最多等 1 分钟', async () => {
    list = [item('assignment-01', { deadline: at(NOW + 3 * H) })]
    sched.start()
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications).toHaveLength(1)
    vi.setSystemTime(Date.now() + 170 * MIN)
    const before = calls
    sched.resumed()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toBe(before)
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 10 分钟截止：标题 assignment-01')

    // 刷新一直不来（离线、自动刷新关着）：1 分钟后照样查
    list = [...list, item('assignment-02', { deadline: at(Date.now() + 3 * H + 30_000) })]
    await sched.check()
    vi.setSystemTime(Date.now() + 170 * MIN)
    sched.resumed()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(ctx.notifications.map((n) => n.title).at(-1)).not.toBe('还有 10 分钟截止：标题 assignment-02')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications.map((n) => n.title).at(-1)).toBe('还有 10 分钟截止：标题 assignment-02')
  })

  it('真要发提醒前再看一次提交状态：已经交了（比如在别的电脑上）就不发，只记下', async () => {
    const pending = item('assignment-01', { deadline: at(NOW + 90 * MIN) })
    let round = 0
    const s2 = createReminderScheduler(ctx, { list: async () => (round++ === 0 ? [pending] : [{ ...pending, status: 'submitted' }]) })
    await s2.check()
    s2.stop()
    expect(ctx.notifications).toHaveLength(0)
    expect(ctx.config.get().remindersSent?.[`${ID}/assignment-01`]?.leads).toEqual([1440, 120])
  })

  it('已提交、隐藏、归档、提取中、已截止、没有截止时间的不提醒', async () => {
    const d = at(NOW + H)
    list = [
      item('todo', { deadline: d }),
      item('editing', { deadline: d, status: 'editing', changedFiles: 2 }),
      item('submitted', { deadline: d, status: 'submitted', lastSubmittedAt: at(NOW - H), category: 'history' }),
      item('hidden', { deadline: d, hidden: true }),
      item('archived', { deadline: d, archived: true }),
      item('pending', { deadline: d, extraction: 'pending' }),
      item('overdue', { deadline: at(NOW - MIN) }),
      item('none')
    ]
    await sched.check()
    expect(ctx.notifications.map((n) => n.open?.dir)).toEqual(['todo', 'editing'])
  })

  it('关掉提醒就不发；重新打开后补发还没截止的', async () => {
    list = [item('assignment-01', { deadline: at(NOW + H) })]
    updateReminders(ctx, { enabled: false })
    await sched.check()
    expect(ctx.notifications).toHaveLength(0)
    expect(calls).toBe(0)
    sched.start()
    updateReminders(ctx, { enabled: true })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ctx.notifications).toHaveLength(1)
  })

  it('作业有变化 30 秒内重新检查，接连的变化不会把检查往后推', async () => {
    sched.start()
    sched.onEvent(refreshDone)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toBe(1)
    sched.onEvent({ type: 'assignments-changed' })
    await vi.advanceTimersByTimeAsync(20_000)
    sched.onEvent({ type: 'assignments-changed' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toBe(2)
    // 10 秒后就有一条要发：之后作业又有变化，也不会推到 30 秒后
    list = [item('assignment-01', { deadline: at(Date.now() + 2 * H + 10_000) })]
    await sched.check()
    expect(ctx.notifications).toHaveLength(1)
    sched.onEvent({ type: 'courses-changed' })
    await vi.advanceTimersByTimeAsync(10_000)
    // 每次真要发提醒前会再扫描一遍（看看是不是已经交了）：两次检查都发了，各扫两遍
    expect(calls).toBe(6)
    expect(ctx.notifications).toHaveLength(2)
  })

  it('过了截止时间的记录清掉，坏掉的记录也清掉', async () => {
    ctx.config.update((c) => {
      c.remindersSent = {
        [`${ID}/old`]: { deadline: at(NOW - H), leads: [1440] },
        [`${ID}/broken`]: { deadline: 'x' } as never,
        [`${ID}/assignment-01`]: { deadline: at(NOW + 90 * MIN), leads: [1440, 120] }
      }
    })
    list = [item('assignment-01', { deadline: at(NOW + 90 * MIN) })]
    await sched.check()
    expect(ctx.notifications).toHaveLength(0)
    expect(Object.keys(ctx.config.get().remindersSent ?? {})).toEqual([`${ID}/assignment-01`])
  })

  it('扫描出错不影响之后的检查；发通知出错也已记下，不会反复发', async () => {
    let fail = true
    const s = createReminderScheduler(ctx, {
      list: async () => {
        if (fail) throw new Error('boom')
        return [item('assignment-01', { deadline: at(NOW + H) })]
      }
    })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await s.check()
    fail = false
    ctx.shell.notify = () => {
      throw new Error('no notifications')
    }
    await s.check()
    await s.check()
    expect(err).toHaveBeenCalledTimes(2)
    expect(ctx.config.get().remindersSent?.[`${ID}/assignment-01`]?.leads).toEqual([1440, 120])
    err.mockRestore()
  })
})

describe('真实仓库', () => {
  it('扫描课程：只提醒没提交、没隐藏的作业；截止时间远的不提醒', async () => {
    const fx = await createCourseFixture(root, {
      'assignment-01/README.md': '# 作业一\n',
      'assignment-02/README.md': '# 作业二\n',
      'assignment-03/README.md': '# 作业三\n',
      'assignment-04/README.md': '# 作业四\n\n截止时间：2099 年 1 月 1 日 21:00\n'
    })
    const real = testContext(root, { now: () => new Date(NOW) })
    const course = await cloneFixtureCourse(real, fx)
    writeLocal(course, { 'assignment-03/answer.md': '答案' })
    await git(course.localPath, ['add', '-A'])
    await git(course.localPath, ['commit', '-m', '提交作业三'], { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com' })
    await git(course.localPath, ['push', 'origin', 'HEAD:main'])
    const soon = at(NOW + 90 * MIN)
    await setAssignmentOverride(real, `${ID}/assignment-01`, { deadline: soon })
    await setAssignmentOverride(real, `${ID}/assignment-02`, { deadline: soon, hidden: true })
    await setAssignmentOverride(real, `${ID}/assignment-03`, { deadline: soon })

    await createReminderScheduler(real).check()
    expect(real.notifications).toEqual([
      { title: '还有 1 小时 30 分钟截止：作业一', body: expect.stringContaining('2026-TEST · 还没提交'), open: { courseId: ID, dir: 'assignment-01' } }
    ])
  })
})
