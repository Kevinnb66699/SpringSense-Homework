import dayjs from 'dayjs'
import type { AssignmentInfo } from './types'

// 与程序 src/renderer/src/lib/time.ts 相同的规则；接入时可以直接改用那边的函数。
// 依赖 dayjs 的 zh-cn 语言包（程序在 main.tsx 里已设置 dayjs.locale('zh-cn')）。

export type Urgency = 'none' | 'normal' | 'soon' | 'urgent' | 'overdue'

/** >3 天 normal；1–3 天 soon；<24 小时 urgent；已过 overdue；无截止时间 none */
export function urgencyOf(deadline: string | null, now: Date): Urgency {
  if (!deadline) return 'none'
  const ms = new Date(deadline).getTime() - now.getTime()
  if (ms < 0) return 'overdue'
  if (ms < 24 * 3600e3) return 'urgent'
  if (ms < 3 * 24 * 3600e3) return 'soon'
  return 'normal'
}

/** 今天 23:59 / 10月18日 周日 21:00（不同年份时带年份） */
export function formatDeadline(deadline: string, now: Date): string {
  const d = dayjs(deadline)
  if (d.isSame(now, 'day')) return `今天 ${d.format('HH:mm')}`
  return d.format(d.year() === now.getFullYear() ? 'M月D日 ddd HH:mm' : 'YYYY年M月D日 ddd HH:mm')
}

/** 顶栏里的短写法：今天 23:59 / 周六 21:00（一周内）/ 10月20日 21:00 */
export function formatDeadlineShort(deadline: string, now: Date): string {
  const d = dayjs(deadline)
  if (d.isSame(now, 'day')) return `今天 ${d.format('HH:mm')}`
  const days = d.startOf('day').diff(dayjs(now).startOf('day'), 'day')
  if (days > 0 && days < 7) return d.format('ddd HH:mm')
  return d.format(d.year() === now.getFullYear() ? 'M月D日 HH:mm' : 'YYYY年M月D日 HH:mm')
}

/** 还剩 2 天 5 小时 / 还剩 3 小时 12 分 / 已截止 3 天 */
export function formatCountdown(deadline: string, now: Date): string {
  const ms = new Date(deadline).getTime() - now.getTime()
  const abs = Math.abs(ms)
  const days = Math.floor(abs / 86400e3)
  const hours = Math.floor((abs % 86400e3) / 3600e3)
  const mins = Math.floor((abs % 3600e3) / 60e3)
  if (ms < 0) return days > 0 ? `已截止 ${days} 天` : hours > 0 ? `已截止 ${hours} 小时` : '刚刚截止'
  if (days > 0) return hours > 0 ? `还剩 ${days} 天 ${hours} 小时` : `还剩 ${days} 天`
  if (hours > 0) return `还剩 ${hours} 小时 ${mins} 分`
  return `还剩 ${mins} 分钟`
}

/** 10:32 / 昨天 10:32 / 10月12日 20:41 */
export function formatShortTime(iso: string, now: Date): string {
  const d = dayjs(iso)
  if (d.isSame(now, 'day')) return d.format('HH:mm')
  if (d.isSame(dayjs(now).subtract(1, 'day'), 'day')) return `昨天 ${d.format('HH:mm')}`
  return d.format(d.year() === now.getFullYear() ? 'M月D日 HH:mm' : 'YYYY年M月D日 HH:mm')
}

/** 卡片上的短写法「北京 10/18 21:00」（本机不在北京时间时）；否则 null */
export function beijingHintShort(deadline: string): string | null {
  const d = new Date(deadline)
  if (-d.getTimezoneOffset() === 480) return null
  const bj = new Date(d.getTime() + 480 * 60e3)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `北京 ${bj.getUTCMonth() + 1}/${bj.getUTCDate()} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`
}

/** 「10月17日 周六 13:00」，本机不在北京时间时后面补「（北京 10/18 05:00）」（默认截止时间的预览、说明里用） */
export function withBeijing(iso: string, now: Date): string {
  const hint = beijingHintShort(iso)
  return hint ? `${formatDeadline(iso, now)}（${hint}）` : formatDeadline(iso, now)
}

/** 本机不在北京时间（UTC+8）时，补一句「北京时间 10月18日 21:00」；否则 null */
export function beijingHint(deadline: string): string | null {
  const d = new Date(deadline)
  if (-d.getTimezoneOffset() === 480) return null
  const bj = new Date(d.getTime() + 480 * 60e3)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `北京时间 ${bj.getUTCMonth() + 1}月${bj.getUTCDate()}日 ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`
}

/** 预计用时：45 分钟 / 1.5 小时 / 2 小时。approx（AI 的估计）时取整到 5 分钟、半小时；自己填的保留一位小数 */
export function formatDuration(minutes: number, approx = false): string {
  const m = approx && minutes < 60 ? Math.max(5, Math.round(minutes / 5) * 5) : minutes
  if (m < 60) return `${Math.round(m)} 分钟`
  return `${approx ? Math.round(m / 30) / 2 : Math.round(m / 6) / 10} 小时`
}

/** 已花的时间：12 分钟 / 1 小时 20 分钟 / 3 小时；不到 1 分钟为 null */
export function formatSpent(ms: number): string | null {
  const total = Math.floor(ms / 60e3)
  if (total < 1) return null
  const h = Math.floor(total / 60)
  const m = total % 60
  return h ? (m ? `${h} 小时 ${m} 分钟` : `${h} 小时`) : `${m} 分钟`
}

/** 卡片上的用时一行：「预计约 2 小时 · 已花 45 分钟」；都没有为 null */
export function timeSummary(time: AssignmentInfo['time']): string | null {
  const est = time.manualMinutes !== null ? `预计 ${formatDuration(time.manualMinutes)}（你的估计）` : time.aiMinutes !== null ? `预计约 ${formatDuration(time.aiMinutes, true)}` : null
  const spent = formatSpent(time.spentMs)
  const parts = [est, spent && `已花 ${spent}`].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/** 拼接 className，忽略假值 */
export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}

/** assignment-03/assets/图.png → { dir: 'assets/', name: '图.png' }（先去掉作业文件夹前缀） */
export function splitPath(path: string, stripDir?: string): { dir: string; name: string } {
  const p = stripDir && path.startsWith(stripDir + '/') ? path.slice(stripDir.length + 1) : path
  const i = p.lastIndexOf('/')
  return i < 0 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) }
}
