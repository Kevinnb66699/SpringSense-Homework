// 手动添加的作业：每一期的截止时间、看板上的卡片（这一期 / 上一期没完成 / 历史）、保存和校验、截止提醒
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import {
  BEIJING_TZ,
  convertedTime,
  convertWeekly,
  cycleKey,
  keyTime,
  localScheduleLabel,
  manualCards,
  nextDeadline,
  sameSchedule,
  scheduleLabel,
  weeklyDeadlines,
  zonedTime,
  zoneShift,
  type ManualAssignment,
  type WeeklySchedule
} from '@shared/manualAssignments'
import {
  createManualAssignment,
  deleteManualAssignment,
  linkManualToPlaza,
  listManualAssignments,
  setManualDone,
  updateManualAssignment,
  zoneManualCopies
} from '../src/main/core/manualAssignments'
import { createReminderScheduler } from '../src/main/core/reminders'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

/** 本机时间 2026-10-26 那一周的周一（按本机日期找，不管电脑在哪个时区） */
const MONDAY = (() => {
  const d = new Date(2026, 9, 26)
  while (d.getDay() !== 1) d.setDate(d.getDate() - 1)
  return d
})()
/** 那一周的某天（0 = 周一 … 6 = 周日）本机时间 h:m；week 往后几周 */
const day = (offset: number, h = 0, m = 0, week = 0): Date => new Date(MONDAY.getFullYear(), MONDAY.getMonth(), MONDAY.getDate() + offset + week * 7, h, m)
const iso = (d: Date): string => d.toISOString()
/** 每周的一期的标识（本机的日期时间） */
const ck = (d: Date): string => cycleKey({ kind: 'weekly', weekdays: [4], time: '21:00' }, d)

/** 每周四 21:00 截止，周一 9:00 新建 */
function weekly(patch: Partial<ManualAssignment> = {}): ManualAssignment {
  return {
    id: 'm-1',
    title: '周练',
    note: '',
    courseId: null,
    schedule: { kind: 'weekly', weekdays: [4], time: '21:00' },
    since: iso(day(0, 9)),
    done: {},
    createdAt: iso(day(0, 9)),
    updatedAt: iso(day(0, 9)),
    ...patch
  }
}
const states = (m: ManualAssignment, now: Date): [string, string][] => manualCards(m, now).map((c) => [c.state, c.deadline])

describe('每一期的截止时间', () => {
  it('每周：按本机的星期几和时间往后排，可以一周几天；新建之前的不算', () => {
    expect(weeklyDeadlines({ weekdays: [4], time: '21:00' }, day(0, 9), day(13, 23))).toEqual([day(3, 21), day(3, 21, 0, 1)])
    // 周二和周四；周二 22:00 新建：当天 21:00 那期不算
    expect(weeklyDeadlines({ weekdays: [2, 4], time: '21:00' }, day(1, 22), day(8, 23))).toEqual([day(3, 21), day(1, 21, 0, 1)])
    expect(nextDeadline({ kind: 'weekly', weekdays: [4], time: '21:00' }, day(3, 21))).toEqual(day(3, 21, 0, 1))
    expect(nextDeadline({ kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], time: '08:00' }, day(2, 7))).toEqual(day(2, 8))
    expect(nextDeadline({ kind: 'once', deadline: iso(day(2, 8)) }, day(2, 9))).toBeNull()
  })

  it('标签：一次性 / 每周四 21:00 / 每周二、周四 / 每天（周一在前）', () => {
    expect(scheduleLabel({ kind: 'once', deadline: iso(day(2)) })).toBe('一次性')
    expect(scheduleLabel({ kind: 'weekly', weekdays: [4], time: '21:00' })).toBe('每周四 21:00')
    expect(scheduleLabel({ kind: 'weekly', weekdays: [0, 2, 4], time: '08:30' })).toBe('每周二、周四、周日 08:30')
    expect(scheduleLabel({ kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], time: '21:00' })).toBe('每天 21:00')
  })
})

describe('看板上的卡片', () => {
  it('还没到截止时间：只有这一期；点了完成就收起（进历史），截止时间一过出现下一期', () => {
    const m = weekly()
    expect(states(m, day(2, 10))).toEqual([['current', iso(day(3, 21))]])
    const done = weekly({ done: { [ck(day(3, 21))]: iso(day(2, 11)) } })
    expect(manualCards(done, day(2, 12)).map((c) => [c.state, c.category, c.doneAt])).toEqual([['done', 'history', iso(day(2, 11))]])
    // 周四 21:00 一过：下一期
    expect(states(done, day(3, 21, 1))).toEqual([
      ['current', iso(day(3, 21, 0, 1))],
      ['done', iso(day(3, 21))]
    ])
  })

  it('过了截止时间还没完成：上一期留着（已截止），和这一期两张卡片并存；完成了上一期就收起', () => {
    const m = weekly()
    const now = day(4, 10)
    expect(manualCards(m, now).map((c) => [c.state, c.category, c.deadline])).toEqual([
      ['current', 'ongoing', iso(day(3, 21, 0, 1))],
      ['overdue', 'ongoing', iso(day(3, 21))]
    ])
    const later = weekly({ done: { [ck(day(3, 21))]: iso(day(4, 11)) } })
    expect(states(later, now)).toEqual([
      ['current', iso(day(3, 21, 0, 1))],
      ['done', iso(day(3, 21))]
    ])
  })

  it('连着几期没完成：最近一期「已截止」，更早的进历史（未完成）；历史最多 10 期', () => {
    const now = day(4, 10, 0, 2)
    expect(states(weekly(), now)).toEqual([
      ['current', iso(day(3, 21, 0, 3))],
      ['overdue', iso(day(3, 21, 0, 2))],
      ['missed', iso(day(3, 21, 0, 1))],
      ['missed', iso(day(3, 21))]
    ])
    const cards = manualCards(weekly(), day(4, 10, 0, 20))
    expect(cards.filter((c) => c.category === 'ongoing')).toHaveLength(2)
    expect(cards.filter((c) => c.category === 'history')).toHaveLength(10)
  })

  it('一次性：没到截止 = 这一期；过了还没完成 = 已截止（一直留着）；完成了进历史', () => {
    const once = weekly({ schedule: { kind: 'once', deadline: iso(day(2, 21)) } })
    expect(states(once, day(1))).toEqual([['current', iso(day(2, 21))]])
    expect(states(once, day(5, 0, 0, 4))).toEqual([['overdue', iso(day(2, 21))]])
    expect(states({ ...once, done: { [iso(day(2, 21))]: iso(day(3)) } }, day(5))).toEqual([['done', iso(day(2, 21))]])
  })

  it('每期的 key 不一样（同一个作业的两张卡片并存时不冲突）', () => {
    const keys = manualCards(weekly(), day(4, 10)).map((c) => c.key)
    expect(new Set(keys).size).toBe(2)
    expect(keys[0]).toBe(`manual/m-1/${ck(day(3, 21, 0, 1))}`)
  })
})

describe('保存和校验', () => {
  let root = ''
  let ctx: TestContext
  let now = day(0, 9)
  beforeEach(() => {
    root = makeTempDir('manual-')
    now = day(0, 9)
    ctx = testContext(root, { now: () => now })
  })
  afterEach(() => removeDir(root))
  const changed = (): number => ctx.events.filter((e) => e.type === 'manual-assignments-changed').length

  it('新建、修改、完成、撤销、删除；存在 manual-assignments.json，重启后还在；每次变化都通知界面', () => {
    const m = createManualAssignment(ctx, { title: '  周练\n第 3 章 ', note: ' 做完 3.1–3.5 ', courseId: null, schedule: { kind: 'weekly', weekdays: [4, 4, 2], time: '21:00' } })
    expect(m).toMatchObject({ title: '周练 第 3 章', note: '做完 3.1–3.5', courseId: null, schedule: { kind: 'weekly', weekdays: [2, 4], time: '21:00' }, since: iso(now), done: {} })
    expect(m.id).toMatch(/^m-/)
    expect(changed()).toBe(1)
    now = day(2, 10)
    const done = setManualDone(ctx, m.id, ck(day(3, 21)), true)
    expect(done.done).toEqual({ [ck(day(3, 21))]: iso(now) })
    // 重启（新的 ctx 读文件）
    const again = testContext(root, { now: () => now })
    expect(listManualAssignments(again)).toEqual([done])
    expect(setManualDone(ctx, m.id, ck(day(3, 21)), false).done).toEqual({})
    const edited = updateManualAssignment(ctx, m.id, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [2, 4], time: '21:00' } })
    // 循环规则没变：期从原来的时间开始算
    expect(edited.since).toBe(iso(day(0, 9)))
    deleteManualAssignment(ctx, m.id)
    deleteManualAssignment(ctx, m.id)
    expect(listManualAssignments(ctx)).toEqual([])
    expect(JSON.parse(readFileSync(join(ctx.paths.userData, 'manual-assignments.json'), 'utf8'))).toMatchObject({ version: 1, items: [] })
  })

  it('改了循环规则：从现在开始算新的期（以前的不补成「未完成」）；上一期没完成的照样留着，完成过的照样在历史里（界面上不能撤销）', () => {
    const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    now = day(4, 10, 0, 1)
    setManualDone(ctx, m.id, ck(day(3, 21)), true)
    // 第 4 周的周五：第 4 周的周四没完成（已截止），第 2、3 周的也没完成
    now = day(4, 10, 0, 3)
    const edited = updateManualAssignment(ctx, m.id, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [5], time: '21:00' } })
    expect(edited.since).toBe(iso(now))
    expect(edited.carried).toBe(ck(day(3, 21, 0, 3)))
    expect(states(edited, now)).toEqual([
      ['current', iso(day(4, 21, 0, 3))],
      ['overdue', iso(day(3, 21, 0, 3))],
      ['done', iso(day(3, 21))]
    ])
    expect(manualCards(edited, now).find((c) => c.deadline === iso(day(3, 21)))?.legacy).toBe(true)
    // 上一期完成了就收起
    expect(states(setManualDone(ctx, m.id, ck(day(3, 21, 0, 3)), true), now).map(([st]) => st)).toEqual(['current', 'done', 'done'])
    // 下一期也过了截止时间：留下的那一期进历史（未完成的那就是 missed；这里已经完成了）
    now = day(5, 10, 0, 3)
    expect(states(listManualAssignments(ctx)[0], now)[0]).toEqual(['current', iso(day(4, 21, 0, 4))])
  })

  it('这一期提前完成了再改规则（改时间、延期）：还算完成，不会又冒出来要你完成', () => {
    const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    now = day(2, 10)
    setManualDone(ctx, m.id, ck(day(3, 21)), true)
    const later = updateManualAssignment(ctx, m.id, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:30' } })
    expect(manualCards(later, now).map((c) => [c.state, c.deadline])).toEqual([['done', iso(day(3, 21, 30))]])
    // 一次性：做完了，老师延期
    const once = createManualAssignment(ctx, { title: '报告', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3, 21)) } })
    setManualDone(ctx, once.id, iso(day(3, 21)), true)
    const moved = updateManualAssignment(ctx, once.id, { title: '报告', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(5, 21)) } })
    expect(manualCards(moved, now).map((c) => [c.state, c.deadline])).toEqual([['done', iso(day(5, 21))]])
    // 改成的截止时间已经过了（其实是前天截止的）：完成记录挪过去，不丢
    const earlier = updateManualAssignment(ctx, once.id, { title: '报告', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(0, 21)) } })
    expect(manualCards(earlier, now).map((c) => [c.state, c.deadline])).toEqual([['done', iso(day(0, 21))]])
    expect(Object.values(earlier.done)).toEqual([iso(day(2, 10))])
  })

  it('一次性和每周互相改（同一个时刻）：完成过的还算完成', () => {
    const m = createManualAssignment(ctx, { title: '物理', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3, 21)) } })
    now = day(1, 10)
    setManualDone(ctx, m.id, iso(day(3, 21)), true)
    const weeklyNow = updateManualAssignment(ctx, m.id, { title: '物理', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    expect(manualCards(weeklyNow, now).map((c) => [c.state, c.deadline])).toEqual([['done', iso(day(3, 21))]])
    const back = updateManualAssignment(ctx, m.id, { title: '物理', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3, 21)) } })
    expect(manualCards(back, now).map((c) => [c.state, c.deadline])).toEqual([['done', iso(day(3, 21))]])
  })

  it('一次性的改截止时间（延期了）：不留旧的', () => {
    const m = createManualAssignment(ctx, { title: '报告', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(2, 21)) } })
    now = day(4)
    expect(states(listManualAssignments(ctx)[0], now)).toEqual([['overdue', iso(day(2, 21))]])
    const edited = updateManualAssignment(ctx, m.id, { title: '报告', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(2, 21, 0, 1)) } })
    expect(edited.carried).toBeUndefined()
    expect(states(edited, now)).toEqual([['current', iso(day(2, 21, 0, 1))]])
  })

  it('电脑换了时区：每周的期按本机的「星期几几点」认，完成过的还是完成', () => {
    const prev = process.env.TZ
    try {
      process.env.TZ = 'Asia/Shanghai'
      const at = new Date(2026, 9, 22, 21, 0)
      const m = weekly({ since: iso(new Date(2026, 9, 19, 9)), done: { [cycleKey({ kind: 'weekly', weekdays: [4], time: '21:00' }, at)]: iso(at) } })
      expect(manualCards(m, new Date(2026, 9, 23, 10)).map((c) => c.state)).toEqual(['current', 'done'])
      process.env.TZ = 'America/Los_Angeles'
      expect(manualCards(m, new Date(2026, 9, 23, 10)).map((c) => c.state)).toEqual(['current', 'done'])
    } finally {
      if (prev === undefined) delete process.env.TZ
      else process.env.TZ = prev
    }
  })

  it('属于哪门课：要是已添加的课；课后来移除了，修改时不改课照样能保存', async () => {
    const course = await cloneFixtureCourse(ctx, await createCourseFixture(root))
    const input = { title: '实验报告', note: '', courseId: course.id, schedule: { kind: 'once' as const, deadline: iso(day(3, 21)) } }
    const m = createManualAssignment(ctx, input)
    expect(m.courseId).toBe(course.id)
    expect(() => createManualAssignment(ctx, { ...input, courseId: 'nope' })).toThrow('找不到这门课')
    ctx.config.update((c) => {
      c.courses = []
    })
    expect(updateManualAssignment(ctx, m.id, { ...input, title: '实验报告（改）' }).courseId).toBe(course.id)
    expect(() => updateManualAssignment(ctx, m.id, { ...input, courseId: 'nope' })).toThrow('找不到这门课')
    expect(() => createManualAssignment(ctx, input)).toThrow('找不到这门课')
  })

  it('以后的版本写的（不认识的循环方式、规则里多的字段）：不显示，但保存时原样留着（热更新退回这一版时不丢）', () => {
    const file = join(ctx.paths.userData, 'manual-assignments.json')
    createManualAssignment(ctx, { title: '现在的', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3)) } })
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const future = { id: 'm-future', title: '每两周', schedule: { kind: 'biweekly', weekday: 4 }, createdAt: iso(day(0)) }
    raw.items[0].schedule.until = iso(day(30))
    raw.items.push(future)
    raw.version = 2
    writeFileSync(file, JSON.stringify(raw))
    const a = testContext(root, { now: () => now })
    expect(listManualAssignments(a).map((m) => m.title)).toEqual(['现在的'])
    createManualAssignment(a, { title: '新的', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3)) } })
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved.version).toBe(2)
    expect(saved.items).toContainEqual(future)
    expect(saved.items.find((i: { title: string }) => i.title === '现在的').schedule.until).toBe(iso(day(30)))
    // 只改名字（规则没变）：规则里以后的版本加的字段也留着
    const cur = listManualAssignments(a).find((m) => m.title === '现在的')!
    updateManualAssignment(a, cur.id, { title: '现在的（改）', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3)) } })
    expect(JSON.parse(readFileSync(file, 'utf8')).items.find((i: { title: string }) => i.title === '现在的（改）').schedule.until).toBe(iso(day(30)))
  })

  it('填得不对说清楚；不能完成还没开始的期', () => {
    const base = { title: '周练', note: '', courseId: null }
    expect(() => createManualAssignment(ctx, { ...base, title: '  ', schedule: { kind: 'once', deadline: iso(day(3)) } })).toThrow('请填写作业名称')
    expect(() => createManualAssignment(ctx, { ...base, title: 'x'.repeat(201), schedule: { kind: 'once', deadline: iso(day(3)) } })).toThrow('最多 200 个字')
    expect(() => createManualAssignment(ctx, { ...base, note: 'x'.repeat(2001), schedule: { kind: 'once', deadline: iso(day(3)) } })).toThrow('最多 2000 个字')
    expect(() => createManualAssignment(ctx, { ...base, schedule: { kind: 'weekly', weekdays: [], time: '21:00' } })).toThrow('请选择每周哪几天截止')
    expect(() => createManualAssignment(ctx, { ...base, schedule: { kind: 'weekly', weekdays: [7], time: '21:00' } })).toThrow('截止时间的格式不对')
    expect(() => createManualAssignment(ctx, { ...base, schedule: { kind: 'weekly', weekdays: [1], time: '25:00' } })).toThrow('截止时间的格式不对')
    expect(() => createManualAssignment(ctx, { ...base, schedule: { kind: 'once', deadline: '明天' } })).toThrow('截止时间的格式不对')
    const m = createManualAssignment(ctx, { ...base, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    expect(() => setManualDone(ctx, m.id, ck(day(3, 21, 0, 1)), true)).toThrow('这一期已经不在了')
    expect(() => setManualDone(ctx, 'm-none', ck(day(3, 21)), true)).toThrow('找不到这个作业')
    expect(ctx.events.filter((e) => e.type === 'manual-assignments-changed')).toHaveLength(1)
  })

  it('文件坏了：另存为 .bak，从空的开始；改坏的那一个不要，其余照常', () => {
    const file = join(ctx.paths.userData, 'manual-assignments.json')
    createManualAssignment(ctx, { title: '好的', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3)) } })
    const good = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...good, items: [...good.items, { id: 'bad', title: 1 }], future: 'keep' }))
    const a = testContext(root, { now: () => now })
    expect(listManualAssignments(a).map((m) => m.title)).toEqual(['好的'])
    createManualAssignment(a, { title: '新的', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(day(3)) } })
    expect(JSON.parse(readFileSync(file, 'utf8')).future).toBe('keep')
    writeFileSync(file, '{not json')
    const b = testContext(root, { now: () => now })
    expect(listManualAssignments(b)).toEqual([])
    expect(existsSync(`${file}.bak`)).toBe(true)
  })
})

describe('截止提醒', () => {
  let root = ''
  afterEach(() => {
    vi.useRealTimers()
    removeDir(root)
  })

  it('每周的：这一期截止后自己醒来排下一期的提醒（中间没有别的事件也一期不漏）', async () => {
    root = makeTempDir('manual-remind-')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: day(0, 9) })
    const ctx = testContext(root)
    createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    const sched = createReminderScheduler(ctx, { list: async () => [] })
    try {
      sched.start()
      sched.onEvent({ type: 'refresh-state', state: { running: false, lastAt: null } })
      await vi.advanceTimersByTimeAsync(21 * 24 * 3600e3)
      // 3 周，每周提前 1 天、2 小时各一条
      expect(ctx.notifications.map((n) => n.title)).toEqual(Array.from({ length: 3 }, () => ['还有 1 天截止：周练', '还有 2 小时截止：周练']).flat())
      expect(ctx.notifications.every((n) => n.openBoard === true)).toBe(true)
    } finally {
      sched.stop()
    }
  })

  it('等作业库的时候点了完成：不再发「还没点完成」的提醒（课程作业的照发）', async () => {
    root = makeTempDir('manual-remind-')
    let now = day(0, 9)
    const ctx = testContext(root, { now: () => now })
    const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    now = day(3, 19, 30)
    const course: AssignmentInfo = {
      key: 'c/a',
      courseId: 'c',
      courseName: '课',
      dir: 'a',
      title: 'A',
      summary: null,
      requirements: [],
      deadline: iso(day(3, 20)),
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
      time: { aiMinutes: null, aiBasis: null, ai: 'skipped', manualMinutes: null, spentMs: 0 }
    }
    let calls = 0
    const sched = createReminderScheduler(ctx, {
      list: async () => {
        // 第二次（看过作业库之后）：这时候点了完成
        if (calls++ === 1) setManualDone(ctx, m.id, ck(day(3, 21)), true)
        return [course]
      }
    })
    try {
      await sched.check()
      expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 30 分钟截止：A'])
    } finally {
      sched.stop()
    }
  })

  it('这一期还没完成的按提前量提醒；完成了不提醒；到了下一期重新提醒', async () => {
    root = makeTempDir('manual-remind-')
    let now = day(0, 9)
    const ctx = testContext(root, { now: () => now })
    const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
    const sched = createReminderScheduler(ctx, { list: async () => [] })
    try {
      // 周四 19:30：还有 1.5 小时（1 天和 2 小时两个提前量都到了，只发一条）
      now = day(3, 19, 30)
      await sched.check()
      expect(ctx.notifications.map((n) => n.title)).toEqual(['还有 1 小时 30 分钟截止：周练'])
      expect(ctx.notifications[0].body).toContain('还没点完成')
      await sched.check()
      expect(ctx.notifications).toHaveLength(1)
      // 下一期：完成了就不提醒
      now = day(3, 19, 30, 1)
      setManualDone(ctx, m.id, ck(day(3, 21, 0, 1)), true)
      await sched.check()
      expect(ctx.notifications).toHaveLength(1)
      // 再下一期：没完成，重新提醒
      now = day(3, 19, 30, 2)
      await sched.check()
      expect(ctx.notifications).toHaveLength(2)
    } finally {
      sched.stop()
    }
  })
})

/** 在这个时区里跑（process.env.TZ，跑完换回来） */
function inZone<T>(tz: string, fn: () => T): T {
  const prev = process.env.TZ
  process.env.TZ = tz
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.TZ
    else process.env.TZ = prev
  }
}

describe('按北京时间算的每周作业（#44：作业广场上的）', () => {
  const BJ_THU: WeeklySchedule = { kind: 'weekly', weekdays: [4], time: '21:00', tz: BEIJING_TZ }
  const utc = (s: string): Date => new Date(`${s}Z`)

  it('在哪个时区都在同一个时刻截止（洛杉矶 2027 年 3 月 14 日开始夏令时也一样）；标识是北京时间的日期时间', () => {
    const want = ['2027-03-04T13:00:00.000Z', '2027-03-11T13:00:00.000Z', '2027-03-18T13:00:00.000Z', '2027-03-25T13:00:00.000Z']
    for (const tz of ['America/Los_Angeles', 'Asia/Shanghai', 'Europe/London', 'Pacific/Auckland'])
      inZone(tz, () => {
        expect(weeklyDeadlines(BJ_THU, utc('2027-03-01T00:00'), utc('2027-03-30T00:00')).map(iso)).toEqual(want)
        expect(cycleKey(BJ_THU, utc('2027-03-18T13:00'))).toBe('2027-03-18T21:00')
        expect(keyTime('2027-03-18T21:00', BEIJING_TZ)).toEqual(utc('2027-03-18T13:00'))
        expect(nextDeadline(BJ_THU, utc('2027-03-04T13:00'))).toEqual(utc('2027-03-11T13:00'))
      })
    // 在洛杉矶：夏令时之前是周四 05:00，之后是周四 06:00（墙上的时间变了，时刻没变）
    inZone('America/Los_Angeles', () => {
      const [a, , c] = weeklyDeadlines(BJ_THU, utc('2027-03-01T00:00'), utc('2027-03-30T00:00'))
      expect([a.getDay(), a.getHours(), c.getDay(), c.getHours()]).toEqual([4, 5, 4, 6])
    })
  })

  it('北京时间的星期几：北京周一 08:00 在洛杉矶是周日；跨了日期的那几期一期不少', () => {
    const mon: WeeklySchedule = { kind: 'weekly', weekdays: [1], time: '08:00', tz: BEIJING_TZ }
    inZone('America/Los_Angeles', () => {
      const list = weeklyDeadlines(mon, utc('2026-11-01T00:00'), utc('2026-11-29T00:00'))
      expect(list.map(iso)).toEqual(['2026-11-02T00:00:00.000Z', '2026-11-09T00:00:00.000Z', '2026-11-16T00:00:00.000Z', '2026-11-23T00:00:00.000Z'])
      expect(list.every((d) => d.getDay() === 0 && d.getHours() === 16)).toBe(true)
    })
  })

  it('看板上的卡片、完成记录：电脑换了时区，北京时间的那一期还是同一期、还算完成', () => {
    const m = weekly({ schedule: BJ_THU, since: '2026-10-19T00:00:00.000Z', done: { '2026-10-22T21:00': '2026-10-22T12:00:00.000Z' } })
    const at = utc('2026-10-23T02:00')
    const cards = (): [string, string][] => manualCards(m, at).map((c) => [c.state, c.deadline])
    const want: [string, string][] = [
      ['current', '2026-10-29T13:00:00.000Z'],
      ['done', '2026-10-22T13:00:00.000Z']
    ]
    expect(inZone('Asia/Shanghai', cards)).toEqual(want)
    expect(inZone('America/Los_Angeles', cards)).toEqual(want)
    // 改规则时留下的那一期（carried）、改规则之前完成的（legacy）也按北京时间读
    const old = weekly({ schedule: BJ_THU, since: '2026-10-23T00:00:00.000Z', carried: '2026-10-22T21:00', done: { '2026-10-15T21:00': '2026-10-15T12:00:00.000Z' } })
    expect(inZone('America/Los_Angeles', () => manualCards(old, at).map((c) => [c.state, c.deadline, c.legacy]))).toEqual([
      ['current', '2026-10-29T13:00:00.000Z', false],
      ['overdue', '2026-10-22T13:00:00.000Z', false],
      ['done', '2026-10-15T13:00:00.000Z', true]
    ])
  })

  it('换成北京时间：洛杉矶冬天的周四 21:00 = 北京周五 13:00，夏天 = 周五 12:00；几天的一起换，跨到下周日也对', () => {
    inZone('America/Los_Angeles', () => {
      const local: WeeklySchedule = { kind: 'weekly', weekdays: [4], time: '21:00' }
      expect(convertWeekly(local, BEIJING_TZ, utc('2026-11-10T00:00'))).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00', tz: BEIJING_TZ })
      expect(convertWeekly(local, BEIJING_TZ, utc('2027-06-10T00:00'))).toEqual({ kind: 'weekly', weekdays: [5], time: '12:00', tz: BEIJING_TZ })
      // 周二、周六 23:30 → 北京周三、周日 15:30（周六往后跨到周日 = 0）
      expect(convertWeekly({ kind: 'weekly', weekdays: [2, 6], time: '23:30' }, BEIJING_TZ, utc('2026-11-10T00:00'))).toMatchObject({ weekdays: [0, 3], time: '15:30' })
      // 换回本机时间：北京周一 08:00 = 洛杉矶周日 16:00；同一个时刻截止
      const bjMon: WeeklySchedule = { kind: 'weekly', weekdays: [1], time: '08:00', tz: BEIJING_TZ }
      const back = convertWeekly(bjMon, null, utc('2026-11-10T00:00'))
      expect(back).toEqual({ kind: 'weekly', weekdays: [0], time: '16:00' })
      expect(nextDeadline(back, utc('2026-11-10T00:00'))).toEqual(nextDeadline(bjMon, utc('2026-11-10T00:00')))
      // 换出来的下一期和原来是同一个时刻
      const bj = convertWeekly(local, BEIJING_TZ, utc('2026-11-10T00:00'))
      expect(nextDeadline(bj, utc('2026-11-10T00:00'))).toEqual(nextDeadline(local, utc('2026-11-10T00:00')))
      // 以前的一期对应换出来的哪一期：冬天的是同一个时刻；夏天的（周四 21:00 PDT = 北京周五 12:00）是北京周五 13:00 那一期
      expect(convertedTime(utc('2026-11-06T05:00'), local, BEIJING_TZ, utc('2026-11-10T00:00'))).toEqual(utc('2026-11-06T05:00'))
      expect(convertedTime(utc('2026-10-30T04:00'), local, BEIJING_TZ, utc('2026-11-10T00:00'))).toEqual(utc('2026-10-30T05:00'))
      // 夏天换（夏天的时差）：冬天的那几期早一小时
      expect(convertedTime(utc('2026-11-06T05:00'), local, BEIJING_TZ, utc('2026-10-20T00:00'))).toEqual(utc('2026-11-06T04:00'))
    })
    // 在北京：星期几和时间不变，只是写上按北京时间
    inZone('Asia/Shanghai', () => {
      expect(convertWeekly({ kind: 'weekly', weekdays: [4], time: '21:00' }, BEIJING_TZ, utc('2026-11-10T00:00'))).toEqual(BJ_THU)
    })
  })

  it('标签：本机不在北京时间时写「（北京）」，悬停说这台电脑上是几点；在北京时和以前一样', () => {
    const at = utc('2026-11-10T00:00')
    inZone('America/Los_Angeles', () => {
      expect(scheduleLabel(BJ_THU, at)).toBe('每周四 21:00（北京）')
      expect(scheduleLabel(BJ_THU)).toBe('每周四 21:00')
      expect(localScheduleLabel(BJ_THU, at)).toBe('每周四 05:00')
      expect(localScheduleLabel(BJ_THU, utc('2027-06-01T00:00'))).toBe('每周四 06:00')
      expect(zoneShift(BJ_THU, at)).toBe(-960)
      expect(localScheduleLabel({ kind: 'weekly', weekdays: [4], time: '21:00' }, at)).toBeNull()
    })
    inZone('Asia/Shanghai', () => {
      expect(scheduleLabel(BJ_THU, at)).toBe('每周四 21:00')
      expect(localScheduleLabel(BJ_THU, at)).toBeNull()
    })
  })

  it('夏令时跳过、重复的那段：和本机的 new Date(…) 一样（跳过的往后挪，重复的取前一个）', () => {
    inZone('America/New_York', () => {
      expect(zonedTime(2027, 2, 14, 2, 30, 'America/New_York')).toEqual(new Date(2027, 2, 14, 2, 30))
      expect(zonedTime(2027, 10, 7, 1, 30, 'America/New_York')).toEqual(new Date(2027, 10, 7, 1, 30))
      expect(zonedTime(2027, 5, 1, 12, 0, 'America/New_York')).toEqual(new Date(2027, 5, 1, 12, 0))
    })
  })

  it('本机时间的周四 21:00 和北京时间的不是同一个规则', () => {
    expect(sameSchedule(BJ_THU, { kind: 'weekly', weekdays: [4], time: '21:00' })).toBe(false)
    expect(sameSchedule(BJ_THU, { ...BJ_THU })).toBe(true)
    // 认不得的时区当本机时间
    expect(sameSchedule({ kind: 'weekly', weekdays: [4], time: '21:00', tz: 'Mars/Base' }, { kind: 'weekly', weekdays: [4], time: '21:00' })).toBe(true)
  })

  describe('保存', () => {
    let root = ''
    afterEach(() => removeDir(root))

    it('存着时区；认不得的不要（按本机时间，和旧版本一样）；编辑时不改规则照样按北京时间', () => {
      root = makeTempDir('manual-tz-')
      const ctx = testContext(root, { now: () => utc('2026-11-10T00:00') })
      const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: BJ_THU })
      expect(m.schedule).toEqual(BJ_THU)
      const bad = createManualAssignment(ctx, { title: '坏的', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00', tz: 'Mars/Base' } })
      expect(bad.schedule).toEqual({ kind: 'weekly', weekdays: [4], time: '21:00' })
      const edited = updateManualAssignment(ctx, m.id, { title: '周练（改）', note: '', courseId: null, schedule: BJ_THU })
      expect(edited).toMatchObject({ schedule: BJ_THU, since: m.since })
      const saved = JSON.parse(readFileSync(join(ctx.paths.userData, 'manual-assignments.json'), 'utf8')) as { items: { id: string; schedule: { tz?: string } }[] }
      expect(saved.items.find((i) => i.id === m.id)?.schedule.tz).toBe(BEIJING_TZ)
      expect(listManualAssignments(testContext(root)).find((x) => x.id === m.id)?.schedule).toEqual(BJ_THU)
    })

    it('发布后换成按北京时间算（洛杉矶）：同一个时刻截止，since 不变，完成过的那几期还算完成', () => {
      root = makeTempDir('manual-tz-')
      inZone('America/Los_Angeles', () => {
        let now = utc('2026-11-02T18:00')
        const ctx = testContext(root, { now: () => now })
        // 洛杉矶周四 21:00（= 北京周五 13:00）；第一期（11 月 5 日）完成了
        const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
        now = utc('2026-11-06T02:00')
        const first = manualCards(m, now)[0]
        expect(first).toMatchObject({ state: 'current', deadline: '2026-11-06T05:00:00.000Z' })
        setManualDone(ctx, m.id, first.cycle, true)
        now = utc('2026-11-07T00:00')
        const before = manualCards(listManualAssignments(ctx)[0], now).map((c) => [c.state, c.deadline])
        const bj = convertWeekly(m.schedule as WeeklySchedule, BEIJING_TZ, now)
        const linked = linkManualToPlaza(ctx, m.id, { repo: 'a/b', number: 1, updatedAt: now.toISOString() }, bj)
        expect(linked.schedule).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00', tz: BEIJING_TZ })
        expect(linked.since).toBe(m.since)
        expect(Object.keys(linked.done)).toEqual(['2026-11-06T13:00'])
        expect(manualCards(linked, now).map((c) => [c.state, c.deadline])).toEqual(before)
      })
    })

    it('在洛杉矶夏天新建、冬天发布：夏令时那几期完成过的还算完成（不会又出现在进行中）；since 跟着挪，不多出一期', () => {
      root = makeTempDir('manual-tz-')
      inZone('America/Los_Angeles', () => {
        // 10 月 1 日（周四，夏令时）21:30 新建「周四 21:00」：第一期是 10 月 8 日
        let now = utc('2026-10-02T04:30')
        const ctx = testContext(root, { now: () => now })
        const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
        // 11 月 3 日（11 月 1 日起冬令时）：10 月的四期都完成了
        now = utc('2026-11-03T20:00')
        for (const c of manualCards(m, now).filter((x) => x.state !== 'current')) setManualDone(ctx, m.id, c.cycle, true)
        const before = manualCards(listManualAssignments(ctx)[0], now)
        expect(before.map((c) => c.state)).toEqual(['current', 'done', 'done', 'done', 'done'])
        // 按冬天的时差换：北京周五 13:00（夏天那几期是北京周五 12:00 截止的）
        const bj = convertWeekly(m.schedule as WeeklySchedule, BEIJING_TZ, now)
        expect(bj).toEqual({ kind: 'weekly', weekdays: [5], time: '13:00', tz: BEIJING_TZ })
        const linked = linkManualToPlaza(ctx, m.id, { repo: 'a/b', number: 1, updatedAt: now.toISOString() }, bj)
        // 还是这几期、都还算完成（上一期不会变成「已截止」，也没有对不上的旧完成记录）；这一期在同一个时刻截止
        const after = manualCards(linked, now)
        expect(after.map((c) => [c.state, c.legacy])).toEqual(before.map((c) => [c.state, false]))
        expect(after[0].deadline).toBe(before[0].deadline)
        expect(Object.keys(linked.done).sort()).toEqual(['2026-10-09T13:00', '2026-10-16T13:00', '2026-10-23T13:00', '2026-10-30T13:00'])
        // since 也按同样的时差挪（晚一小时）：10 月 1 日那一期（换出来是 22:00 截止）不算，不多出一期
        expect(linked.since).toBe('2026-10-02T05:30:00.000Z')
      })
    })

    it('以前的副本改成按北京时间算：星期几和时间、完成记录照旧（在北京的电脑上截止的时刻不变）', () => {
      root = makeTempDir('manual-tz-')
      inZone('Asia/Shanghai', () => {
        const now = utc('2026-11-06T00:00')
        const ctx = testContext(root, { now: () => now })
        const m = createManualAssignment(ctx, { title: '周练', note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [4], time: '21:00' } })
        const other = createManualAssignment(ctx, { title: '一次性', note: '', courseId: null, schedule: { kind: 'once', deadline: '2026-11-20T13:00:00.000Z' } })
        const before = manualCards(m, now)
        expect(zoneManualCopies(ctx, [m.id, other.id], BEIJING_TZ)).toBe(1)
        expect(zoneManualCopies(ctx, [m.id], BEIJING_TZ)).toBe(0)
        const after = listManualAssignments(ctx).find((x) => x.id === m.id)!
        expect(after.schedule).toEqual(BJ_THU)
        expect(manualCards(after, now).map((c) => [c.cycle, c.deadline])).toEqual(before.map((c) => [c.cycle, c.deadline]))
      })
    })
  })
})

