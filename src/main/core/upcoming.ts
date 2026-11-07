// 菜单栏图标和 Dock 角标（macOS，见 main/tray.ts）显示的：即将截止、还没交的作业。
// 规则和截止提醒一样（有截止时间、没提交、没隐藏、没归档，见 needsReminder），加上手动添加的作业这一期还没点完成的；不看截止提醒的开关。
// 数字 = 24 小时内截止的个数；列表 = 最近截止的几个（不管多久以后截止）。
import { manualCards, nextDeadline, type ManualAssignment } from '@shared/manualAssignments'
import type { AssignmentInfo, MenuBarSettings } from '@shared/types'
import type { AppContext } from './context'
import { UserError } from './errors'
import { listManualAssignments } from './manualAssignments'
import { allAssignments, formatTimeLeft, needsReminder } from './reminders'

/** 数字只算这么久以内截止的 */
export const SOON_MS = 24 * 3600e3
/** 菜单里最多列几个 */
export const UPCOMING_LIMIT = 5

/** 算的材料：全部作业、手动添加的作业，和手动作业所属课程的名字 */
export interface UpcomingSource {
  assignments: AssignmentInfo[]
  manual: ManualAssignment[]
  courseName(courseId: string): string | undefined
}

/** 列表里的一项。点了怎么打开和点截止提醒的通知一样：open = 课程里的作业，打开它；openBoard = 手动添加的作业，回到作业看板 */
export interface UpcomingEntry {
  key: string
  title: string
  /** 课程名；不属于任何课的手动作业为 null */
  course: string | null
  deadline: string
  /** 还剩多久（如「1 小时 30 分钟」） */
  left: string
  open?: { courseId: string; dir: string }
  openBoard?: boolean
}

export interface UpcomingSummary {
  /** 24 小时内截止、还没交的个数 */
  count: number
  /** 最近截止的几个，从早到晚 */
  entries: UpcomingEntry[]
  /** 下一次数字或列表会变的时间（毫秒）：有作业进入 24 小时、到了截止时间、每周的手动作业到了下一期；没有为 null */
  nextChangeAt: number | null
}

/** 按 now 算数字、列表和下一次会变的时间（纯函数） */
export function summarizeUpcoming(src: UpcomingSource, now: Date, opts: { soonMs?: number; limit?: number } = {}): UpcomingSummary {
  const soonMs = opts.soonMs ?? SOON_MS
  const limit = opts.limit ?? UPCOMING_LIMIT
  const t = now.getTime()
  const items: Omit<UpcomingEntry, 'left'>[] = [
    ...src.assignments
      .filter(needsReminder)
      .map((a) => ({ key: a.key, title: a.title || a.dir, course: a.courseName, deadline: a.deadline!, open: { courseId: a.courseId, dir: a.dir } })),
    ...src.manual.flatMap((m) =>
      manualCards(m, now)
        .filter((c) => c.state === 'current')
        .map((c) => ({ key: c.key, title: m.title, course: (m.courseId && src.courseName(m.courseId)) || null, deadline: c.deadline, openBoard: true }))
    )
  ]
  const upcoming = items
    .map((item) => ({ item, at: Date.parse(item.deadline) }))
    .filter(({ at }) => at > t)
    .sort((a, b) => a.at - b.at || a.item.key.localeCompare(b.item.key))
  let next: number | null = null
  const consider = (at: number): void => {
    if (at > t && (next === null || at < next)) next = at
  }
  for (const { at } of upcoming) consider(at - soonMs > t ? at - soonMs : at)
  // 每周的手动作业：这一期截止（不管完成没有）就到了下一期，下一期可能马上就在 24 小时以内
  for (const m of src.manual) {
    if (m.schedule.kind !== 'weekly') continue
    const d = nextDeadline(m.schedule, now, new Date(m.since))
    if (d) consider(d.getTime())
  }
  return {
    count: upcoming.filter(({ at }) => at - t <= soonMs).length,
    entries: upcoming.slice(0, limit).map(({ item, at }) => ({ ...item, left: formatTimeLeft(at - t) })),
    nextChangeAt: next
  }
}

/** 读出算的材料：扫描所有课程（只看本机的仓库，不联网）和手动添加的作业 */
export async function loadUpcomingSource(ctx: AppContext): Promise<UpcomingSource> {
  const assignments = await allAssignments(ctx)
  let manual: ManualAssignment[] = []
  try {
    manual = listManualAssignments(ctx)
  } catch (err) {
    console.error('[menu bar] 读手动添加的作业失败:', err)
  }
  return { assignments, manual, courseName: (id) => ctx.config.course(id)?.name }
}

/** 当前的设置；没设置过 = 都开 */
export function menuBarSettings(ctx: AppContext): MenuBarSettings {
  const m = ctx.config.get().menuBar
  return { tray: typeof m?.tray === 'boolean' ? m.tray : true, dockBadge: typeof m?.dockBadge === 'boolean' ? m.dockBadge : true }
}

const watchers = new WeakMap<AppContext, () => void>()

/** 菜单栏图标（main/tray.ts）在这里登记：改了设置马上按新的设置显示或去掉 */
export function watchMenuBarSettings(ctx: AppContext, onChange: () => void): void {
  watchers.set(ctx, onChange)
}

/** 改设置（只改传了的项） */
export function updateMenuBar(ctx: AppContext, patch: Partial<MenuBarSettings>): void {
  if (!patch || typeof patch !== 'object') throw new UserError('参数不对')
  if ((patch.tray !== undefined && typeof patch.tray !== 'boolean') || (patch.dockBadge !== undefined && typeof patch.dockBadge !== 'boolean')) throw new UserError('参数不对')
  const cur = menuBarSettings(ctx)
  ctx.config.update((c) => {
    c.menuBar = { tray: patch.tray ?? cur.tray, dockBadge: patch.dockBadge ?? cur.dockBadge }
  })
  watchers.get(ctx)?.()
}
