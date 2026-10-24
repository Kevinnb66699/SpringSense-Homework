// 作业用时：你自己填的预计用时、在应用里实际花的时间。单独存在 userData/assignment-time.json，不放进 config.json：
// 实际用时大约每分钟写一次，不必每次重写整份配置；热更新退回的旧版本也完全不碰这个文件。
// 实际用时 = 打开着这份作业的工作区、窗口在前台、并且一直有操作（按键、点击、滚动、移动鼠标）的时间，
// 两次操作隔了超过 5 分钟的那段不算（见渲染进程的 lib/activeTime.ts）；渲染进程每分钟把攒下的时间报上来。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppContext } from './context'
import { UserError } from './errors'

export interface TimeRecord {
  /** 你自己填的预计用时（分钟） */
  estimateMinutes?: number
  /** 实际花的时间（毫秒） */
  spentMs?: number
}

/** 一次最多算 10 分钟：渲染进程每分钟报一次，多出来的只可能是时钟跳变之类的意外 */
export const MAX_TIME_CHUNK_MS = 10 * 60e3
/** 自己填的预计用时最多 500 小时 */
const MAX_ESTIMATE_MINUTES = 500 * 60

const stores = new WeakMap<AppContext, Record<string, TimeRecord>>()

function storeFile(ctx: AppContext): string {
  return join(ctx.paths.userData, 'assignment-time.json')
}

const validNumber = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max

/** 读出来的每一项都校验一遍：手动改坏的文件不影响看板 */
function load(ctx: AppContext): Record<string, TimeRecord> {
  let items = stores.get(ctx)
  if (items) return items
  items = {}
  try {
    const raw = JSON.parse(readFileSync(storeFile(ctx), 'utf8')) as { items?: unknown }
    if (raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
      for (const [key, r] of Object.entries(raw.items as Record<string, Record<string, unknown>>)) {
        if (!r || typeof r !== 'object') continue
        const rec: TimeRecord = {}
        if (validNumber(r.estimateMinutes, MAX_ESTIMATE_MINUTES) && r.estimateMinutes >= 1) rec.estimateMinutes = r.estimateMinutes
        if (validNumber(r.spentMs, Number.MAX_SAFE_INTEGER)) rec.spentMs = r.spentMs
        if (Object.keys(rec).length) items[key] = rec
      }
    }
  } catch {
    // 还没有这个文件，或文件坏了：从空的开始
  }
  stores.set(ctx, items)
  return items
}

/** 先写文件，写成功了才换掉内存里的：写失败时（磁盘满了、没有权限）内存里还是旧的，渲染进程下次重报不会算两遍 */
function save(ctx: AppContext, items: Record<string, TimeRecord>): void {
  mkdirSync(ctx.paths.userData, { recursive: true })
  const file = storeFile(ctx)
  writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, items }), 'utf8')
  renameSync(`${file}.tmp`, file)
  stores.set(ctx, items)
}

/** key = `${courseId}/${dir}` */
export function timeRecord(ctx: AppContext, key: string): TimeRecord {
  return load(ctx)[key] ?? {}
}

/** key 必须是已添加课程的顶层文件夹 */
function requireAssignmentKey(ctx: AppContext, key: string): void {
  const slash = typeof key === 'string' ? key.indexOf('/') : -1
  const dir = slash > 0 ? key.slice(slash + 1) : ''
  if (!dir || dir.includes('/') || !ctx.config.course(key.slice(0, slash))) throw new UserError('找不到该作业')
}

/** 累加实际用时（一次最多 MAX_TIME_CHUNK_MS），返回累计的毫秒数 */
export function addSpentTime(ctx: AppContext, key: string, ms: number): number {
  requireAssignmentKey(ctx, key)
  const items = load(ctx)
  const add = typeof ms === 'number' && Number.isFinite(ms) ? Math.round(Math.min(Math.max(ms, 0), MAX_TIME_CHUNK_MS)) : 0
  const total = (items[key]?.spentMs ?? 0) + add
  if (!add) return total
  save(ctx, { ...items, [key]: { ...items[key], spentMs: total } })
  return total
}

/** 你自己的预计用时（分钟，取整）；null = 清除 */
export function setEstimateMinutes(ctx: AppContext, key: string, minutes: number | null): void {
  requireAssignmentKey(ctx, key)
  if (minutes !== null && !(typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 1 && minutes <= MAX_ESTIMATE_MINUTES))
    throw new UserError('预计用时要在 1 分钟到 500 小时之间')
  const items = { ...load(ctx) }
  const rec: TimeRecord = { ...items[key] }
  if (minutes === null) delete rec.estimateMinutes
  else rec.estimateMinutes = Math.round(minutes)
  if (Object.keys(rec).length) items[key] = rec
  else delete items[key]
  save(ctx, items)
}
