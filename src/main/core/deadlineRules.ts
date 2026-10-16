// 没有 DeepSeek Key 时的兜底：用规则从 README 里识别截止时间、标题、提交要求。时间一律按北京时间（UTC+8）。
import type { ExtractInput, Extracted } from './extractor'

const BJ_OFFSET = 8 * 3600e3
const DAY = 24 * 3600e3

export interface BeijingParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  weekday: number // 1 = 周一 … 7 = 周日
}

export function beijingParts(date: Date): BeijingParts {
  const s = new Date(date.getTime() + BJ_OFFSET)
  return {
    year: s.getUTCFullYear(),
    month: s.getUTCMonth() + 1,
    day: s.getUTCDate(),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
    second: s.getUTCSeconds(),
    weekday: s.getUTCDay() || 7
  }
}

/** 北京时间的年月日时分 → Date；不存在的日期（如 2 月 30 日）返回 null */
export function beijingDate(year: number, month: number, day: number, hour = 23, minute = 59, second = 0): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second) - BJ_OFFSET)
  const p = beijingParts(date)
  return p.month === month && p.day === day ? date : null
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 2026-10-11T21:00:00+08:00 */
export function toBeijingIso(date: Date): string {
  const p = beijingParts(date)
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}+08:00`
}

const WEEKDAY: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }

const FULL_DATE = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/
const NUMERIC_DATE = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/
const MONTH_DAY = /(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/
const SLASH_DATE = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/
const WEEKDAY_DATE = /(本|这|下)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天])/
const CLOCK = /(?<!\d)([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)(?!\d)/
const CN_CLOCK = /(凌晨|早上|上午|中午|下午|傍晚|晚上|晚|早)\s*(\d{1,2})\s*[点时]\s*(半)?/
const EN_CLOCK = /(?<![\d:：])(\d{1,2})\s*([ap]\.?m\.?)(?![a-z])/i
/** 紧挨在时刻前面的时段（"晚上 9:00"） */
const PERIOD_BEFORE = /(凌晨|早上|上午|中午|下午|傍晚|晚上|晚|早)\s*$/
/** 紧跟在时刻后面的 am / pm（"9:00 pm"） */
const AMPM_AFTER = /^\s*([ap]\.?m\.?)(?![a-z])/i

const STRONG_LINE = /截止|deadline|\bdue\b/i
const CLAUSE_SEP = ['，', ',', '；', ';', '。', '|']
const WEAK_LINE = /提交/

/** 按时段换算成 24 小时制：下午/傍晚/晚上/pm 的 1–11 点加 12；中午 1–5 点加 12；凌晨/am 12 点 = 当天 0 点；晚上 12 点 = 当天 23:59 */
function withPeriod(hour: number, minute: number, period: string | undefined): { hour: number; minute: number } | null {
  const raw = period?.toLowerCase().replace(/\./g, '')
  const p = raw === '晚' ? '晚上' : raw === '早' ? '早上' : raw
  if (p === '晚上' && hour === 12) return { hour: 23, minute: 59 }
  if ((p === '凌晨' || p === 'am') && hour === 12) hour = 0
  else if ((p === '下午' || p === '傍晚' || p === '晚上' || p === 'pm') && hour < 12) hour += 12
  else if (p === '中午' && hour < 6) hour += 12
  return hour <= 23 ? { hour, minute } : null
}

/** 日期后面紧跟的时刻（"（星期二）21:00"、"晚上 9 点"、"晚上 9:00"、"9pm"）；没有返回 null */
function timeAfter(text: string): { hour: number; minute: number } | null {
  const near = text.slice(0, 20)
  const m = CLOCK.exec(near)
  if (m) {
    const period = PERIOD_BEFORE.exec(near.slice(0, m.index))?.[1] ?? AMPM_AFTER.exec(near.slice(m.index + m[0].length))?.[1]
    return withPeriod(Number(m[1]), Number(m[2]), period)
  }
  const c = CN_CLOCK.exec(near)
  if (c) return withPeriod(Number(c[2]), c[3] ? 30 : 0, c[1])
  const e = EN_CLOCK.exec(near)
  if (e) return withPeriod(Number(e[1]), 0, e[2])
  return null
}

/** 缺年份：取 base 当年，若比 base 早 30 天以上则算明年 */
function withInferredYear(base: Date, month: number, day: number, hour: number, minute: number): Date | null {
  const year = beijingParts(base).year
  const date = beijingDate(year, month, day, hour, minute)
  if (date && date.getTime() < base.getTime() - 30 * DAY) return beijingDate(year + 1, month, day, hour, minute)
  return date
}

/** 相对星期：本周 / 下周 / 无前缀（base 之后最近的一个）；一周从周一开始 */
function weekdayDate(base: Date, prefix: string | undefined, weekday: number, hour: number, minute: number): Date | null {
  const p = beijingParts(base)
  const sameDay = beijingDate(p.year, p.month, p.day, hour, minute)
  if (!sameDay) return null
  let t = sameDay.getTime() + (weekday - p.weekday) * DAY
  if (prefix === '下') t += 7 * DAY
  else if (!prefix && t <= base.getTime()) t += 7 * DAY
  return new Date(t)
}

/** 在一行里按"越具体越优先"的顺序找日期 */
function dateInLine(line: string, base: Date): Date | null {
  const at = (m: RegExpExecArray): { hour: number; minute: number } => timeAfter(line.slice(m.index + m[0].length)) ?? { hour: 23, minute: 59 }
  let m = FULL_DATE.exec(line) ?? NUMERIC_DATE.exec(line)
  if (m) {
    const t = at(m)
    const d = beijingDate(Number(m[1]), Number(m[2]), Number(m[3]), t.hour, t.minute)
    if (d) return d
  }
  m = MONTH_DAY.exec(line) ?? SLASH_DATE.exec(line)
  if (m) {
    const t = at(m)
    const d = withInferredYear(base, Number(m[1]), Number(m[2]), t.hour, t.minute)
    if (d) return d
  }
  m = WEEKDAY_DATE.exec(line)
  if (m) {
    const t = at(m)
    return weekdayDate(base, m[1] === '这' ? '本' : m[1], WEEKDAY[m[2]], t.hour, t.minute)
  }
  return null
}

function cleanLine(line: string): string {
  return line
    .replace(/\*\*/g, '')
    .replace(/^\s*(?:[-*+]|\d+[.)、]|#+)\s*/, '')
    .trim()
    .slice(0, 100)
}

/**
 * 只在含"截止 / deadline / due / 提交"的行里找日期（先找明确写截止的行），不在全文乱抓。
 * 同一行先找关键字后面的日期（"发布：10月9日；截止：10月16日"），没有再看整行。
 */
function findDeadline(readme: string, base: Date): { deadline: string; text: string; line: string } | null {
  const lines = readme.split(/\r?\n/)
  for (const re of [STRONG_LINE, WEAK_LINE]) {
    for (const line of lines) {
      const k = re.exec(line)
      if (!k) continue
      // 先看关键字所在的分句（"发布：10月9日，截止：10月16日"、"10月11日 21:00 截止"），再看关键字之后，最后整行
      const start = Math.max(...CLAUSE_SEP.map((s) => line.lastIndexOf(s, k.index))) + 1
      const ends = CLAUSE_SEP.map((s) => line.indexOf(s, k.index)).filter((i) => i >= 0)
      const clause = line.slice(start, ends.length ? Math.min(...ends) : undefined)
      const d = dateInLine(clause, base) ?? dateInLine(line.slice(k.index), base) ?? dateInLine(line, base)
      if (d) return { deadline: toBeijingIso(d), text: cleanLine(line), line }
    }
  }
  return null
}

/**
 * README 里写截止时间的那一行（去掉首尾空白）：规则能从中识别出日期的行，没有则取第一行含"截止 / deadline / due"的；都没有为 null。
 * 用来找老师写下截止时间的提交，作为相对日期的基准（之后改 README 别处不影响）。哪一行与基准无关，这里随便给一个基准。
 */
export function deadlineLine(readme: string): string | null {
  const line = findDeadline(readme, new Date())?.line ?? readme.split(/\r?\n/).find((l) => STRONG_LINE.test(l))
  return line?.trim() || null
}

const NON_ASSIGNMENT_DIR = /^(code|src|data|assets|resources|docs|slides|lib|utils)$/i
const ASSIGNMENT_DIR = /assign|homework|hw|project|lab|exam|quiz|test|作业|实验|练习|考试/i
const ASSIGNMENT_README = /作业|截止|提交|deadline/i
/** 名字明确是作业的文件夹（assignment-1、Project-2、hw3、intro_exam、final-exam、quiz、作业 4、第三次作业…）；exam/quiz 只在整个名字或结尾（examples、Exam-Review-Slides 不算）；中文须是整个名字（实验数据 不算） */
const CLEARLY_ASSIGNMENT_DIR =
  /^(?:assignment|assign|homework|hw|project|lab|quiz|exam)[-_ ]?\d+$|^(?:exam|quiz)$|[-_ ](?:exam|quiz)(?:[-_ ]?\d+)?$|^(?:第\s*[\d一二三四五六七八九十]+\s*次\s*)?(?:作业|实验|练习|考试)\s*[-_ ]?\s*[\d一二三四五六七八九十]*$/i

/** 文件夹名明确是作业时，不让 AI 的判断把它藏起来（如只讲环境配置的 assignment-1） */
export function looksLikeAssignmentDir(dir: string): boolean {
  return CLEARLY_ASSIGNMENT_DIR.test(dir)
}
const TITLE_PREFIX = /^(?:assignment|homework|hw|project|lab|exam|quiz|作业|实验|练习|第\s*\d+\s*次作业)\s*[-_ ]?\s*\d*\s*[:：\-—–]\s*/i
const LIST_ITEM = /^\s*(?:[-*+]\s+|\d+[.)、]\s*)(.+)$/

function titleOf(readme: string | null, dir: string): string {
  const h = readme ? /^#\s+(.+)$/m.exec(readme) : null
  const heading = h ? h[1].replace(/\*\*|`/g, '').replace(/\s+#+\s*$/, '').trim() : ''
  return heading.replace(TITLE_PREFIX, '').trim() || heading || dir
}

function requirementsOf(readme: string | null): string[] {
  if (!readme) return []
  const out: string[] = []
  for (const line of readme.split(/\r?\n/)) {
    const m = LIST_ITEM.exec(line)
    if (!m || !/提交|命名|格式/.test(m[1]) || STRONG_LINE.test(m[1])) continue
    const text = m[1].replace(/\*\*/g, '').trim()
    if (text) out.push(text)
    if (out.length >= 5) break
  }
  return out
}

/** 相对日期的基准：截止时间写入时间 → 文件夹发布时间 → 当前时间 */
function relativeBase(input: ExtractInput): Date {
  for (const iso of [input.deadlineWrittenAt, input.publishedAt]) {
    const d = iso ? new Date(iso) : null
    if (d && !Number.isNaN(d.getTime())) return d
  }
  return new Date(input.now)
}

export function extractByRules(input: ExtractInput): Extracted {
  const base = relativeBase(input)
  const found = input.readme ? findDeadline(input.readme, base) : null
  const isAssignment = NON_ASSIGNMENT_DIR.test(input.dir)
    ? false
    : ASSIGNMENT_DIR.test(input.dir) || (!!input.readme && ASSIGNMENT_README.test(input.readme))
  return {
    isAssignment,
    title: titleOf(input.readme, input.dir),
    summary: null,
    requirements: requirementsOf(input.readme),
    deadline: found?.deadline ?? null,
    deadlineText: found?.text ?? null,
    source: 'regex'
  }
}
