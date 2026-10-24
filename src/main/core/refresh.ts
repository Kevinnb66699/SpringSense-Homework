// 全局刷新：逐个同步课程，再为尚未提取的作业调用 AI（之后在后台估计用时）
import type { RefreshState, SyncResult } from '@shared/types'
import { estimateFailures, extractionFailures, scheduleEstimates, scheduleExtraction } from './assignments'
import { getDeepseekKey, type AppContext } from './context'
import { errorDetail } from './errors'
import { verifySshInBackground } from './ssh'
import { syncCourse } from './sync'

const inflight = new WeakMap<AppContext, Promise<SyncResult[]>>()
/** 正在运行的这次刷新要不要重试上次 AI 提取失败的作业 */
const retryingFailed = new WeakMap<AppContext, boolean>()
/** 正在运行的这次刷新要不要谨慎合并；刷新途中又来了一次普通的刷新（手动、打开窗口），剩下的课程照常合并 */
const cautious = new WeakMap<AppContext, boolean>()
const deferMerge = new WeakMap<AppContext, (() => boolean) | undefined>()
const doneListeners = new WeakMap<AppContext, Set<() => void>>()

export interface RefreshOptions {
  /**
   * 重试上次 AI 提取失败的作业，默认是（打开窗口时的、手动的刷新）。定时自动刷新传 false：一直失败的作业（额度用完、限流、返回的内容解析不了）
   * 不会每隔一段时间就用学生自己的 Key 再发一次，卡片也不会在「提取中」和「失败」之间来回跳
   */
  retryFailedExtractions?: boolean
  /**
   * 谨慎合并（定时自动刷新）：你没提交的修改和课程库新来的改动碰到同一个文件、或者合并会冲突时，这门课这次只获取不合并，
   * 留给手动刷新或下次打开窗口（不在你写作业的时候突然暂存、合并出冲突）。见 SyncOptions
   */
  cautiousMerge?: boolean
  /** 谨慎合并时，每门课合并前再问一次现在合不合适（编辑器里刷新途中才有了没保存的修改） */
  deferMerge?(): boolean
}

/** 已在运行时返回同一个 Promise（要重试提取失败的作业时，正在运行的这次也改为重试）。sync 参数仅供测试替换。 */
export function refreshAll(ctx: AppContext, sync: typeof syncCourse = syncCourse, opts: RefreshOptions = {}): Promise<SyncResult[]> {
  const retry = opts.retryFailedExtractions ?? true
  let p = inflight.get(ctx)
  if (!p) {
    retryingFailed.set(ctx, retry)
    cautious.set(ctx, !!opts.cautiousMerge)
    deferMerge.set(ctx, opts.deferMerge)
    p = runRefresh(ctx, sync).finally(() => {
      inflight.delete(ctx)
      for (const fn of doneListeners.get(ctx) ?? []) fn()
    })
    inflight.set(ctx, p)
  } else {
    if (retry) retryingFailed.set(ctx, true)
    if (!opts.cautiousMerge) {
      cautious.set(ctx, false)
      deferMerge.set(ctx, undefined)
    }
  }
  return p
}

/** 每次刷新结束（打开窗口时的、手动的、定时的，成功与否）都调用 fn；返回取消函数。定时自动刷新据此从这次刷新算起排下一次 */
export function onRefreshDone(ctx: AppContext, fn: () => void): () => void {
  const set = doneListeners.get(ctx) ?? new Set<() => void>()
  doneListeners.set(ctx, set)
  set.add(fn)
  return () => set.delete(fn)
}

function setRefreshState(ctx: AppContext, state: RefreshState): void {
  ctx.runtime.refresh = state
  ctx.emit({ type: 'refresh-state', state })
}

async function runRefresh(ctx: AppContext, sync: typeof syncCourse): Promise<SyncResult[]> {
  const courses = ctx.config.get().courses
  const lastAt = ctx.runtime.refresh.lastAt
  setRefreshState(ctx, { running: true, progress: { done: 0, total: courses.length }, lastAt })
  // 用 SSH 但还没测通过时顺便测一次，测通后界面就显示"已连接 GitHub"（不用等用户去设置里点测试）
  void verifySshInBackground(ctx)
  const results: SyncResult[] = []
  try {
    // 串行同步，避免同时打满网络
    for (const course of courses) {
      try {
        const careful = !!cautious.get(ctx)
        results.push(await sync(ctx, course.id, { cautiousMerge: careful, ...(careful && deferMerge.get(ctx) ? { deferMerge: deferMerge.get(ctx) } : {}) }))
      } catch (err) {
        results.push({ courseId: course.id, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) })
      }
      setRefreshState(ctx, { running: true, progress: { done: results.length, total: courses.length }, lastAt })
      ctx.emit({ type: 'assignments-changed' })
    }
    if (getDeepseekKey(ctx)) {
      // 上次失败的这次重试（定时刷新不重试，见 RefreshOptions：不能每隔一段时间就把失败的作业重新发给 AI）；正在运行的后台提取会在结束后再扫描一轮，带上刚同步进来的作业
      if (retryingFailed.get(ctx)) {
        extractionFailures(ctx).clear()
        estimateFailures(ctx).clear()
      }
      await scheduleExtraction(ctx)
      // 预计用时不算在刷新里（不让「刷新中」变长），在后台接着估
      scheduleEstimates(ctx).catch((err: unknown) => console.error('[refresh] AI 预计用时失败:', err))
    }
  } finally {
    const lastAt = ctx.now().toISOString()
    ctx.config.update((c) => {
      c.lastRefreshAt = lastAt
    })
    // 冲突单独在看板横幅里提示，不算同步失败
    const failed = results.filter((r) => !r.ok && !r.conflict).length
    // 带上每门课的结果：启动时的自动刷新没有调用方，渲染进程从这里拿到 notice / 冲突 / 失败
    const done: RefreshState = { running: false, lastAt, results }
    setRefreshState(ctx, failed ? { ...done, lastError: `${failed} 门课同步失败` } : done)
  }
  return results
}
