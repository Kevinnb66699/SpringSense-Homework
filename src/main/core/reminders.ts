// 截止提醒：还没提交、没隐藏、没归档的作业，在截止前（设置里选的提前量，默认 1 天和 2 小时）发一条系统通知，点通知打开这个作业。
// 手动添加的作业：这一期还没点完成的同样提醒（点通知回到应用）。
// 发过的提醒按「作业 + 截止时间」记在配置里（remindersSent），重启后不会重复；截止时间改了就按新的重新提醒。
// 错过的提醒（应用没开着、电脑在睡眠）：只要截止时间还没到，下次检查时补一条——几个提前量都错过了也只发一条。
// 设置里后来加了更早的提前量（如已经提醒过「还有 2 小时」，再勾上「提前 1 天」）：已经过了的不再补。
import { manualCards, nextDeadline, type ManualAssignment } from '@shared/manualAssignments'
import { DEFAULT_REMINDER_LEADS } from '@shared/reminders'
import type { AppEvent, AssignmentInfo, ReminderSettings } from '@shared/types'
import { scanCourseAssignments } from './assignments'
import type { AppContext } from './context'
import { UserError } from './errors'
import { listManualAssignments } from './manualAssignments'
import { isRepo } from './repo'
import { withFetchLock } from './sync'

const MAX_LEAD = 14 * 1440
/** 启动后先等第一次刷新结束（同步过课程库和作业库，提交状态才是最新的）再检查；刷新一直没结束也最多等这么久 */
const FIRST_CHECK_FALLBACK_MS = 60_000
/** 两次检查最多隔多久（电脑睡眠时计时器会停，醒来后不会差太久；醒来时入口另外会马上检查） */
const MAX_WAIT_MS = 15 * 60_000
/** 作业有变化（保存文件、提交、改截止时间…）后多久重新检查；这期间再有变化不会往后推 */
const CHANGED_DELAY_MS = 30_000
const SOON_MS = 1_000

type SentRecord = { deadline: string; leads: number[] }

/** 合法的提前量：整数分钟，1 分钟到 14 天，去重后从大到小；不是数组返回 null */
function cleanLeads(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null
  const ok = value.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= MAX_LEAD)
  return [...new Set(ok)].sort((a, b) => b - a)
}

/** 当前的提醒设置；没设置过 = 开，提前 1 天和 2 小时 */
export function reminderSettings(ctx: AppContext): ReminderSettings {
  const r = ctx.config.get().reminders
  return { enabled: typeof r?.enabled === 'boolean' ? r.enabled : true, leadMinutes: cleanLeads(r?.leadMinutes) ?? [...DEFAULT_REMINDER_LEADS] }
}

/** 改提醒设置（只改传了的项），改完马上按新设置检查一次 */
export function updateReminders(ctx: AppContext, patch: Partial<ReminderSettings>): void {
  if (!patch || typeof patch !== 'object') throw new UserError('参数不对')
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw new UserError('参数不对')
  const leads = patch.leadMinutes === undefined ? undefined : cleanLeads(patch.leadMinutes)
  if (leads === null || (leads && leads.length !== new Set(patch.leadMinutes).size)) throw new UserError('提前的时间不对：要在 1 分钟到 14 天之间')
  const cur = reminderSettings(ctx)
  ctx.config.update((c) => {
    c.reminders = { enabled: patch.enabled ?? cur.enabled, leadMinutes: leads ?? cur.leadMinutes }
  })
  schedulers.get(ctx)?.poke()
}

/** 发一条测试提醒：第一次发通知时 macOS 会问要不要允许，用户可以借这个先允许，也能看看通知是不是被关掉了 */
export function sendTestReminder(ctx: AppContext): { ok: boolean; message: string } {
  const shown = ctx.shell.notify({ title: '截止提醒测试', body: '作业快截止、还没提交时，会像这样提醒你。点一下通知会回到应用。' })
  return shown
    ? { ok: true, message: '已发出一条测试提醒。没看到的话，请在「系统设置 → 通知」里允许 SpringSense Homework 发送通知。' }
    : { ok: false, message: '这台电脑不支持系统通知，没法发截止提醒' }
}

/**
 * 要提醒的作业：有截止时间、没隐藏、没归档、还没提交过（只提交在本机、还没推送成功过的也算没提交）。
 * AI 正在提取的先不提醒：截止时间可能马上会变，提取完会通知作业有变化，那时再检查。
 */
export function needsReminder(a: AssignmentInfo): boolean {
  if (!a.deadline || a.hidden || a.archived || a.extraction === 'pending') return false
  return a.status === 'not_submitted' || a.status === 'editing' || (a.status === 'unpushed' && !a.lastSubmittedAt)
}

/** 剩余时间（按分钟四舍五入，计时器晚了一两秒也写「1 天」而不是「23 小时 59 分钟」）：1 天 / 1 天 3 小时 / 2 小时 / 1 小时 30 分钟 / 25 分钟 */
export function formatTimeLeft(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60e3))
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return h ? `${d} 天 ${h} 小时` : `${d} 天`
  if (h > 0) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
  return `${m} 分钟`
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const pad = (n: number): string => String(n).padStart(2, '0')

/** 10月25日 周日 21:00；本机不在北京时间时补上「（北京时间 10月26日 12:00）」（和看板上的写法一致） */
function formatWhen(iso: string): string {
  const d = new Date(iso)
  const local = `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (-d.getTimezoneOffset() === 480) return local
  const bj = new Date(d.getTime() + 480 * 60e3)
  return `${local}（北京时间 ${bj.getUTCMonth() + 1}月${bj.getUTCDate()}日 ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}）`
}

/** 提醒的标题和正文 */
export function reminderText(a: AssignmentInfo, now: Date): { title: string; body: string } {
  const left = formatTimeLeft(Date.parse(a.deadline!) - now.getTime())
  const state =
    a.status === 'unpushed'
      ? '已经提交在这台电脑上，但还没推送到作业库'
      : a.status === 'editing'
        ? `有 ${a.changedFiles} 个文件改了还没提交`
        : '还没提交'
  return { title: `还有 ${left}截止：${a.title || a.dir}`, body: `${a.courseName} · ${state}\n截止时间 ${formatWhen(a.deadline!)}` }
}

/** 所有课程的作业（一门课扫描失败当作没有作业）；菜单栏图标（upcoming.ts）也用它 */
export async function allAssignments(ctx: AppContext): Promise<AssignmentInfo[]> {
  const lists = await Promise.all(
    ctx.config.get().courses.map((course) =>
      scanCourseAssignments(ctx, course).catch((err: unknown) => {
        console.error(`[reminders] 扫描 ${course.id} 失败:`, err)
        return []
      })
    )
  )
  return lists.flat()
}

/** 一项要按截止时间提醒的东西：课程里的作业，或手动添加的作业的这一期 */
interface Remindable {
  /** 发过的提醒按它记（remindersSent 的 key） */
  key: string
  deadline: string
  /** 课程里的作业：发之前看一眼作业库的最新状态，交了就不发 */
  assignment?: AssignmentInfo
  text(now: Date): { title: string; body: string }
  open?: { courseId: string; dir: string }
  /** 点通知打开作业看板（手动添加的作业） */
  openBoard?: boolean
}

function manualList(ctx: AppContext): ManualAssignment[] {
  try {
    return listManualAssignments(ctx)
  } catch (err) {
    console.error('[reminders] 读手动添加的作业失败:', err)
    return []
  }
}

/** 手动添加的作业：这一期还没完成（截止时间还没到）的 */
function manualRemindables(ctx: AppContext, now: Date): Remindable[] {
  return manualList(ctx).flatMap((m) =>
    manualCards(m, now)
      .filter((c) => c.state === 'current')
      .map((c) => {
        const course = m.courseId ? ctx.config.course(m.courseId) : undefined
        return {
          key: `manual/${m.id}`,
          deadline: c.deadline,
          openBoard: true,
          text: (at: Date) => ({
            title: `还有 ${formatTimeLeft(Date.parse(c.deadline) - at.getTime())}截止：${m.title}`,
            body: `${course ? `${course.name} · ` : ''}还没点完成\n截止时间 ${formatWhen(c.deadline)}`
          })
        }
      })
  )
}

/** 检查一次：发该发的提醒（先记下来再发，出错也不会重复发），返回下一次有提醒要发的时间（毫秒，没有为 null） */
async function checkOnce(ctx: AppContext, listAll: () => Promise<AssignmentInfo[]>): Promise<number | null> {
  const { enabled, leadMinutes } = reminderSettings(ctx)
  const leads = enabled ? leadMinutes : []
  const list = leads.length ? await listAll() : []
  const now = ctx.now()
  const t = now.getTime()
  const items: Remindable[] = [
    ...list
      .filter(needsReminder)
      .map((a) => ({ key: a.key, deadline: a.deadline!, assignment: a, text: (at: Date) => reminderText(a, at), open: { courseId: a.courseId, dir: a.dir } })),
    ...(leads.length ? manualRemindables(ctx, now) : [])
  ]
  const sent = ctx.config.get().remindersSent ?? {}
  const due: { item: Remindable; record: SentRecord; notify: boolean }[] = []
  let next: number | null = null
  for (const item of items) {
    const deadline = Date.parse(item.deadline)
    if (!(deadline > t)) continue
    const prev = sent[item.key]
    // 截止时间改了（老师延期、手动改了、AI 重新提取、手动作业到了下一期）就按新的截止时间重新算
    const done = prev && Array.isArray(prev.leads) && Date.parse(prev.deadline) === deadline ? prev.leads : []
    const fired: number[] = []
    let notify = false
    for (const lead of leads) {
      if (done.includes(lead)) continue
      const at = deadline - lead * 60e3
      if (at > t) {
        if (next === null || at < next) next = at
        continue
      }
      fired.push(lead)
      // 已经按更短的提前量提醒过（那条离截止更近）：这个提前量是后来在设置里加的，记下就行，不再补一条
      if (!done.some((l) => l < lead)) notify = true
    }
    if (fired.length) due.push({ item, record: { deadline: item.deadline, leads: [...done, ...fired].sort((x, y) => y - x) }, notify })
  }
  // 每周的手动作业：这一期截止（不管完成没有）就到了下一期，那时再检查一次，下一期的提醒才排得上
  if (leads.length)
    for (const m of manualList(ctx)) {
      if (m.schedule.kind !== 'weekly') continue
      const d = nextDeadline(m.schedule, now, new Date(m.since))?.getTime()
      if (d !== undefined && (next === null || d < next)) next = d
    }
  // 截止时间已经过了的记录用不上了（过了截止时间不会再提醒）
  const stale = Object.keys(sent).filter((k) => !(Date.parse(sent[k]?.deadline) > t))
  if (due.length || stale.length) {
    ctx.config.update((c) => {
      const m = { ...c.remindersSent }
      for (const k of stale) delete m[k]
      for (const d of due) m[d.item.key] = d.record
      c.remindersSent = m
    })
  }
  const courseDue = due.filter((d) => d.notify && d.item.assignment)
  if (courseDue.length) {
    // 发之前看一眼作业库的最新状态：电脑睡过、窗口关着没在定时刷新时，提交状态可能是几个小时前的（在别的电脑上交了也会显示没交）。
    // 获取失败（离线）照样提醒
    for (const courseId of new Set(courseDue.map((d) => d.item.assignment!.courseId))) {
      const course = ctx.config.course(courseId)
      if (course && isRepo(course.localPath))
        await withFetchLock(ctx, courseId, () => ctx.git.runOk(['fetch', '--prune', 'origin'], { cwd: course.localPath, network: true })).catch(() => {})
    }
    const still = new Set((await listAll()).filter(needsReminder).map((a) => a.key))
    // 已经交了：这个提前量照样记下（不再提醒），只是不发
    for (const d of courseDue) if (!still.has(d.item.key)) d.notify = false
  }
  // 手动作业：发之前再看一眼（等作业库的时候可能点了完成）
  if (due.some((d) => d.notify && !d.item.assignment)) {
    const still = new Set(manualRemindables(ctx, ctx.now()).map((r) => `${r.key}@${Date.parse(r.deadline)}`))
    for (const d of due) if (d.notify && !d.item.assignment && !still.has(`${d.item.key}@${Date.parse(d.item.deadline)}`)) d.notify = false
  }
  for (const { item, notify } of due) {
    if (!notify) continue
    try {
      ctx.shell.notify({ ...item.text(now), ...(item.open ? { open: item.open } : {}), ...(item.openBoard ? { openBoard: true } : {}) })
    } catch (err) {
      console.error('[reminders] 发通知失败:', err)
    }
  }
  return next
}

export interface ReminderScheduler {
  /** 开始：等第一次刷新结束（最多 1 分钟）后检查，之后按下一条提醒的时间定时检查 */
  start(): void
  stop(): void
  /** 主进程发出的每个事件都交给它：刷新结束、作业或课程有变化时重新检查 */
  onEvent(event: AppEvent): void
  /** 马上检查（改了提醒设置）；第一次检查之前不提前 */
  poke(): void
  /** 电脑从睡眠中醒来：等醒来后的刷新结束再查（最多 1 分钟），提交状态是新的 */
  resumed(): void
  /** 立即检查一次，检查完再定下一次 */
  check(): Promise<void>
}

const schedulers = new WeakMap<AppContext, ReminderScheduler>()

/** 截止提醒的定时器。通知通过 ctx.shell.notify 发出，时间用 ctx.now()；opts.list（全部作业）只供测试替换，默认扫描所有课程 */
export function createReminderScheduler(ctx: AppContext, opts: { list?: () => Promise<AssignmentInfo[]> } = {}): ReminderScheduler {
  const listAll = opts.list ?? (() => allAssignments(ctx))
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerAt = Infinity
  let stopped = true
  /** 第一次检查已经开始（之前作业有变化不用急着查，等启动时的刷新结束） */
  let started = false
  let running: Promise<void> | null = null
  let again = false

  const clear = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    timerAt = Infinity
  }
  /** 最晚 ms 毫秒后检查（已经约了更早的就不变） */
  const later = (ms: number): void => {
    if (stopped) return
    const now = Date.now()
    const at = now + ms
    // 约好的时间已经过了还没检查：电脑睡眠时计时器停着，醒来后它还要等睡前剩下的时间，这样的不算数，重新约
    if (timer && timerAt <= at && timerAt > now) return
    clear()
    timerAt = at
    timer = setTimeout(() => {
      timer = null
      timerAt = Infinity
      void run()
    }, ms)
    // 不让这个计时器拖住进程退出（测试进程、应用退出）
    timer.unref?.()
  }

  const run = (): Promise<void> => {
    started = true
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        let next: number | null = null
        do {
          again = false
          try {
            next = await checkOnce(ctx, listAll)
          } catch (err) {
            console.error('[reminders] 检查失败:', err)
            next = null
          }
        } while (again)
        if (next !== null) later(Math.min(Math.max(next - ctx.now().getTime(), SOON_MS), MAX_WAIT_MS))
      } finally {
        running = null
      }
    })()
    return running
  }

  const scheduler: ReminderScheduler = {
    start() {
      stopped = false
      later(FIRST_CHECK_FALLBACK_MS)
    },
    stop() {
      stopped = true
      clear()
    },
    onEvent(e) {
      if (e.type === 'refresh-state' && !e.state.running) later(SOON_MS)
      else if (started && (e.type === 'assignments-changed' || e.type === 'courses-changed' || e.type === 'manual-assignments-changed')) later(CHANGED_DELAY_MS)
    },
    poke() {
      if (started) later(SOON_MS)
    },
    resumed() {
      if (started) later(FIRST_CHECK_FALLBACK_MS)
    },
    check: run
  }
  schedulers.set(ctx, scheduler)
  return scheduler
}
