// 截止提醒和备忘：主进程和界面共用的常量

/** 设置里可以选的提前量（分钟）：3 天、1 天、6 小时、2 小时、30 分钟 */
export const REMINDER_LEAD_OPTIONS = [4320, 1440, 360, 120, 30]
/** 没设置过时：提前 1 天和 2 小时 */
export const DEFAULT_REMINDER_LEADS = [1440, 120]

/** 备忘最多多少字 */
export const MEMO_MAX_LENGTH = 500

/** 提前 1 天 / 提前 6 小时 / 提前 30 分钟 */
export function leadLabel(minutes: number): string {
  if (minutes % 1440 === 0) return `提前 ${minutes / 1440} 天`
  if (minutes % 60 === 0) return `提前 ${minutes / 60} 小时`
  return `提前 ${minutes} 分钟`
}
