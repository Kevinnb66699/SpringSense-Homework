// 备忘提醒：备忘上设了提醒时间的，到点发一条系统通知，点通知打开备忘录并定位到这条备忘。
// 和截止提醒（reminders.ts）分开：设置里「截止提醒」的开关只管截止提醒，备忘的提醒是一条条自己设的，照样发。
// 发过的记在备忘上（remindedFor = 当时的提醒时间）：重启不重复，改了提醒时间重新提醒；应用没开着时过了提醒时间的，下次打开补一条。
// 已完成的不提醒（到点照样记下，标上 remindSkipped，之后取消完成也不补这条过时的提醒）。
// 和截止提醒一样按钟表时间判断（电脑睡眠时计时器不走，两次检查最多隔 15 分钟）；醒来马上查：备忘和作业库的状态无关，不用等刷新。
import type { AppEvent, Memo } from '@shared/types'
import type { AppContext } from './context'
import { markMemosReminded, memoItems } from './memos'

/** 两次检查最多隔多久 */
const MAX_WAIT_MS = 15 * 60_000
const SOON_MS = 1_000
/** 检查出错了（读写 memos.json 失败，多半一会儿就好）：过这么久再试，不能就此没了定时、后面的提醒都不发 */
const RETRY_MS = 60_000
/** 晚了这么久才发（应用没开着、电脑在睡眠）：正文里写上原来的提醒时间 */
const LATE_MS = 5 * 60_000
/** 正文最多放内容的几行、多少字 */
const BODY_LINES = 3
const BODY_MAX = 120

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const pad = (n: number): string => String(n).padStart(2, '0')

/** 通知的标题和正文：标题是备忘的标题，正文是内容的前几行；晚发的写上原来的提醒时间（本机时间） */
export function memoReminderText(m: Memo, now: Date): { title: string; body: string } {
  const lines = m.content.split('\n').map((l) => l.trim()).filter(Boolean)
  let body = lines.slice(0, BODY_LINES).join('\n')
  if (body.length > BODY_MAX) body = `${body.slice(0, BODY_MAX - 1)}…`
  else if (lines.length > BODY_LINES) body += '…'
  const at = new Date(m.remindAt!)
  if (now.getTime() - at.getTime() > LATE_MS) {
    const when = `${at.getMonth() + 1}月${at.getDate()}日 ${WEEK[at.getDay()]} ${pad(at.getHours())}:${pad(at.getMinutes())}`
    body = body ? `${body}\n提醒时间 ${when}` : `提醒时间 ${when}`
  }
  return { title: `备忘提醒：${m.title}`, body: body || '点一下打开备忘录' }
}

/** 检查一次：发该发的提醒（先记下来再发，出错也不会重复发），返回下一条提醒的时间（毫秒，没有为 null） */
function checkOnce(ctx: AppContext): number | null {
  const now = ctx.now()
  const t = now.getTime()
  const due: Memo[] = []
  let next: number | null = null
  for (const m of memoItems(ctx)) {
    if (!m.remindAt || m.remindedFor === m.remindAt) continue
    const at = Date.parse(m.remindAt)
    if (at <= t) due.push(m)
    else if (next === null || at < next) next = at
  }
  if (!due.length) return next
  markMemosReminded(ctx, due)
  for (const m of due) {
    if (m.done) continue
    try {
      ctx.shell.notify({ ...memoReminderText(m, now), openMemo: m.id })
    } catch (err) {
      console.error('[memo reminders] 发通知失败:', err)
    }
  }
  return next
}

export interface MemoReminderScheduler {
  /** 开始：马上检查一次（补上应用没开着时到点的提醒），之后按下一条提醒的时间定时检查 */
  start(): void
  stop(): void
  /** 主进程发出的每个事件都交给它：备忘有变化（新建、改了提醒时间、标记完成…）时重新检查 */
  onEvent(event: AppEvent): void
  /** 电脑从睡眠中醒来：马上检查 */
  resumed(): void
  /** 立即检查一次，检查完再定下一次 */
  check(): Promise<void>
}

/** 备忘提醒的定时器。通知通过 ctx.shell.notify 发出，时间用 ctx.now() */
export function createMemoReminderScheduler(ctx: AppContext): MemoReminderScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerAt = Infinity
  let stopped = true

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
      run()
    }, ms)
    timer.unref?.()
  }

  const run = (): void => {
    let next: number | null
    try {
      next = checkOnce(ctx)
    } catch (err) {
      console.error('[memo reminders] 检查失败，1 分钟后再试:', err)
      later(RETRY_MS)
      return
    }
    if (next !== null) later(Math.min(Math.max(next - ctx.now().getTime(), SOON_MS), MAX_WAIT_MS))
  }

  return {
    start() {
      stopped = false
      later(SOON_MS)
    },
    stop() {
      stopped = true
      clear()
    },
    onEvent(e) {
      if (e.type === 'memos-changed') later(SOON_MS)
    },
    resumed() {
      later(SOON_MS)
    },
    async check() {
      run()
    }
  }
}
