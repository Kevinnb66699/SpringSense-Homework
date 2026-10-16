import dayjs from 'dayjs'

export type Urgency = 'none' | 'normal' | 'soon' | 'urgent' | 'overdue'

/** >3 天 normal；1–3 天 soon；<24 小时 urgent；已过 overdue；无截止时间 none */
export function urgencyOf(deadline: string | null, now = new Date()): Urgency {
  if (!deadline) return 'none'
  const ms = new Date(deadline).getTime() - now.getTime()
  if (ms < 0) return 'overdue'
  if (ms < 24 * 3600e3) return 'urgent'
  if (ms < 3 * 24 * 3600e3) return 'soon'
  return 'normal'
}

/** 10月18日 周日 21:00（不同年份时带年份） */
export function formatDeadline(deadline: string, now = new Date()): string {
  const d = dayjs(deadline)
  return d.format(d.year() === now.getFullYear() ? 'M月D日 ddd HH:mm' : 'YYYY年M月D日 ddd HH:mm')
}

/** 本机不在北京时间（UTC+8）时，返回"北京时间 10月18日 21:00"作为补充说明（课程截止时间以北京时间为准）；否则 null */
export function beijingHint(deadline: string): string | null {
  const d = new Date(deadline)
  if (-d.getTimezoneOffset() === 480) return null
  const bj = new Date(d.getTime() + 480 * 60e3)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `北京时间 ${bj.getUTCMonth() + 1}月${bj.getUTCDate()}日 ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`
}

/** 还剩 2 天 5 小时 / 还剩 3 小时 12 分 / 已截止 3 天 */
export function formatCountdown(deadline: string, now = new Date()): string {
  const ms = new Date(deadline).getTime() - now.getTime()
  const abs = Math.abs(ms)
  const days = Math.floor(abs / 86400e3)
  const hours = Math.floor((abs % 86400e3) / 3600e3)
  const mins = Math.floor((abs % 3600e3) / 60e3)
  if (ms < 0) return days > 0 ? `已截止 ${days} 天` : hours > 0 ? `已截止 ${hours} 小时` : '刚刚截止'
  if (days > 0) return `还剩 ${days} 天 ${hours} 小时`
  if (hours > 0) return `还剩 ${hours} 小时 ${mins} 分`
  return `还剩 ${mins} 分钟`
}

/** 10:32 / 昨天 10:32 / 10月12日 20:41 */
export function formatShortTime(iso: string, now = new Date()): string {
  const d = dayjs(iso)
  if (d.isSame(now, 'day')) return d.format('HH:mm')
  if (d.isSame(dayjs(now).subtract(1, 'day'), 'day')) return `昨天 ${d.format('HH:mm')}`
  return d.format(d.year() === now.getFullYear() ? 'M月D日 HH:mm' : 'YYYY年M月D日 HH:mm')
}
