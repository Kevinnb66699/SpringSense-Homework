// 定时自动刷新：距离上次刷新（打开窗口时的、手动的、定时的都算）满设置的间隔（默认 30 分钟）就再刷新一次，用的就是 refreshAll（自带去重）。
// 始终只有一个定时器。到点时正在刷新、同步、提交，或者现在不合适（离线、编辑器里有没保存的修改、没有打开的窗口）就过一会儿再看，界面上显示原因；
// 电脑睡眠时停下，醒来后等一会儿（网络通常要过几秒才连上）再补上错过的那次。失败不另外提示：结果和别的刷新一样显示在顶栏。
// 定时刷新不重试上次 AI 提取失败的作业（打开窗口时的、手动的刷新才重试），一直失败的作业不会每隔一段时间就再发给 AI 一次。
// core 不 import electron：睡眠 / 醒来、联网这些由入口 src/main/index.ts 接上。
import { AUTO_REFRESH_CHOICES, normalizeAutoRefreshMinutes } from '@shared/autoRefresh'
import type { AutoRefreshState, AutoRefreshWait } from '@shared/types'
import type { AppContext } from './context'
import { UserError } from './errors'
import { onRefreshDone, refreshAll } from './refresh'

/** 到点时不能刷新：过多久再看（分钟） */
const RETRY_MINUTES = 1
/** 电脑醒来后至少等多久再刷新（分钟） */
const RESUME_DELAY_MINUTES = 0.5

export interface AutoRefreshDeps {
  ctx: AppContext
  /** 现在不适合自动刷新时返回原因（离线、编辑器里有没保存的修改、没有打开的窗口），过一会儿再看；可以刷新时返回 null */
  waitReason?(): AutoRefreshWait | null
  /** 一"分钟"是多少毫秒，默认 60000（E2E 测试调小，不用真等 15 分钟） */
  minuteMs?: number
  /** 执行一次刷新，默认 refreshAll（不重试 AI 提取失败的作业；单元测试替换） */
  refresh?(): Promise<unknown>
}

export interface AutoRefresh {
  getState(): AutoRefreshState
  /** 开始定时刷新；返回停止函数 */
  start(): () => void
  /** 间隔改了：按新的间隔重新排 */
  reschedule(): void
  /** 电脑要睡眠了：停下定时器，等醒来（resume）再排。万一没收到醒来的通知，之后任何一次刷新结束、改间隔也会照常重新排 */
  suspend(): void
  /** 电脑醒了：重新排，错过的那次等一会儿再补 */
  resume(): void
}

/** 每个上下文的定时刷新（设置里改间隔时找到它重新排） */
const schedulers = new WeakMap<AppContext, AutoRefresh>()

/** 现在用的间隔（分钟）；0 = 关闭 */
export function autoRefreshMinutes(ctx: AppContext): number {
  return normalizeAutoRefreshMinutes(ctx.config.get().autoRefreshMinutes)
}

/** 给界面看的状态；没有开定时刷新（如测试时）的 nextAt 为 null */
export function autoRefreshState(ctx: AppContext): AutoRefreshState {
  return schedulers.get(ctx)?.getState() ?? { minutes: autoRefreshMinutes(ctx), nextAt: null }
}

/** 改间隔（设置页）：保存后马上按新的间隔重新排，不用重启 */
export function updateAutoRefreshMinutes(ctx: AppContext, minutes: number): void {
  if (!AUTO_REFRESH_CHOICES.includes(minutes)) throw new UserError('不支持这个刷新间隔')
  ctx.config.update((c) => {
    c.autoRefreshMinutes = minutes
  })
  schedulers.get(ctx)?.reschedule()
}

export function createAutoRefresh(deps: AutoRefreshDeps): AutoRefresh {
  const { ctx } = deps
  const unit = deps.minuteMs ?? 60_000
  const refresh =
    deps.refresh ??
    (() => refreshAll(ctx, undefined, { retryFailedExtractions: false, cautiousMerge: true, deferMerge: () => deps.waitReason?.() === 'unsaved' }))
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopListening: (() => void) | null = null
  let startedAt = 0
  /** 自己上次发起刷新的时间：刷新没能更新"上次刷新时间"时也不会接连再刷新 */
  let lastRunAt = 0
  let state: AutoRefreshState = { minutes: autoRefreshMinutes(ctx), nextAt: null }

  const publish = (minutes: number, at: number | null, waiting?: AutoRefreshWait): void => {
    const nextAt = at === null ? null : new Date(at).toISOString()
    if (minutes === state.minutes && nextAt === state.nextAt && waiting === state.waiting) return
    state = waiting ? { minutes, nextAt, waiting } : { minutes, nextAt }
    ctx.emit({ type: 'auto-refresh-state', state })
  }

  /**
   * 重新排（先清掉旧的定时器，始终只有一个）。从上次刷新算起；本次启动之前的那次按启动时间算（打开窗口时会刷新一次）；
   * 系统时钟被往回调过、上次刷新时间在将来时按现在算。minDelay：至少再过多久（分钟）；
   * waiting：到点了但先不刷新的原因，这时界面上显示原因和原来的时间，不跟着每分钟的重试往后挪（也就不会每分钟发一次事件）
   */
  function schedule(minDelay = 0, waiting?: AutoRefreshWait): void {
    if (timer) clearTimeout(timer)
    timer = null
    const minutes = autoRefreshMinutes(ctx)
    // 正在刷新时不排：结束时（onRefreshDone）从那次刷新算起再排
    if (!stopListening || minutes === 0 || ctx.runtime.refresh.running) return publish(minutes, null)
    const now = ctx.now().getTime()
    const last = Date.parse(ctx.runtime.refresh.lastAt ?? '') || 0
    const base = Math.min(Math.max(last, startedAt, lastRunAt), now)
    const due = base + minutes * unit
    const at = Math.max(due, now + minDelay * unit)
    timer = setTimeout(() => void tick(), at - now)
    publish(minutes, waiting ? due : at, waiting)
  }

  async function tick(): Promise<void> {
    timer = null
    // 正在刷新、同步、提交（课程有进行中的操作），或者现在不合适：过一会儿再看
    const waiting = ctx.runtime.refresh.running || ctx.runtime.busy.size > 0 ? 'busy' : (deps.waitReason?.() ?? null)
    if (waiting) return schedule(RETRY_MINUTES, waiting)
    lastRunAt = ctx.now().getTime()
    try {
      await refresh()
    } catch (err) {
      console.error('[auto refresh]', err)
    }
    // 一般 onRefreshDone 已经排好了；这里再排一次也只是同一个时间，不会多出定时器
    schedule()
  }

  const self: AutoRefresh = {
    getState: () => state,
    start() {
      if (!stopListening) {
        startedAt = ctx.now().getTime()
        stopListening = onRefreshDone(ctx, () => schedule())
        schedule()
      }
      return () => {
        stopListening?.()
        stopListening = null
        schedule()
      }
    },
    reschedule: () => schedule(),
    suspend() {
      if (timer) clearTimeout(timer)
      timer = null
      publish(autoRefreshMinutes(ctx), null)
    },
    resume: () => schedule(RESUME_DELAY_MINUTES)
  }
  schedulers.set(ctx, self)
  return self
}
