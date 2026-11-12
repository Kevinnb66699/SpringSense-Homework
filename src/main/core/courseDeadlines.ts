// 每门课的默认截止时间（#48）：存在 config.courseDeadlines（key = Course.id）。扫描作业时 README 里没找到截止时间的按它算（assignments.ts 的 scanCourse）
import { cleanRule, RULE_DAYS_MAX, RULE_DAYS_MIN, sameRule } from '@shared/courseDeadline'
import type { CourseDeadlineRule } from '@shared/types'
import { requireCourse, type AppContext } from './context'
import { UserError } from './errors'

/** 这门课的默认截止时间；没设、配置里的认不出（以后的版本写的别的规则）为 null */
export function courseDeadlineRule(ctx: AppContext, courseId: string): CourseDeadlineRule | null {
  return cleanRule(ctx.config.get().courseDeadlines?.[courseId])
}

/** 设置（null = 不要默认截止时间）；改了就通知作业有变化（看板上的卡片马上跟着变） */
export function setCourseDeadlineRule(ctx: AppContext, courseId: string, rule: unknown): CourseDeadlineRule | null {
  requireCourse(ctx, courseId)
  const clean = rule === null ? null : cleanRule(rule)
  if (rule !== null && !clean) throw new UserError(`默认截止时间不对：要是「发布后 ${RULE_DAYS_MIN}–${RULE_DAYS_MAX} 天」或「发布后的下一个星期几」，时间是 HH:MM`)
  if (sameRule(clean, courseDeadlineRule(ctx, courseId))) return clean
  ctx.config.update((c) => {
    const all = { ...c.courseDeadlines }
    if (clean) all[courseId] = clean
    else delete all[courseId]
    if (Object.keys(all).length) c.courseDeadlines = all
    else delete c.courseDeadlines
  })
  ctx.emit({ type: 'assignments-changed' })
  return clean
}
