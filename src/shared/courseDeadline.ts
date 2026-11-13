// 一门课的默认截止时间（#48）：README 里没写截止时间（AI、规则都没找到）的作业按这门课的规则算。主进程和界面共用。
// 规则和算出来的截止时间都按北京时间（UTC+8，1991 年以后没有夏令时，直接加 8 小时）：电脑在别的时区（如美国太平洋时间）时照样是北京的那一天、那个钟点。
import type { CourseDeadlineRule } from './types'
import { validTime, WEEKDAY_NAMES } from './manualAssignments'

/** 「发布后 N 天」的 N：1 到 60 天 */
export const RULE_DAYS_MIN = 1
export const RULE_DAYS_MAX = 60

const BEIJING_MS = 8 * 3600e3
const DAY_MS = 86_400_000

/** 合法的规则（主进程收到的、配置里读到的都过一遍：以后的版本写的别的规则也当没有）；只留认识的字段。不合法返回 null */
export function cleanRule(x: unknown): CourseDeadlineRule | null {
  if (!x || typeof x !== 'object') return null
  const r = x as Record<string, unknown>
  if (typeof r.time !== 'string' || !validTime(r.time)) return null
  if (r.kind === 'days' && typeof r.days === 'number' && Number.isInteger(r.days) && r.days >= RULE_DAYS_MIN && r.days <= RULE_DAYS_MAX)
    return { kind: 'days', days: r.days, time: r.time }
  if (r.kind === 'weekday' && typeof r.weekday === 'number' && Number.isInteger(r.weekday) && r.weekday >= 0 && r.weekday <= 6)
    return { kind: 'weekday', weekday: r.weekday, time: r.time }
  return null
}

export function sameRule(a: CourseDeadlineRule | null | undefined, b: CourseDeadlineRule | null | undefined): boolean {
  if (!a || !b) return !a && !b
  if (a.kind === 'days' && b.kind === 'days') return a.days === b.days && a.time === b.time
  if (a.kind === 'weekday' && b.kind === 'weekday') return a.weekday === b.weekday && a.time === b.time
  return false
}

/** 时刻 t 在北京是哪年哪月哪日（月份从 0 开始）、星期几、几点几分 */
function beijingParts(t: number): { y: number; mo: number; d: number; day: number; h: number; mi: number } {
  const w = new Date(t + BEIJING_MS)
  return { y: w.getUTCFullYear(), mo: w.getUTCMonth(), d: w.getUTCDate(), day: w.getUTCDay(), h: w.getUTCHours(), mi: w.getUTCMinutes() }
}

/** 北京的墙上时间 → 时刻（毫秒；日期超出的自动进位到下个月、下一年） */
function fromBeijing(y: number, mo: number, d: number, h: number, mi: number): number {
  return Date.UTC(y, mo, d, h, mi) - BEIJING_MS
}

/** 时刻 → 带 +08:00 的 ISO（和从 README 里读出来的截止时间一样的写法）：2026-10-22T08:20:00+08:00 */
function beijingIso(t: number): string {
  return new Date(t + BEIJING_MS).toISOString().replace(/\.\d{3}Z$/, '+08:00')
}

/**
 * 按规则算出的截止时间（带 +08:00 的 ISO）：days = 发布时间在北京是哪天，往后 days 天的 time；
 * weekday = 「下周X」：发布那一周（北京时间，周一到周日算一周）的下一周里星期 weekday 的 time（周二发布、规则下周三 → 下一周的周三，不是第二天；
 * 周日发布 → 三天后的周三，已经是下一周了）。发布时间不对返回 null
 */
export function ruleDeadline(rule: CourseDeadlineRule, publishedAt: string | Date): string | null {
  const t = new Date(publishedAt).getTime()
  if (!Number.isFinite(t)) return null
  const p = beijingParts(t)
  const [h, mi] = rule.time.split(':').map(Number)
  if (rule.kind === 'days') return beijingIso(fromBeijing(p.y, p.mo, p.d + rule.days, h, mi))
  // 周一是一周的第 0 天：发布那天是这一周的第几天、规则的星期几是一周的第几天
  const sinceMonday = (p.day + 6) % 7
  return beijingIso(fromBeijing(p.y, p.mo, p.d - sinceMonday + 7 + ((rule.weekday + 6) % 7), h, mi))
}

/** 这台电脑在 at 那时是不是北京时间（UTC+8） */
export function onBeijingTime(at: Date): boolean {
  return -at.getTimezoneOffset() === 480
}

/**
 * 「发布后 7 天 08:00」/「发布后的下周四 08:00」。传了 now、这台电脑这时不在北京时间时后面加「（北京时间）」（写的是北京的钟点）
 */
export function ruleLabel(rule: CourseDeadlineRule, now?: Date): string {
  const label = rule.kind === 'days' ? `发布后 ${rule.days} 天 ${rule.time}` : `发布后的下${WEEKDAY_NAMES[rule.weekday]} ${rule.time}`
  return now && !onBeijingTime(now) ? `${label}（北京时间）` : label
}

/**
 * 从一个作业的发布时间和给它选的截止时间推出规则（修改截止时间时「以后都按这个规则」）：钟点是选的时间在北京的钟点；
 * days = 两个时间在北京相差几天（要在 1 到 60 天之间，不然说明原因）；weekday = 选的那天在北京是星期几
 */
export function deriveRule(kind: CourseDeadlineRule['kind'], publishedAt: string, picked: string): { rule: CourseDeadlineRule } | { error: string } {
  const pub = new Date(publishedAt).getTime()
  const at = new Date(picked).getTime()
  if (!Number.isFinite(pub) || !Number.isFinite(at)) return { error: '不知道这个作业是什么时候发布的' }
  const p = beijingParts(pub)
  const k = beijingParts(at)
  const time = `${String(k.h).padStart(2, '0')}:${String(k.mi).padStart(2, '0')}`
  if (kind === 'weekday') return { rule: { kind: 'weekday', weekday: k.day, time } }
  const days = Math.round((Date.UTC(k.y, k.mo, k.d) - Date.UTC(p.y, p.mo, p.d)) / DAY_MS)
  if (days < RULE_DAYS_MIN) return { error: `选的截止时间要在发布那天（北京时间 ${p.mo + 1}月${p.d}日）之后，才能按「发布后几天」算` }
  if (days > RULE_DAYS_MAX) return { error: `离发布超过 ${RULE_DAYS_MAX} 天了，「发布后几天」最多 ${RULE_DAYS_MAX} 天` }
  return { rule: { kind: 'days', days, time } }
}
