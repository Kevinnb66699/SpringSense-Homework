import type { AssignmentInfo } from './types'
import { cx, formatShortTime } from './format'
import styles from './SubmissionStatusTag.module.css'

export type SubmissionStatusTagProps = Pick<AssignmentInfo, 'status' | 'changedFiles' | 'lastSubmittedAt'> & {
  /** 用于「已提交 · 10:32 / 昨天 / 10月12日」的格式化；不传取当前时间 */
  now?: Date
  /** 悬停提示（顶栏里可能被截短，传完整的状态）；待推送时固定是怎么推送的说明 */
  title?: string
  className?: string
}

export function submissionStatusLabel(p: SubmissionStatusTagProps, now: Date): string {
  switch (p.status) {
    case 'not_submitted':
      return '未开始'
    case 'editing':
      return p.changedFiles > 0 ? `编辑中 · ${p.changedFiles} 个文件未提交` : '编辑中'
    case 'submitted':
      return p.lastSubmittedAt ? `已提交 · ${formatShortTime(p.lastSubmittedAt, now)}` : '已提交'
    case 'modified_after_submit':
      return '提交后有修改'
    case 'unpushed':
      return '待推送 · 老师还看不到'
  }
}

/** 提交状态：浅底圆点胶囊。未开始灰 / 编辑中蓝 / 已提交绿 / 提交后有修改橙 / 待推送红（悬停说明怎么推送） */
export default function SubmissionStatusTag(props: SubmissionStatusTagProps): React.JSX.Element {
  return (
    <span
      className={cx(styles.pill, styles[props.status], props.className)}
      title={props.status === 'unpushed' ? '已经提交了，但还只在这台电脑上。打开作业，在「提交」里点「重试推送」上传到 GitHub' : props.title}
    >
      <span className={styles.dot} aria-hidden="true" />
      <span className={styles.label}>{submissionStatusLabel(props, props.now ?? new Date())}</span>
    </span>
  )
}
