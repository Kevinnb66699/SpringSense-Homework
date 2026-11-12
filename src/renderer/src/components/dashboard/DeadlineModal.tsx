import { useRef, useState } from 'react'
import { Checkbox, DatePicker, Modal, Segmented } from 'antd'
import { ruleLabel } from '@shared/courseDeadline'
import type { AssignmentInfo, CourseDeadlineRule } from '@shared/types'
import { toBeijingIso, useDeadlineDraft, type DeadlineResult } from '../../hooks/useDeadlineDraft'
import CourseTag from '../../ui/CourseTag'
import { beijingHint, cx, withBeijing } from '../../ui/format'
import { IconCalendarClock } from '../../ui/icons'
import { useNow } from '../../ui/useNow'
import HelpHint from '../guide/HelpHint'
import Reveal from '../plaza/Reveal'
import manual from './ManualAssignmentModal.module.css'
import styles from './DeadlineModal.module.css'

interface Props {
  /** 正在修改的作业，显示在弹窗里 */
  item: AssignmentInfo
  /** false：正在放关闭的动画（父组件用 useClosingModal 留着它） */
  open: boolean
  /** 这门课现在的默认截止时间（没设为 null） */
  courseRule: CourseDeadlineRule | null
  /** 这门课有课程库（没有时用不了默认截止时间，不提供「以后都按这个规则」） */
  courseRepo: boolean
  onOk(result: DeadlineResult): Promise<void>
  onCancel(): void
  /** 关闭的动画放完了 */
  afterClose(): void
}

/** 修改截止时间：选一个时间（可以顺便设成这门课的默认截止时间），或者「这个作业没有截止时间」 */
export default function DeadlineModal({ item, open, courseRule, courseRepo, onOk, onCancel, afterClose }: Props): React.JSX.Element {
  const now = useNow()
  const d = useDeadlineDraft(item, courseRule, courseRepo)
  const [saving, setSaving] = useState(false)
  const rule = d.derived && 'rule' in d.derived ? d.derived.rule : null
  const error = d.derived && 'error' in d.derived ? d.derived.error : null
  // 收起的动画里照样显示上一次的规则（不然收起时变成空的）
  const shownRule = useRef<{ rule: CourseDeadlineRule | null; error: string | null }>({ rule: null, error: null })
  if (d.derived) shownRule.current = { rule, error }
  const shown = shownRule.current
  // 按规则这个作业是什么时候（和选的不一样时才说；清掉了选的时间、换了规则就收起，收起的动画里照样显示上一次的）
  const shownGives = useRef(d.ruleGives)
  if (d.ruleGives) shownGives.current = d.ruleGives
  const offerOpen = d.canOffer && !d.none
  // 这台电脑不在北京时间：选的时间在北京是几点（收起的动画里照样显示上一次的）
  const hint = d.value && !d.none ? beijingHint(toBeijingIso(d.value)) : null
  const shownHint = useRef(hint)
  if (hint) shownHint.current = hint
  return (
    <Modal
      open={open}
      width={460}
      title={
        <span className={styles.title}>
          <span className={styles.icon} aria-hidden="true">
            <IconCalendarClock size={18} />
          </span>
          修改截止时间
        </span>
      }
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: !d.ready }}
      confirmLoading={saving}
      onCancel={onCancel}
      afterClose={afterClose}
      onOk={async () => {
        const result = d.result()
        if (!result) return
        setSaving(true)
        try {
          await onOk(result)
        } finally {
          setSaving(false)
        }
      }}
    >
      <div className={styles.subject}>
        <CourseTag courseId={item.courseId} courseName={item.courseName} size="small" />
        <span className={styles.subjectTitle}>{item.title || item.dir}</span>
        <span className={styles.dir}>{item.dir}</span>
      </div>
      {item.deadlineText && (
        <p className={styles.quote}>
          README 原文：<span>“{item.deadlineText}”</span>
        </p>
      )}
      <DatePicker
        aria-label="截止时间"
        showTime={{ format: 'HH:mm' }}
        format="YYYY-MM-DD HH:mm"
        value={d.value}
        disabled={d.none}
        onChange={(v) => d.setValue(v)}
        style={{ width: '100%' }}
      />
      <Reveal open={!!hint}>
        <p className={styles.zoneHint}>= {shownHint.current}</p>
      </Reveal>
      <Checkbox className={styles.check} checked={d.none} onChange={(e) => d.setNone(e.target.checked)}>
        这个作业没有截止时间
      </Checkbox>
      <Reveal open={offerOpen}>
        <div className={styles.offer}>
          <Checkbox checked={d.ruleOn} onChange={(e) => d.setRuleOn(e.target.checked)}>
            以后 {item.courseName} 没写截止时间的作业都按这个规则
          </Checkbox>
          <Reveal open={d.ruleOn}>
            <div className={styles.rule}>
              <Segmented<CourseDeadlineRule['kind']>
                className={manual.segmented}
                size="small"
                aria-label="规则"
                value={d.ruleKind}
                onChange={d.setRuleKind}
                options={[
                  { value: 'days', label: '发布后几天' },
                  { value: 'weekday', label: '发布后的下一个星期几' }
                ]}
              />
              <p className={cx(styles.ruleText, shown.error && styles.ruleError)} role="status">
                {!d.value
                  ? '先选一个截止时间。'
                  : shown.error
                    ? shown.error
                    : shown.rule
                      ? `规则：${ruleLabel(shown.rule, now)}${d.sameAsCourse ? '（和这门课现在的默认一样）' : ''}`
                      : ''}
              </p>
              <Reveal open={!!d.ruleGives}>
                <p className={cx(styles.note, styles.gives)}>
                  按这个规则，这个作业是 {shownGives.current && withBeijing(shownGives.current, now)}；这次保存的是你选的时间。
                </p>
              </Reveal>
              <p className={styles.note}>
                {item.publishedAt && `这个作业 ${withBeijing(item.publishedAt, now)} 发布。`}
                已经发布的、README 里没写截止时间的作业（包括以前的）也马上按它算；README 里写了的、你手动设置过的不受影响；
                {courseRule && !d.sameAsCourse ? `会替换这门课现在的默认（${ruleLabel(courseRule, now)}）；` : ''}
                之后可以在「课程管理 → 编辑」里改。
              </p>
            </div>
          </Reveal>
        </div>
      </Reveal>
      <p className={styles.note}>
        手动设置的截止时间优先于 README 里的和这门课的默认；之后可以在「…」菜单里清除手动设置。
        <HelpHint id="deadline" />
      </p>
    </Modal>
  )
}
