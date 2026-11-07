// 菜单栏图标和 Dock 角标要显示的：即将截止、还没交的作业（数字只算 24 小时内的，列表最多 5 个）
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManualAssignment } from '@shared/manualAssignments'
import type { AssignmentInfo } from '@shared/types'
import { createSettingsApi } from '../src/main/api/settings'
import { menuBarSettings, summarizeUpcoming, updateMenuBar, watchMenuBarSettings, type UpcomingSource } from '../src/main/core/upcoming'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const ID = 'student__2026-TEST'
/** 本机时间 2026-10-20（周二）12:00（每周的手动作业按本机时间算） */
const NOW = new Date(2026, 9, 20, 12, 0).getTime()
const MIN = 60e3
const H = 3600e3
const DAY = 24 * H

const at = (ms: number): string => new Date(ms).toISOString()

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

function manual(id: string, patch: Partial<ManualAssignment> = {}): ManualAssignment {
  return {
    id,
    title: `手动 ${id}`,
    note: '',
    courseId: null,
    schedule: { kind: 'once', deadline: at(NOW + 5 * H) },
    since: at(NOW - 7 * DAY),
    done: {},
    createdAt: at(NOW - 7 * DAY),
    updatedAt: at(NOW - 7 * DAY),
    ...patch
  }
}

const src = (assignments: AssignmentInfo[], m: ManualAssignment[] = []): UpcomingSource => ({
  assignments,
  manual: m,
  courseName: (id) => (id === ID ? '2026-TEST' : undefined)
})

describe('summarizeUpcoming', () => {
  it('只算没提交、没隐藏、没归档、还没到截止时间的；只提交在本机、从没推送过的也算没交', () => {
    const d = at(NOW + 2 * H)
    const s = summarizeUpcoming(
      src([
        item('a', { deadline: d }),
        item('b', { deadline: d, status: 'editing', changedFiles: 1 }),
        item('c', { deadline: d, status: 'unpushed' }),
        item('d', { deadline: d, status: 'unpushed', lastSubmittedAt: at(NOW - H) }),
        item('e', { deadline: d, status: 'submitted', lastSubmittedAt: at(NOW - H) }),
        item('f', { deadline: d, hidden: true }),
        item('g', { deadline: d, archived: true }),
        item('h', { deadline: null }),
        item('i', { deadline: at(NOW - MIN) }),
        item('j', { deadline: at(NOW) })
      ]),
      new Date(NOW)
    )
    expect(s.entries.map((e) => e.key)).toEqual([`${ID}/a`, `${ID}/b`, `${ID}/c`])
    expect(s.count).toBe(3)
    expect(s.entries[0]).toEqual({ key: `${ID}/a`, title: '标题 a', course: '2026-TEST', deadline: d, left: '2 小时', open: { courseId: ID, dir: 'a' } })
  })

  it('数字只算 24 小时以内截止的（正好 24 小时也算）；列表不管多久以后截止', () => {
    const s = summarizeUpcoming(
      src([item('far', { deadline: at(NOW + DAY + MIN) }), item('edge', { deadline: at(NOW + DAY) }), item('soon', { deadline: at(NOW + 30 * MIN) })]),
      new Date(NOW)
    )
    expect(s.count).toBe(2)
    expect(s.entries.map((e) => [e.key, e.left])).toEqual([
      [`${ID}/soon`, '30 分钟'],
      [`${ID}/edge`, '1 天'],
      [`${ID}/far`, '1 天']
    ])
    // 一分钟以后 far 也进了 24 小时
    expect(summarizeUpcoming(src([item('far', { deadline: at(NOW + DAY + MIN) })]), new Date(NOW + MIN)).count).toBe(1)
  })

  it('按截止时间从早到晚，最多 5 个；数字照样算全部', () => {
    const list = [7, 3, 5, 1, 6, 2, 4].map((h) => item(`h${h}`, { deadline: at(NOW + h * H) }))
    const s = summarizeUpcoming(src(list), new Date(NOW))
    expect(s.entries.map((e) => e.key)).toEqual([1, 2, 3, 4, 5].map((h) => `${ID}/h${h}`))
    expect(s.count).toBe(7)
    expect(summarizeUpcoming(src(list), new Date(NOW), { limit: 2 }).entries).toHaveLength(2)
    // 同一时间截止的按作业排，顺序固定
    const tie = summarizeUpcoming(src([item('y', { deadline: at(NOW + H) }), item('x', { deadline: at(NOW + H) })]), new Date(NOW))
    expect(tie.entries.map((e) => e.key)).toEqual([`${ID}/x`, `${ID}/y`])
    // 没有标题的用文件夹名
    expect(summarizeUpcoming(src([item('z', { deadline: at(NOW + H), title: '' })]), new Date(NOW)).entries[0].title).toBe('z')
  })

  it('手动添加的作业：这一期还没完成的算（点了回到作业看板），完成了、过了截止时间的不算；写上所属课程', () => {
    const once = manual('once', { courseId: ID })
    const done = manual('done', { done: { [at(NOW + 5 * H)]: at(NOW - H) } })
    const past = manual('past', { schedule: { kind: 'once', deadline: at(NOW - H) } })
    const gone = manual('gone', { courseId: 'removed__course', schedule: { kind: 'once', deadline: at(NOW + 2 * DAY) } })
    const s = summarizeUpcoming(src([item('a', { deadline: at(NOW + 6 * H) })], [once, done, past, gone]), new Date(NOW))
    expect(s.entries.map((e) => [e.title, e.course, e.left])).toEqual([
      ['手动 once', '2026-TEST', '5 小时'],
      ['标题 a', '2026-TEST', '6 小时'],
      // 课程已经移除了：不写课程
      ['手动 gone', null, '2 天']
    ])
    expect(s.entries[0]).toMatchObject({ openBoard: true })
    expect(s.entries[0].open).toBeUndefined()
    expect(s.count).toBe(2)
  })

  it('每周的手动作业：算这一期；这一期完成了就等下一期', () => {
    // 每周二、周三 18:00：这一期是今天（周二）18:00
    const today = new Date(2026, 9, 20, 18, 0)
    const weekly = manual('w', { schedule: { kind: 'weekly', weekdays: [2, 3], time: '18:00' } })
    let s = summarizeUpcoming(src([], [weekly]), new Date(NOW))
    expect(s.entries.map((e) => e.deadline)).toEqual([today.toISOString()])
    expect(s.count).toBe(1)
    // 这一期完成了：列表里没有，到今天 18:00 再算（那时下一期是明天 18:00，正好 24 小时以内）
    const finished = { ...weekly, done: { '2026-10-20T18:00': at(NOW - H) } }
    s = summarizeUpcoming(src([], [finished]), new Date(NOW))
    expect(s.entries).toEqual([])
    expect(s.nextChangeAt).toBe(today.getTime())
    s = summarizeUpcoming(src([], [finished]), today)
    expect(s.entries.map((e) => e.deadline)).toEqual([new Date(2026, 9, 21, 18, 0).toISOString()])
    expect(s.count).toBe(1)
  })

  it('nextChangeAt：最近的「进入 24 小时」或「到了截止时间」；什么都没有为 null', () => {
    expect(summarizeUpcoming(src([]), new Date(NOW)).nextChangeAt).toBeNull()
    // 3 小时后截止：到时候数字少一个
    expect(summarizeUpcoming(src([item('a', { deadline: at(NOW + 3 * H) })]), new Date(NOW)).nextChangeAt).toBe(NOW + 3 * H)
    // 30 小时后截止：6 小时后进入 24 小时
    expect(summarizeUpcoming(src([item('b', { deadline: at(NOW + 30 * H) })]), new Date(NOW)).nextChangeAt).toBe(NOW + 6 * H)
    // 取最早的那个
    const both = src([item('a', { deadline: at(NOW + 8 * H) }), item('b', { deadline: at(NOW + 30 * H) })])
    expect(summarizeUpcoming(both, new Date(NOW)).nextChangeAt).toBe(NOW + 6 * H)
    // 正好 24 小时：已经算进去了，下一次是截止的时候
    expect(summarizeUpcoming(src([item('c', { deadline: at(NOW + DAY) })]), new Date(NOW)).nextChangeAt).toBe(NOW + DAY)
    // 交了的、隐藏的不影响
    expect(summarizeUpcoming(src([item('d', { deadline: at(NOW + H), hidden: true })]), new Date(NOW)).nextChangeAt).toBeNull()
  })
})

describe('菜单栏设置', () => {
  let root: string
  let ctx: TestContext

  beforeEach(() => {
    root = makeTempDir('upcoming-')
    ctx = testContext(root)
  })
  afterEach(() => removeDir(root))

  it('没设置过：菜单栏图标和 Dock 角标都开；配置里的坏值退回默认', () => {
    expect(menuBarSettings(ctx)).toEqual({ tray: true, dockBadge: true })
    ctx.config.update((c) => {
      c.menuBar = { tray: 'no', dockBadge: 0 } as never
    })
    expect(menuBarSettings(ctx)).toEqual({ tray: true, dockBadge: true })
  })

  it('只改传了的项，存在配置的顶层；不合法的拒绝；改了马上告诉菜单栏图标', async () => {
    const onChange = vi.fn()
    watchMenuBarSettings(ctx, onChange)
    const api = createSettingsApi(ctx)
    expect((await api.get()).menuBar).toEqual({ tray: true, dockBadge: true })
    expect((await api.setMenuBar({ tray: false })).menuBar).toEqual({ tray: false, dockBadge: true })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect((await api.setMenuBar({ dockBadge: false })).menuBar).toEqual({ tray: false, dockBadge: false })
    await expect(api.setMenuBar({ tray: 'yes' as never })).rejects.toThrow('参数不对')
    expect(() => updateMenuBar(ctx, null as never)).toThrow('参数不对')
    expect(onChange).toHaveBeenCalledTimes(2)
    const file = JSON.parse(readFileSync(join(root, 'userData', 'config.json'), 'utf8'))
    expect(file.menuBar).toEqual({ tray: false, dockBadge: false })
  })
})
