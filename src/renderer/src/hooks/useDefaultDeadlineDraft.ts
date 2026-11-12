import { useState } from 'react'
import dayjs, { type Dayjs } from 'dayjs'
import { cleanRule, ruleDeadline, sameRule } from '@shared/courseDeadline'
import type { AssignmentInfo, CourseDeadlineRule } from '@shared/types'

export type DefaultDeadlineKind = 'off' | CourseDeadlineRule['kind']

/** 新设规则时的默认：发布后 7 天 08:00（2026-CSF 老师写过的两个都是这样） */
const DEFAULT_DAYS = 7
const DEFAULT_TIME = '08:00'

export interface DefaultDeadlineDraft {
  kind: DefaultDeadlineKind
  setKind(k: DefaultDeadlineKind): void
  days: number | null
  setDays(n: number | null): void
  /** 「下一个星期几」：0 = 周日；还没选为 null */
  weekday: number | null
  setWeekday(d: number): void
  /** 钟点（北京时间；只用时和分） */
  time: Dayjs
  setTime(t: Dayjs): void
  /** 现在填的规则；不设、还没填完为 null */
  rule: CourseDeadlineRule | null
  /** 填完了（不设也算） */
  valid: boolean
  /** 和原来的不一样 */
  changed: boolean
  /** 按现在的规则，这门课最新的作业是什么时候截止（带 +08:00 的 ISO）；没有规则、没有作业为 null */
  preview: string | null
}

/** 这门课最新发布的作业（没隐藏的、课程库里的，不算手动作业的文件夹）：编辑课程时预览默认截止时间用 */
export function newestAssignment(items: AssignmentInfo[], courseId: string): AssignmentInfo | null {
  let newest: AssignmentInfo | null = null
  for (const a of items)
    if (a.courseId === courseId && !a.hidden && !a.manualId && a.publishedAt && (!newest || Date.parse(a.publishedAt) > Date.parse(newest.publishedAt!))) newest = a
  return newest
}

/** 编辑课程里「默认截止时间」的状态（逻辑部分；样子在 DefaultDeadlineField）：不设 / 发布后 N 天 HH:MM / 发布后的下一个周X HH:MM，都是北京时间 */
export function useDefaultDeadlineDraft(initial: CourseDeadlineRule | null, newest: AssignmentInfo | null): DefaultDeadlineDraft {
  // 打开时的规则：和它比改没改（之后课程状态刷新了也不变）
  const [base] = useState(initial)
  const [kind, setKind] = useState<DefaultDeadlineKind>(initial?.kind ?? 'off')
  const [days, setDays] = useState<number | null>(initial?.kind === 'days' ? initial.days : DEFAULT_DAYS)
  const [weekday, setWeekday] = useState<number | null>(initial?.kind === 'weekday' ? initial.weekday : null)
  const [time, setTime] = useState<Dayjs>(dayjs(`2000-01-01T${initial?.time ?? DEFAULT_TIME}`))
  const hhmm = time.format('HH:mm')
  const rule = kind === 'days' ? cleanRule({ kind, days, time: hhmm }) : kind === 'weekday' ? cleanRule({ kind, weekday, time: hhmm }) : null
  const valid = kind === 'off' || !!rule
  return {
    kind,
    setKind,
    days,
    setDays,
    weekday,
    setWeekday,
    time,
    setTime,
    rule,
    valid,
    changed: valid && !sameRule(rule, base),
    preview: rule && newest?.publishedAt ? ruleDeadline(rule, newest.publishedAt) : null
  }
}
