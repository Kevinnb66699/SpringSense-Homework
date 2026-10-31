import type { AssignmentInfo, ConflictState } from '@shared/types'
import { PageHeader } from '../AppLayout'
import CourseTag from '../../ui/CourseTag'
import DeadlineCountdown from '../../ui/DeadlineCountdown'
import SubmissionStatusTag, { submissionStatusLabel } from '../../ui/SubmissionStatusTag'
import { courseCode } from '../../ui/courseColors'
import { IconAlertTriangle, IconArrowRight, IconFolder } from '../../ui/icons'
import { cx } from '../../ui/format'
import { IconChevronLeft, IconTerminal } from './icons'
import styles from './WorkspaceHeader.module.css'

interface Props {
  info: AssignmentInfo
  onBack(): void
  onReveal(): void
  /** 终端面板开关（不支持终端的系统上没有） */
  terminal?: { open: boolean; onToggle(): void }
}

/** 工作区顶栏（放进外壳的顶栏）：‹ 看板 | 课程 标题 倒计时 提交状态 …… 终端 在 Finder 中打开 */
export default function WorkspaceHeader({ info, onBack, onReveal, terminal }: Props): React.JSX.Element {
  // 课程代号太长时会被截短：悬停看完整的代号和课程名
  const code = courseCode(info.courseId)
  const tagTitle = info.courseName && info.courseName !== code ? `${code} · ${info.courseName}` : code
  return (
    <PageHeader
      title={
        <div className={styles.bar}>
          <button type="button" className={styles.back} aria-label="返回看板" onClick={onBack}>
            <IconChevronLeft size={16} />
            看板
          </button>
          <span className={styles.divider} aria-hidden="true" />
          <CourseTag courseId={info.courseId} courseName={info.courseName} title={tagTitle} className={styles.tag} />
          <h1 className={styles.title} title={`${info.title}（${info.dir}）`}>
            {info.title}
          </h1>
          <DeadlineCountdown
            variant="pill"
            deadline={info.deadline}
            deadlineText={info.deadlineText}
            deadlineSource={info.deadlineSource}
            className={styles.deadline}
          />
          {/* 窗口窄时可能被截短：悬停看完整的状态 */}
          <SubmissionStatusTag
            status={info.status}
            changedFiles={info.changedFiles}
            lastSubmittedAt={info.lastSubmittedAt}
            title={submissionStatusLabel(info, new Date())}
            className={styles.status}
          />
        </div>
      }
      extra={
        <div className={styles.actions}>
          {terminal && (
            <button
              type="button"
              className={cx(styles.btn, terminal.open && styles.btnOn)}
              aria-pressed={terminal.open}
              aria-label="终端"
              aria-keyshortcuts="Meta+J Control+`"
              title={terminal.open ? '收起终端（⌘J 或 ⌃`）' : '在作业文件夹里打开终端（⌘J 或 ⌃`）'}
              onClick={terminal.onToggle}
            >
              <IconTerminal size={16} />
              <span className={styles.btnLabel}>终端</span>
            </button>
          )}
          <button type="button" className={styles.btn} aria-label="在 Finder 中打开" title="在 Finder 中打开" onClick={onReveal}>
            <IconFolder size={16} />
            <span className={styles.btnLabel}>在 Finder 中打开</span>
          </button>
        </div>
      }
    />
  )
}

/** 冲突来源的说明：拉取课程库 / 同步作业库 / 恢复暂存的修改 */
function conflictText(conflict: ConflictState, courseId: string): React.ReactNode {
  const open = conflict.files.filter((f) => !f.resolved).length || conflict.files.length
  if (conflict.kind === 'stash') return <>恢复你之前未提交的修改时有 {open} 个文件冲突。</>
  if (conflict.source === 'origin') return <>同步你的作业库时有 {open} 个文件冲突。</>
  return (
    <>
      拉取 <strong className={styles.strong}>{courseCode(courseId)}</strong> 课程库更新时有 {open} 个文件冲突。
    </>
  )
}

/** 课程有未解决冲突时，顶栏下方的横幅 */
export function ConflictBanner({ conflict, courseId, onGoConflict }: { conflict: ConflictState; courseId: string; onGoConflict(): void }): React.JSX.Element {
  return (
    <div role="alert" className={styles.banner}>
      <IconAlertTriangle size={16} className={styles.bannerIcon} />
      <span className={styles.bannerText}>
        {conflictText(conflict, courseId)}先解决冲突才能提交，你的改动都还在。
      </span>
      <button type="button" className={styles.bannerBtn} onClick={onGoConflict}>
        去解决
        <IconArrowRight size={14} />
      </button>
    </div>
  )
}
