// 全局刷新：逐个同步课程，再为尚未提取的作业调用 DeepSeek
import type { RefreshState, SyncResult } from '@shared/types'
import { extractionFailures, scheduleExtraction } from './assignments'
import { getDeepseekKey, type AppContext } from './context'
import { errorDetail } from './errors'
import { verifySshInBackground } from './ssh'
import { syncCourse } from './sync'

const inflight = new WeakMap<AppContext, Promise<SyncResult[]>>()
const doneListeners = new WeakMap<AppContext, Set<() => void>>()

/** 已在运行时返回同一个 Promise。sync 参数仅供测试替换。 */
export function refreshAll(ctx: AppContext, sync: typeof syncCourse = syncCourse): Promise<SyncResult[]> {
  let p = inflight.get(ctx)
  if (!p) {
    p = runRefresh(ctx, sync).finally(() => {
      inflight.delete(ctx)
      for (const fn of doneListeners.get(ctx) ?? []) fn()
    })
    inflight.set(ctx, p)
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
        results.push(await sync(ctx, course.id))
      } catch (err) {
        results.push({ courseId: course.id, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) })
      }
      setRefreshState(ctx, { running: true, progress: { done: results.length, total: courses.length }, lastAt })
      ctx.emit({ type: 'assignments-changed' })
    }
    if (getDeepseekKey(ctx)) {
      // 上次失败的这次重试；正在运行的后台提取会在结束后再扫描一轮，带上刚同步进来的作业
      extractionFailures(ctx).clear()
      await scheduleExtraction(ctx)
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
