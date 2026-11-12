import { useState } from 'react'
import dayjs, { type Dayjs } from 'dayjs'
import { deriveRule, ruleDeadline, sameRule } from '@shared/courseDeadline'
import type { AssignmentInfo, CourseDeadlineRule } from '@shared/types'

/** 把选中的时刻表示成北京时间 ISO：2026-10-18T21:00:00+08:00 */
export function toBeijingIso(d: Dayjs): string {
  const ms = d.second(0).millisecond(0).valueOf() + 8 * 3600e3
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+08:00')
}

/** 保存的内容：这个作业的截止时间（null = 没有截止时间）；rule：同时设成这门课的默认截止时间 */
export interface DeadlineResult {
  deadline: string | null
  rule?: CourseDeadlineRule
}

export interface DeadlineDraft {
  value: Dayjs | null
  setValue(v: Dayjs | null): void
  /** 「这个作业没有截止时间」（不按 README、也不按课程默认） */
  none: boolean
  setNone(v: boolean): void
  /** 这门课有课程库、知道这个作业的发布时间：可以「以后这门课没写截止时间的作业都按这个规则」 */
  canOffer: boolean
  ruleOn: boolean
  setRuleOn(v: boolean): void
  ruleKind: CourseDeadlineRule['kind']
  setRuleKind(k: CourseDeadlineRule['kind']): void
  /** 选的时间推出来的规则（推不出来时是原因）；没选时间、不要规则时为 null */
  derived: { rule: CourseDeadlineRule } | { error: string } | null
  /** 按推出来的规则这个作业该是什么时候（「下一个周X」时可能和选的不一样）；一样为 null */
  ruleGives: string | null
  /** 推出来的和这门课现在的默认一样 */
  sameAsCourse: boolean
  /** 能保存 */
  ready: boolean
  result(): DeadlineResult | null
}

/**
 * 修改截止时间弹窗的状态（逻辑部分；样子在 DeadlineModal）：选一个时间，或者「这个作业没有截止时间」；
 * 选了时间可以顺便设成这门课的默认截止时间——按这个作业的发布时间推出「发布后 N 天 HH:MM」（默认）或「发布后的下一个周X HH:MM」，都是北京时间。
 * courseRepo：这门课有课程库（没有时用不了默认截止时间：没有老师发布的时间）
 */
export function useDeadlineDraft(item: AssignmentInfo, courseRule: CourseDeadlineRule | null, courseRepo: boolean): DeadlineDraft {
  const [value, setValue] = useState<Dayjs | null>(item.deadline ? dayjs(item.deadline) : null)
  const [none, setNone] = useState(item.deadlineSource === 'manual' && !item.deadline)
  const [ruleOn, setRuleOn] = useState(false)
  const [ruleKind, setRuleKind] = useState<CourseDeadlineRule['kind']>('days')
  const canOffer = courseRepo && !!item.publishedAt
  const picked = value ? toBeijingIso(value) : null
  const wantsRule = canOffer && ruleOn && !none
  const derived = wantsRule && picked ? deriveRule(ruleKind, item.publishedAt!, picked) : null
  const rule = derived && 'rule' in derived ? derived.rule : null
  const gives = rule ? ruleDeadline(rule, item.publishedAt!) : null
  const ruleGives = gives && picked && Date.parse(gives) !== Date.parse(picked) ? gives : null
  const ready = none || (!!picked && (!wantsRule || !!rule))
  return {
    value,
    setValue,
    none,
    setNone,
    canOffer,
    ruleOn,
    setRuleOn,
    ruleKind,
    setRuleKind,
    derived,
    ruleGives,
    sameAsCourse: !!rule && sameRule(rule, courseRule),
    ready,
    result: () => {
      if (!ready) return null
      if (none) return { deadline: null }
      return { deadline: picked, ...(rule ? { rule } : {}) }
    }
  }
}
