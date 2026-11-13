// 课程的默认截止时间（#48）：规则怎么算（北京时间，电脑在洛杉矶也一样）、谁优先（手动 > README 里的 > 课程默认）、
// 存在配置里（旧版本原样留着、读回来一样）、移除课程时删掉、提醒（以前的作业突然有了已经过了的截止时间不会一下子发一堆通知）
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanRule, deriveRule, onBeijingTime, ruleDeadline, ruleLabel, sameRule } from '@shared/courseDeadline'
import type { AssignmentInfo, CourseDeadlineRule } from '@shared/types'
import { createCoursesApi } from '../src/main/api/courses'
import { getAssignment, listAssignments, scanCourseAssignments, scheduleExtraction, setAssignmentOverride } from '../src/main/core/assignments'
import { ConfigStore } from '../src/main/core/config'
import { courseDeadlineRule, setCourseDeadlineRule } from '../src/main/core/courseDeadlines'
import { getCourseStatus, removeCourse } from '../src/main/core/courses'
import { UserError } from '../src/main/core/errors'
import { createManualAssignment, openManualFolder } from '../src/main/core/manualAssignments'
import { createReminderScheduler, needsReminder } from '../src/main/core/reminders'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const ID = 'student__2026-TEST'
const DAYS7: CourseDeadlineRule = { kind: 'days', days: 7, time: '08:00' }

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

describe('规则怎么算（北京时间）', () => {
  it('发布后 N 天 HH:MM：发布那天在北京是哪天，往后 N 天（2026-CSF 的 A2、A4）', () => {
    expect(ruleDeadline({ kind: 'days', days: 7, time: '08:20' }, '2026-10-15T13:34:00+08:00')).toBe('2026-10-22T08:20:00+08:00')
    expect(ruleDeadline(DAYS7, '2026-10-28T09:51:00+08:00')).toBe('2026-11-04T08:00:00+08:00')
    // 发布时间用别的时区写（git 记的是提交者那边的时差）：照样按北京的日期算
    expect(ruleDeadline(DAYS7, '2026-10-14T21:00:00-07:00')).toBe('2026-10-22T08:00:00+08:00')
    // UTC 的 10 月 14 日 20:00 = 北京 10 月 15 日 04:00
    expect(ruleDeadline(DAYS7, '2026-10-14T20:00:00Z')).toBe('2026-10-22T08:00:00+08:00')
    // 北京时间 23:59 发布的还是那一天
    expect(ruleDeadline({ kind: 'days', days: 1, time: '00:30' }, '2026-10-15T23:59:00+08:00')).toBe('2026-10-16T00:30:00+08:00')
  })

  it('跨月、跨年、2 月（闰年 / 平年）都进位', () => {
    expect(ruleDeadline(DAYS7, '2026-10-28T10:00:00+08:00')).toBe('2026-11-04T08:00:00+08:00')
    expect(ruleDeadline(DAYS7, '2026-12-28T10:00:00+08:00')).toBe('2027-01-04T08:00:00+08:00')
    expect(ruleDeadline({ kind: 'days', days: 1, time: '21:00' }, '2027-02-28T10:00:00+08:00')).toBe('2027-03-01T21:00:00+08:00')
    expect(ruleDeadline({ kind: 'days', days: 1, time: '21:00' }, '2028-02-28T10:00:00+08:00')).toBe('2028-02-29T21:00:00+08:00')
    expect(ruleDeadline({ kind: 'days', days: 60, time: '23:59' }, '2026-12-01T10:00:00+08:00')).toBe('2027-01-30T23:59:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 1, time: '08:00' }, '2026-12-31T10:00:00+08:00')).toBe('2027-01-04T08:00:00+08:00')
  })

  it('发布后的下周X HH:MM：发布那一周（周一到周日）的下一周里的周X，不是发布后的下一个周X', () => {
    const thu = '2026-10-15T13:34:00+08:00' // 周四；这一周是 10 月 12 日（周一）到 18 日（周日），下一周是 19 日到 25 日
    expect(ruleDeadline({ kind: 'weekday', weekday: 4, time: '08:20' }, thu)).toBe('2026-10-22T08:20:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 4, time: '14:00' }, thu)).toBe('2026-10-22T14:00:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 1, time: '08:00' }, thu)).toBe('2026-10-19T08:00:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 0, time: '21:00' }, thu)).toBe('2026-10-25T21:00:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 3, time: '08:00' }, thu)).toBe('2026-10-21T08:00:00+08:00')
    // issue #48 的反馈：周二 17:46 发布、规则下周三 08:00 → 下一周的周三（11 月 18 日），不是第二天
    expect(ruleDeadline({ kind: 'weekday', weekday: 3, time: '08:00' }, '2026-11-10T17:46:00+08:00')).toBe('2026-11-18T08:00:00+08:00')
    // 周一发布也是下一周；周日发布（这一周的最后一天）：下一周的周三就在三天后
    expect(ruleDeadline({ kind: 'weekday', weekday: 3, time: '08:00' }, '2026-11-09T09:00:00+08:00')).toBe('2026-11-18T08:00:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 3, time: '08:00' }, '2026-11-15T22:00:00+08:00')).toBe('2026-11-18T08:00:00+08:00')
    // 发布的钟点在规则之前、之后都一样
    expect(ruleDeadline({ kind: 'weekday', weekday: 4, time: '08:00' }, '2026-10-15T07:59:59+08:00')).toBe('2026-10-22T08:00:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 4, time: '08:00' }, '2026-10-15T08:00:01+08:00')).toBe('2026-10-22T08:00:00+08:00')
    // 跨年：2026 年 12 月 30 日（周三）发布 → 下一周从 2027 年 1 月 4 日（周一）起
    expect(ruleDeadline({ kind: 'weekday', weekday: 3, time: '21:00' }, '2026-12-30T10:00:00+08:00')).toBe('2027-01-06T21:00:00+08:00')
    // 「发布后 N 天」正好在那个钟点发布也照样是 N 天后
    expect(ruleDeadline(DAYS7, '2026-10-15T08:00:00+08:00')).toBe('2026-10-22T08:00:00+08:00')
    // 哪一周按北京：洛杉矶的周日晚上 = 北京的周一（已经是新的一周）→ 再下一周的周一
    expect(ruleDeadline({ kind: 'weekday', weekday: 1, time: '08:00' }, '2026-10-18T22:00:00-07:00')).toBe('2026-10-26T08:00:00+08:00')
    expect(ruleDeadline({ kind: 'weekday', weekday: 4, time: '20:00' }, '2026-10-14T22:00:00-07:00')).toBe('2026-10-22T20:00:00+08:00')
  })

  it('这台电脑在洛杉矶（有夏令时）还是在北京，算出来的一样；跨过美国夏令时结束那天也一样', () => {
    const cases: [CourseDeadlineRule, string][] = [
      [DAYS7, '2026-10-29T10:00:00+08:00'], // 7 天后是 11 月 5 日，中间 11 月 1 日洛杉矶夏令时结束
      [{ kind: 'weekday', weekday: 2, time: '01:30' }, '2026-10-29T10:00:00+08:00'],
      [{ kind: 'days', days: 3, time: '23:30' }, '2026-03-06T22:00:00+08:00'], // 3 月 8 日洛杉矶开始夏令时
      [{ kind: 'weekday', weekday: 0, time: '02:30' }, '2026-03-06T22:00:00+08:00']
    ]
    const run = (): (string | null)[] => cases.map(([r, p]) => ruleDeadline(r, p))
    const shanghai = inZone('Asia/Shanghai', run)
    const la = inZone('America/Los_Angeles', run)
    expect(la).toEqual(shanghai)
    expect(shanghai).toEqual(['2026-11-05T08:00:00+08:00', '2026-11-03T01:30:00+08:00', '2026-03-09T23:30:00+08:00', '2026-03-15T02:30:00+08:00'])
  })

  it('发布时间不对返回 null', () => {
    expect(ruleDeadline(DAYS7, 'not a date')).toBeNull()
  })
})

describe('规则的写法、校验、推出规则', () => {
  it('写法：发布后 7 天 08:00 / 发布后的下周四 08:20；电脑不在北京时间时加「（北京时间）」', () => {
    expect(ruleLabel(DAYS7)).toBe('发布后 7 天 08:00')
    expect(ruleLabel({ kind: 'weekday', weekday: 4, time: '08:20' })).toBe('发布后的下周四 08:20')
    const now = new Date('2026-11-12T12:00:00+08:00')
    expect(inZone('Asia/Shanghai', () => [onBeijingTime(now), ruleLabel(DAYS7, now)])).toEqual([true, '发布后 7 天 08:00'])
    expect(inZone('America/Los_Angeles', () => [onBeijingTime(now), ruleLabel(DAYS7, now)])).toEqual([false, '发布后 7 天 08:00（北京时间）'])
  })

  it('校验：N 是 1–60 的整数、HH:MM、星期 0–6；多的字段去掉，认不出的为 null', () => {
    expect(cleanRule({ kind: 'days', days: 7, time: '08:00', extra: 1 })).toEqual(DAYS7)
    expect(cleanRule({ kind: 'days', days: 1, time: '00:00' })).toEqual({ kind: 'days', days: 1, time: '00:00' })
    expect(cleanRule({ kind: 'days', days: 60, time: '23:59' })).toEqual({ kind: 'days', days: 60, time: '23:59' })
    expect(cleanRule({ kind: 'weekday', weekday: 0, time: '21:00' })).toEqual({ kind: 'weekday', weekday: 0, time: '21:00' })
    expect(cleanRule({ kind: 'weekday', weekday: 6, time: '21:00', days: 3 })).toEqual({ kind: 'weekday', weekday: 6, time: '21:00' })
    const bad: unknown[] = [
      null,
      undefined,
      'days',
      7,
      {},
      { kind: 'days', days: 0, time: '08:00' },
      { kind: 'days', days: 61, time: '08:00' },
      { kind: 'days', days: 7.5, time: '08:00' },
      { kind: 'days', days: '7', time: '08:00' },
      { kind: 'days', days: Number.NaN, time: '08:00' },
      { kind: 'days', days: 7, time: '8:00' },
      { kind: 'days', days: 7, time: '24:00' },
      { kind: 'days', days: 7, time: '08:60' },
      { kind: 'days', days: 7 },
      { kind: 'weekday', weekday: 7, time: '08:00' },
      { kind: 'weekday', weekday: -1, time: '08:00' },
      { kind: 'weekday', weekday: 1.5, time: '08:00' },
      { kind: 'weekday', days: 7, time: '08:00' },
      { kind: 'monthly', day: 1, time: '08:00' }
    ]
    for (const b of bad) expect(cleanRule(b), JSON.stringify(b)).toBeNull()
  })

  it('一样不一样', () => {
    expect(sameRule(DAYS7, { kind: 'days', days: 7, time: '08:00' })).toBe(true)
    expect(sameRule(DAYS7, { kind: 'days', days: 7, time: '08:01' })).toBe(false)
    expect(sameRule(DAYS7, { kind: 'weekday', weekday: 0, time: '08:00' })).toBe(false)
    expect(sameRule(null, undefined)).toBe(true)
    expect(sameRule(DAYS7, null)).toBe(false)
  })

  it('从发布时间和选的截止时间推出规则：几天（北京的日期差）、星期几、钟点；不在 1–60 天说原因', () => {
    const pub = '2026-10-15T13:34:00+08:00'
    expect(deriveRule('days', pub, '2026-10-22T08:20:00+08:00')).toEqual({ rule: { kind: 'days', days: 7, time: '08:20' } })
    expect(deriveRule('weekday', pub, '2026-10-22T08:20:00+08:00')).toEqual({ rule: { kind: 'weekday', weekday: 4, time: '08:20' } })
    // 在洛杉矶的电脑上选的（本地 10 月 21 日 17:20 = 北京 10 月 22 日 08:20）
    expect(deriveRule('days', pub, '2026-10-21T17:20:00-07:00')).toEqual({ rule: { kind: 'days', days: 7, time: '08:20' } })
    expect(deriveRule('days', pub, '2026-10-16T00:00:00+08:00')).toEqual({ rule: { kind: 'days', days: 1, time: '00:00' } })
    expect(deriveRule('days', pub, '2026-12-14T21:00:00+08:00')).toEqual({ rule: { kind: 'days', days: 60, time: '21:00' } })
    const sameDay = deriveRule('days', pub, '2026-10-15T21:00:00+08:00')
    expect(sameDay).toEqual({ error: expect.stringContaining('北京时间 10月15日') })
    expect(deriveRule('days', pub, '2026-10-01T21:00:00+08:00')).toHaveProperty('error')
    expect(deriveRule('days', pub, '2026-12-15T21:00:00+08:00')).toEqual({ error: expect.stringContaining('60 天') })
    // 星期几的规则总推得出来（按它算这个作业不一定是选的那天，弹窗里会说）
    expect(deriveRule('weekday', pub, '2026-10-15T21:00:00+08:00')).toEqual({ rule: { kind: 'weekday', weekday: 4, time: '21:00' } })
    expect(deriveRule('days', 'x', '2026-10-15T21:00:00+08:00')).toHaveProperty('error')
  })
})

describe('配置：存、读、校验、移除课程', () => {
  let root = ''
  afterEach(() => removeDir(root))

  async function setup(): Promise<TestContext> {
    root = makeTempDir('course-deadline-')
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    await cloneFixtureCourse(ctx, fx, ID)
    return ctx
  }
  const configFile = (): string => join(root, 'userData', 'config.json')
  const onDisk = (): Record<string, unknown> => JSON.parse(readFileSync(configFile(), 'utf8'))

  it('设了写进 config.json 的 courseDeadlines（按课程 id），重新读配置还在；只在改了时通知作业有变化；null 删掉', async () => {
    const ctx = await setup()
    expect(courseDeadlineRule(ctx, ID)).toBeNull()
    ctx.events.length = 0
    expect(setCourseDeadlineRule(ctx, ID, { ...DAYS7, extra: 'x' })).toEqual(DAYS7)
    expect(onDisk().courseDeadlines).toEqual({ [ID]: DAYS7 })
    expect(ctx.events.filter((e) => e.type === 'assignments-changed')).toHaveLength(1)
    expect(courseDeadlineRule(testContext(root), ID)).toEqual(DAYS7)
    expect(new ConfigStore(configFile()).get().courseDeadlines).toEqual({ [ID]: DAYS7 })
    // 一样的：不重写、不通知
    setCourseDeadlineRule(ctx, ID, { ...DAYS7 })
    expect(ctx.events.filter((e) => e.type === 'assignments-changed')).toHaveLength(1)
    // 换成星期几的
    const thu = { kind: 'weekday', weekday: 4, time: '08:20' } as const
    setCourseDeadlineRule(ctx, ID, thu)
    expect(courseDeadlineRule(ctx, ID)).toEqual(thu)
    expect(ctx.events.filter((e) => e.type === 'assignments-changed')).toHaveLength(2)
    // 不要了：字段整个去掉
    expect(setCourseDeadlineRule(ctx, ID, null)).toBeNull()
    expect(onDisk()).not.toHaveProperty('courseDeadlines')
    expect(ctx.events.filter((e) => e.type === 'assignments-changed')).toHaveLength(3)
  })

  it('主进程严格校验：不对的规则、不存在的课程报错，什么都不改', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    for (const bad of [{ kind: 'days', days: 0, time: '08:00' }, { kind: 'days', days: 61, time: '08:00' }, { kind: 'weekday', weekday: 7, time: '08:00' }, { kind: 'days', days: 7, time: '25:00' }, 'x', undefined])
      expect(() => setCourseDeadlineRule(ctx, ID, bad), JSON.stringify(bad)).toThrow(UserError)
    expect(() => setCourseDeadlineRule(ctx, 'nobody__nothing', DAYS7)).toThrow('找不到该课程')
    expect(courseDeadlineRule(ctx, ID)).toEqual(DAYS7)
    // 接口：返回课程状态，带着现在的默认截止时间
    const api = createCoursesApi(ctx)
    const st = await api.setDefaultDeadline(ID, { kind: 'weekday', weekday: 1, time: '21:00' })
    expect(st.defaultDeadline).toEqual({ kind: 'weekday', weekday: 1, time: '21:00' })
    expect((await api.setDefaultDeadline(ID, null)).defaultDeadline).toBeUndefined()
    await expect(api.setDefaultDeadline(ID, { kind: 'days', days: 100, time: '08:00' } as CourseDeadlineRule)).rejects.toThrow('默认截止时间不对')
  })

  it('算课程状态的时候改了默认截止时间：算完返回的是改过的（不会盖掉 setDefaultDeadline 返回的新状态）', async () => {
    const ctx = await setup()
    // 第二门课没下载（状态马上算完，git 那门还在算）
    const fx = await createCourseFixture(join(root, 'second'))
    const second = await cloneFixtureCourse(ctx, fx, 'student__second')
    removeDir(second.localPath)
    const api = createCoursesApi(ctx)
    // 编辑课程里同时改名和默认截止时间：改名发 courses-changed，界面重新读课程列表（先发出去），然后才设规则
    const listing = api.list()
    const single = getCourseStatus(ctx, ID)
    const setting = api.setDefaultDeadline(ID, DAYS7)
    const rule2 = { kind: 'weekday', weekday: 2, time: '21:00' } as const
    setCourseDeadlineRule(ctx, 'student__second', rule2)
    expect((await setting).defaultDeadline).toEqual(DAYS7)
    expect((await single).defaultDeadline).toEqual(DAYS7)
    const list = await listing
    expect(list.find((s) => s.course.id === ID)?.defaultDeadline).toEqual(DAYS7)
    expect(list.find((s) => s.course.id === 'student__second')).toMatchObject({ state: { kind: 'not_cloned' }, defaultDeadline: rule2 })
    // 不设了：同样
    const again = api.list()
    setCourseDeadlineRule(ctx, ID, null)
    expect((await again).find((s) => s.course.id === ID)).not.toHaveProperty('defaultDeadline')
  })

  it('旧版本（热更新退回）读写配置时原样留着这个字段；以后的版本写的认不出的规则当没设，也不删', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    // 旧版本：不认识 courseDeadlines，改别的设置时整个配置原样写回
    const raw = onDisk()
    writeFileSync(configFile(), JSON.stringify({ ...raw, autoRefreshMinutes: 60 }, null, 2))
    const old = new ConfigStore(configFile())
    old.update((c) => {
      c.lastRefreshAt = '2026-11-12T00:00:00.000Z'
    })
    expect(onDisk().courseDeadlines).toEqual({ [ID]: DAYS7 })
    // 以后的版本写了这一版认不出的规则
    writeFileSync(configFile(), JSON.stringify({ ...onDisk(), courseDeadlines: { [ID]: { kind: 'monthly', day: 1, time: '08:00' }, other__course: DAYS7 } }, null, 2))
    const later = testContext(root)
    expect(courseDeadlineRule(later, ID)).toBeNull()
    expect((await getCourseStatus(later, ID)).defaultDeadline).toBeUndefined()
    setCourseDeadlineRule(later, ID, null)
    expect(onDisk().courseDeadlines).toEqual({ [ID]: { kind: 'monthly', day: 1, time: '08:00' }, other__course: DAYS7 })
  })

  it('移除课程时删掉这门课的默认截止时间，别的课的留着', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    ctx.config.update((c) => {
      c.courseDeadlines = { ...c.courseDeadlines, other__course: { kind: 'weekday', weekday: 2, time: '21:00' } }
    })
    await removeCourse(ctx, ID, { deleteLocal: false })
    expect(onDisk().courseDeadlines).toEqual({ other__course: { kind: 'weekday', weekday: 2, time: '21:00' } })
    expect(courseDeadlineRule(ctx, ID)).toBeNull()
  })

  it('移除最后一门有默认截止时间的课：整个字段去掉', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    await removeCourse(ctx, ID, { deleteLocal: true })
    expect(onDisk()).not.toHaveProperty('courseDeadlines')
  })
})

describe('谁优先：手动 > README 里的（AI / 规则）> 课程默认', () => {
  let root = ''
  afterEach(() => removeDir(root))

  const byDir = (list: AssignmentInfo[]): Record<string, AssignmentInfo> => Object.fromEntries(list.map((a) => [a.dir, a]))

  /** 课程库：01 的 README 写了截止时间；02 的 README 没写；03 没有 README；CODE 不是作业（隐藏）。都在 9 月 20 日（周日）10:00 发布；05 在 10 月 15 日（周四）13:34 发布 */
  async function setup(opts: { fetch?: typeof fetch; now?: string } = {}): Promise<TestContext> {
    root = makeTempDir('course-deadline-scan-')
    const fx = await createCourseFixture(root, {
      'README.md': '# 2026-TEST\n',
      'assignment-01/README.md': '# 作业 1\n\n截止时间：2026 年 9 月 29 日 21:00\n',
      'assignment-02/README.md': '# 作业 2\n\n做第 3 章习题\n',
      'assignment-03/task.py': 'print(1)\n',
      'CODE/readme.md': '代码统一放在这里\n'
    })
    await fx.teacherCommit({ 'assignment-05/README.md': '# 作业 5\n' }, 'Publish 05', '2026-10-15T13:34:00+08:00')
    const ctx = testContext(root, { fetch: opts.fetch, now: () => new Date(opts.now ?? '2026-10-16T12:00:00+08:00') })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    await git(course.localPath, ['fetch', 'upstream'])
    return ctx
  }

  it('没设规则时没写的照旧「未注明」；设了以后没写的（包括以前的）按规则，写了的、隐藏的不变', async () => {
    const ctx = await setup()
    let a = byDir(await listAssignments(ctx))
    expect(a['assignment-02']).toMatchObject({ deadline: null, deadlineSource: null })
    expect(a['assignment-02'].defaultRule).toBeUndefined()

    setCourseDeadlineRule(ctx, ID, DAYS7)
    a = byDir(await listAssignments(ctx))
    expect(a['assignment-01']).toMatchObject({ deadline: '2026-09-29T21:00:00+08:00', deadlineSource: 'regex' })
    expect(a['assignment-01'].defaultRule).toBeUndefined()
    expect(a['assignment-02']).toMatchObject({ deadline: '2026-09-27T08:00:00+08:00', deadlineSource: 'course', defaultRule: DAYS7, publishedAt: '2026-09-20T10:00:00+08:00' })
    expect(a['assignment-03']).toMatchObject({ deadline: '2026-09-27T08:00:00+08:00', deadlineSource: 'course' })
    expect(a['assignment-05']).toMatchObject({ deadline: '2026-10-22T08:00:00+08:00', deadlineSource: 'course' })
    expect(a.CODE).toMatchObject({ hidden: true, deadline: null, deadlineSource: null })
    // 按截止时间排：默认算出来的也参与排序（没截止时间的在最后）
    const list = await listAssignments(ctx)
    expect(list.map((x) => x.dir)).toEqual(['assignment-02', 'assignment-03', 'assignment-01', 'assignment-05', 'CODE'])

    // 下周四 08:20：9 月 20 日（周日，那一周的最后一天）发布的 → 9 月 24 日；10 月 15 日（周四）13:34 发布的 → 10 月 22 日
    setCourseDeadlineRule(ctx, ID, { kind: 'weekday', weekday: 4, time: '08:20' })
    a = byDir(await scanCourseAssignments(ctx, ctx.config.course(ID)!))
    expect(a['assignment-02'].deadline).toBe('2026-09-24T08:20:00+08:00')
    expect(a['assignment-05'].deadline).toBe('2026-10-22T08:20:00+08:00')

    // 不是作业的取消隐藏了：也按默认；隐藏了的作业不按
    await setAssignmentOverride(ctx, `${ID}/CODE`, { hidden: false })
    await setAssignmentOverride(ctx, `${ID}/assignment-03`, { hidden: true })
    a = byDir(await listAssignments(ctx))
    expect(a.CODE).toMatchObject({ hidden: false, deadlineSource: 'course' })
    expect(a['assignment-03']).toMatchObject({ hidden: true, deadline: null, deadlineSource: null })
  })

  it('手动设置的（包括「没有截止时间」）优先；清除手动设置后回到 README 的 / 课程默认', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    const key = `${ID}/assignment-02`
    expect(await setAssignmentOverride(ctx, key, { deadline: '2026-10-30T21:00:00+08:00' })).toMatchObject({ deadline: '2026-10-30T21:00:00+08:00', deadlineSource: 'manual' })
    // 只给这一个作业不要截止时间
    const none = await setAssignmentOverride(ctx, key, { deadline: null })
    expect(none).toMatchObject({ deadline: null, deadlineSource: 'manual' })
    expect(none.defaultRule).toBeUndefined()
    expect(byDir(await listAssignments(ctx))['assignment-03']).toMatchObject({ deadlineSource: 'course' })
    // 清除手动设置：回到课程默认
    expect(await setAssignmentOverride(ctx, key, {})).toMatchObject({ deadline: '2026-09-27T08:00:00+08:00', deadlineSource: 'course' })
    // README 里写了的：手动「没有截止时间」也优先，清除后回到 README 的
    const k1 = `${ID}/assignment-01`
    expect(await setAssignmentOverride(ctx, k1, { deadline: null })).toMatchObject({ deadline: null, deadlineSource: 'manual' })
    expect(await setAssignmentOverride(ctx, k1, {})).toMatchObject({ deadline: '2026-09-29T21:00:00+08:00', deadlineSource: 'regex' })
  })

  it('AI 提取的：找到了按 AI 的；AI 说没写（null）就按课程默认，不再退回规则；还在提取时先显示默认的（不提醒）', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const answers: Record<string, unknown> = {
      'assignment-01': { is_assignment: true, title: 'AI 1', summary: null, requirements: [], deadline: '2026-10-01T21:00:00+08:00', deadline_text: '原文' },
      'assignment-02': { is_assignment: true, title: 'AI 2', summary: null, requirements: [], deadline: null, deadline_text: null },
      'assignment-03': { is_assignment: true, title: 'AI 3', summary: null, requirements: [], deadline: null, deadline_text: null },
      'assignment-05': { is_assignment: true, title: 'AI 5', summary: null, requirements: [], deadline: null, deadline_text: null },
      CODE: { is_assignment: false, title: 'CODE', summary: null, requirements: [], deadline: null, deadline_text: null }
    }
    const fetchImpl = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      const dir = /文件夹：(.+)/.exec(body.messages[1].content)?.[1] ?? ''
      if (body.messages[0].content.includes('用时估计')) return new Response(JSON.stringify({ choices: [{ message: { content: '{"minutes":60,"basis":"x"}' } }] }))
      await gate
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answers[dir]) } }] }), { status: 200 })
    }
    const ctx = await setup({ fetch: fetchImpl as typeof fetch })
    ctx.config.update((c) => {
      c.deepseek.apiKeyEnc = ctx.secrets.encrypt('sk-test')
    })
    setCourseDeadlineRule(ctx, ID, DAYS7)
    // 提取中：规则找到的照旧，没找到的先按默认显示；提取中的不提醒
    const pending = byDir(await scanCourseAssignments(ctx, ctx.config.course(ID)!))
    expect(pending['assignment-01']).toMatchObject({ extraction: 'pending', deadlineSource: 'regex' })
    expect(pending['assignment-05']).toMatchObject({ extraction: 'pending', deadline: '2026-10-22T08:00:00+08:00', deadlineSource: 'course' })
    expect(needsReminder(pending['assignment-05'])).toBe(false)
    const job = scheduleExtraction(ctx)
    release()
    await job
    const a = byDir(await scanCourseAssignments(ctx, ctx.config.course(ID)!))
    expect(a['assignment-01']).toMatchObject({ extraction: 'done', deadline: '2026-10-01T21:00:00+08:00', deadlineSource: 'ai' })
    expect(a['assignment-02']).toMatchObject({ extraction: 'done', deadline: '2026-09-27T08:00:00+08:00', deadlineSource: 'course' })
    expect(a['assignment-05']).toMatchObject({ extraction: 'done', deadline: '2026-10-22T08:00:00+08:00', deadlineSource: 'course' })
    expect(needsReminder(a['assignment-05'])).toBe(true)
    // AI 判断不是作业（隐藏了）：不按默认
    expect(a.CODE).toMatchObject({ hidden: true, deadline: null })
  })

  it('没有课程库的课（你自己的仓库、清掉了课程库链接）不按课程默认：「发布时间」是你自己第一次提交的时间，不是老师发布的', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => (x.id === ID ? { ...x, upstreamUrl: null, upstreamSource: null } : x))
    })
    const list = await listAssignments(ctx)
    const a = byDir(list)
    expect(a['assignment-02']).toMatchObject({ hidden: false, deadline: null, deadlineSource: null })
    expect(a['assignment-02'].publishedAt).toBeTruthy()
    expect(a['assignment-02'].defaultRule).toBeUndefined()
    expect(list.filter((x) => x.deadlineSource === 'course')).toEqual([])
    // README 里写了的照旧
    expect(a['assignment-01']).toMatchObject({ deadlineSource: 'regex' })
  })

  it('手动添加的作业建在作业库里的文件夹不按课程默认（截止时间是那个手动作业这一期的）', async () => {
    const ctx = await setup()
    setCourseDeadlineRule(ctx, ID, DAYS7)
    const m = createManualAssignment(ctx, { title: '每周练习', note: '', courseId: ID, schedule: { kind: 'once', deadline: '2026-10-30T21:00:00+08:00' } })
    const { dir } = await openManualFolder(ctx, m.id)
    const info = await getAssignment(ctx, `${ID}/${dir}`)
    expect(info).toMatchObject({ manualId: m.id, deadline: '2026-10-30T13:00:00.000Z', deadlineSource: 'manual' })
    expect(info!.defaultRule).toBeUndefined()
    expect((await listAssignments(ctx)).some((a) => a.dir === dir)).toBe(false)
  })
})

describe('提醒', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('设了规则后以前没交的作业有了已经过了的截止时间：不会一下子发一堆通知；快到的照常只发一条', async () => {
    root = makeTempDir('course-deadline-remind-')
    const NOW = '2026-10-22T07:00:00+08:00'
    const files: Record<string, string> = { 'README.md': '# 2026-TEST\n' }
    for (let i = 1; i <= 8; i++) files[`assignment-0${i}/README.md`] = `# 作业 ${i}\n`
    const fx = await createCourseFixture(root, files)
    // 10 月 15 日发布的：发布后 7 天 08:00 = 10 月 22 日 08:00，一小时后截止
    await fx.teacherCommit({ 'assignment-09/README.md': '# 作业 9\n' }, 'Publish 09', '2026-10-15T13:34:00+08:00')
    const ctx = testContext(root, { now: () => new Date(NOW) })
    const course = await cloneFixtureCourse(ctx, fx, ID)
    await git(course.localPath, ['fetch', 'upstream'])
    await createReminderScheduler(ctx).check()
    expect(ctx.notifications).toEqual([])

    setCourseDeadlineRule(ctx, ID, DAYS7)
    const list = await listAssignments(ctx)
    // 8 个以前的都有了已经过了的截止时间（9 月 27 日）
    expect(list.filter((a) => a.deadlineSource === 'course' && Date.parse(a.deadline!) < Date.parse(NOW))).toHaveLength(8)
    await createReminderScheduler(ctx).check()
    expect(ctx.notifications).toEqual([{ title: '还有 1 小时截止：作业 9', body: expect.stringMatching(/10月22日 (周四 )?08:00/), open: { courseId: ID, dir: 'assignment-09' } }])
    // 再查一遍不重复
    await createReminderScheduler(ctx).check()
    expect(ctx.notifications).toHaveLength(1)
  })
})
