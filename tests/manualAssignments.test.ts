// 手动添加的作业：每一期的截止时间、看板上的卡片（这一期 / 上一期没完成 / 历史）、保存和校验、截止提醒
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import { cycleKey, manualCards, nextDeadline, scheduleLabel, weeklyDeadlines, type ManualAssignment } from '@shared/manualAssignments'
import { createManualAssignment, deleteManualAssignment, listManualAssignments, setManualDone, updateManualAssignment } from '../src/main/core/manualAssignments'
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

