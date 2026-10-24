// 定时自动刷新的间隔（主进程按它排定时器，设置页按它列选项）

/** 可选的间隔（分钟）；0 = 关闭 */
export const AUTO_REFRESH_CHOICES: readonly number[] = [0, 15, 30, 60, 180]

/** 没设置过（或配置里的值不认识）时用的间隔 */
export const DEFAULT_AUTO_REFRESH_MINUTES = 30

/** 配置里存的值 → 实际用的间隔：不在可选值里的一律按默认值 */
export function normalizeAutoRefreshMinutes(value: unknown): number {
  return typeof value === 'number' && AUTO_REFRESH_CHOICES.includes(value) ? value : DEFAULT_AUTO_REFRESH_MINUTES
}
