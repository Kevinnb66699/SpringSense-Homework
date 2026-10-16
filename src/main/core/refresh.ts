// 全局刷新：逐个同步课程，再为尚未提取的作业调用 DeepSeek
import type { RefreshState, SyncResult } from '@shared/types'
import { extractionFailures, scanCourse, type ScannedAssignment } from './assignments'
import { getDeepseekKey, type AppContext } from './context'
import { errorDetail } from './errors'
import { extractAssignment } from './extractor'
import { syncCourse } from './sync'

const EXTRACT_CONCURRENCY = 3
const EMIT_INTERVAL_MS = 500

const inflight = new WeakMap<AppContext, Promise<SyncResult[]>>()

/** 已在运行时返回同一个 Promise。sync 参数仅供测试替换。 */
export function refreshAll(ctx: AppContext, sync: typeof syncCourse = syncCourse): Promise<SyncResult[]> {
  let p = inflight.get(ctx)
  if (!p) {
    p = runRefresh(ctx, sync).finally(() => inflight.delete(ctx))
    inflight.set(ctx, p)
  }
  return p
}

function setRefreshState(ctx: AppContext, state: RefreshState): void {
  ctx.runtime.refresh = state
  ctx.emit({ type: 'refresh-state', state })
}

async function runRefresh(ctx: AppContext, sync: typeof syncCourse): Promise<SyncResult[]> {
  setRefreshState(ctx, { running: true, lastAt: ctx.runtime.refresh.lastAt })
  const results: SyncResult[] = []
  try {
    // 串行同步，避免同时打满网络
    for (const course of ctx.config.get().courses) {
      try {
        results.push(await sync(ctx, course.id))
      } catch (err) {
        results.push({ courseId: course.id, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) })
      }
      ctx.emit({ type: 'assignments-changed' })
    }
    if (getDeepseekKey(ctx)) await extractPending(ctx)
  } finally {
    const lastAt = ctx.now().toISOString()
    ctx.config.update((c) => {
      c.lastRefreshAt = lastAt
    })
    // 冲突单独在看板横幅里提示，不算同步失败
    const failed = results.filter((r) => !r.ok && !r.conflict).length
    setRefreshState(ctx, failed ? { running: false, lastAt, lastError: `${failed} 门课同步失败` } : { running: false, lastAt })
  }
  return results
}

/** 对所有 extraction === 'pending' 的作业（含隐藏的）并发提取；失败记入 extractionFailures */
async function extractPending(ctx: AppContext): Promise<void> {
  const failures = extractionFailures(ctx)
  failures.clear()
  const pending: ScannedAssignment[] = []
  for (const course of ctx.config.get().courses) {
    try {
      pending.push(...(await scanCourse(ctx, course)).filter((s) => s.info.extraction === 'pending'))
    } catch (err) {
      console.error(`[refresh] 扫描 ${course.id} 失败:`, err)
    }
  }
  const notify = throttle(() => ctx.emit({ type: 'assignments-changed' }), EMIT_INTERVAL_MS)
  await runLimited(pending, EXTRACT_CONCURRENCY, async (s) => {
    try {
      await extractAssignment(ctx, s.input)
    } catch (err) {
      failures.set(s.info.key, err instanceof Error ? err.message : String(err))
    }
    notify.call()
  })
  notify.flush()
}

async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/** 最多每 ms 毫秒执行一次，期间的调用合并到末尾执行；flush 立即执行尚未执行的那次 */
function throttle(fn: () => void, ms: number): { call(): void; flush(): void } {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const fire = (): void => {
    timer = null
    last = Date.now()
    fn()
  }
  return {
    call() {
      if (timer) return
      const wait = last + ms - Date.now()
      if (wait <= 0) fire()
      else timer = setTimeout(fire, wait)
    },
    flush() {
      if (!timer) return
      clearTimeout(timer)
      fire()
    }
  }
}
