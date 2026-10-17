import type { ConflictState, CourseStatus } from '@shared/types'
import CourseTag from '../../ui/CourseTag'
import { cx } from '../../ui/format'
import { IconAlertCircle, IconAlertTriangle, IconArrowRight, IconSpinner } from '../../ui/icons'
import styles from './CourseBanners.module.css'

interface Props {
  /** 只会显示处于冲突 / 同步失败状态、或有待恢复暂存修改的课程 */
  statuses: CourseStatus[]
  syncing: string[]
  restoring: string[]
  onResolve(courseId: string): void
  onRetry(courseId: string): void
  onShowDetail(status: CourseStatus): void
  onRestoreStash(courseId: string): void
}

function conflictText(c: ConflictState): React.ReactNode {
  const left = c.files.filter((f) => !f.resolved).length
  if (left === 0) return '冲突文件都处理好了，还差最后一步完成合并'
  const when = c.kind === 'stash' ? '恢复你未提交的修改时' : c.source === 'origin' ? '合并远端作业库的提交时' : '拉取课程更新时'
  return (
    <>
      {when}有 <strong>{left} 个文件冲突</strong>
    </>
  )
}

function Banner({ tone, status, children, actions }: { tone: 'warning' | 'danger'; status: CourseStatus; children: React.ReactNode; actions: React.ReactNode }): React.JSX.Element {
  return (
    <div className={cx(styles.banner, styles[tone])} role={tone === 'danger' ? 'alert' : 'status'}>
      {tone === 'danger' ? <IconAlertCircle size={16} strokeWidth={2} className={styles.icon} /> : <IconAlertTriangle size={16} strokeWidth={2} className={styles.icon} />}
      <CourseTag courseId={status.course.id} courseName={status.course.name} size="small" />
      <span className={styles.text}>{children}</span>
      {actions}
    </div>
  )
}

/** 看板顶部横幅：冲突（去解决）、同步失败（重试 / 查看详情）、有待恢复的自动暂存（恢复暂存的修改） */
export default function CourseBanners({ statuses, syncing, restoring, onResolve, onRetry, onShowDetail, onRestoreStash }: Props): React.JSX.Element | null {
  const conflicts = statuses.flatMap((s) =>
    s.state.kind === 'conflict'
      ? [
          <Banner
            key={`${s.course.id}-conflict`}
            tone="warning"
            status={s}
            actions={
              <button type="button" className={cx(styles.btn, styles.resolve)} onClick={() => onResolve(s.course.id)}>
                去解决
                <IconArrowRight size={14} strokeWidth={2} />
              </button>
            }
          >
            {conflictText(s.state.conflict)}
          </Banner>
        ]
      : []
  )
  const errors = statuses.flatMap((s) => {
    if (s.state.kind !== 'error') return []
    const busy = syncing.includes(s.course.id)
    const m = s.state.message
    return [
      <Banner
        key={`${s.course.id}-error`}
        tone="danger"
        status={s}
        actions={
          <>
            <button type="button" className={styles.btn} disabled={busy} aria-busy={busy || undefined} onClick={() => onRetry(s.course.id)}>
              {busy && <IconSpinner size={13} className={styles.spin} />}
              重试
            </button>
            {s.state.detail && (
              <button type="button" className={styles.link} onClick={() => onShowDetail(s)}>
                查看详情
              </button>
            )}
          </>
        }
      >
        {m.includes('失败') ? m : `同步失败：${m}`}
      </Banner>
    ]
  })
  // 同步进行中会临时暂存修改，只在空闲（ok / error）时提示
  const stashes = statuses.flatMap((s) => {
    if (!s.stashPending || (s.state.kind !== 'ok' && s.state.kind !== 'error')) return []
    const busy = restoring.includes(s.course.id)
    return [
      <Banner
        key={`${s.course.id}-stash`}
        tone="warning"
        status={s}
        actions={
          <button type="button" className={cx(styles.btn, styles.resolve)} disabled={busy} aria-busy={busy || undefined} onClick={() => onRestoreStash(s.course.id)}>
            {busy && <IconSpinner size={13} className={styles.spin} />}
            恢复暂存的修改
          </button>
        }
      >
        有被自动暂存、尚未恢复的修改
      </Banner>
    ]
  })
  const banners = [...conflicts, ...errors, ...stashes]
  if (banners.length === 0) return null
  return <div className={styles.list}>{banners}</div>
}
