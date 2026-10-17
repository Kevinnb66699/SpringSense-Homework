/**
 * 课程色：5 门课固定颜色，其它课程按代号哈希到 6 个备用色。
 * 返回 CSS 变量（定义在 theme/tokens.css），深浅色自动切换。
 */

const KNOWN = ['math1', 'phy1', 'csf', 'ail', 'aim'] as const
const EXTRA_COUNT = 6

/** Kevinnb66699__2026-PHY1 → PHY1；2026-CSF → CSF */
export function courseCode(courseId: string): string {
  const repo = courseId.includes('__') ? courseId.slice(courseId.lastIndexOf('__') + 2) : courseId
  return repo.replace(/^\d{4}-/, '')
}

function paletteKey(code: string): string {
  const k = code.toLowerCase()
  if ((KNOWN as readonly string[]).includes(k)) return k
  let h = 0
  for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `extra${(h % EXTRA_COUNT) + 1}`
}

export interface CourseColorVars {
  /** 实心标签底色（白字） */
  solid: string
  /** 浅底 */
  tint: string
  /** 浅底上的文字色 */
  text: string
}

export function courseColorVars(courseId: string): CourseColorVars {
  const key = paletteKey(courseCode(courseId))
  return {
    solid: `var(--ss-course-${key})`,
    tint: `var(--ss-course-${key}-tint)`,
    text: `var(--ss-course-${key}-text)`
  }
}
