import type { CommitInfo } from './types'
import { courseColorVars } from './courseColors'
import { cx, formatShortTime } from './format'
import { IconArrowRight, IconBook, IconCloudCheck, IconCloudOff, IconGitMerge, IconPencil, IconSpinner, IconUndo } from './icons'
import styles from './HistoryTimeline.module.css'

export interface HistoryTimelineProps {
  /** 与这个作业文件夹有关的提交，新的在前 */
  commits: CommitInfo[]
  /** 课程 id：「课程发布」的节点用课程色 */
  courseId?: string
  /** 我的提交节点里显示的字（GitHub 用户名首字母） */
  myInitial?: string
  /** 还没提交的文件数；> 0 时在最上面加一条「未提交的改动」 */
  uncommittedCount?: number
  onGoSubmit?(): void
  /** 已经被撤回过的提交 sha（显示「已撤回」，不再给撤回按钮） */
  revertedShas?: string[]
  /** 正在撤回的提交 sha */
  reverting?: string | null
  loading?: boolean
  error?: string | null
  now?: Date
  onRevert(commit: CommitInfo): void
}

type Kind = 'course' | 'mine' | 'revert' | 'merge'

function kindOf(c: CommitInfo): Kind {
  if (!c.isMine) return 'course'
  if (c.isMerge) return 'merge'
  if (/^撤回提交：/.test(c.subject) || /^Revert "/.test(c.subject)) return 'revert'
  return 'mine'
}

const KIND_LABEL: Record<Kind, string> = {
  course: '课程发布 · 老师',
  mine: '我的提交',
  revert: '撤回提交',
  merge: '合并课程更新'
}

/** 作业工作区右栏「历史」：老师的课程发布和我的提交，我的提交可以撤回 */
export default function HistoryTimeline({
  commits,
  courseId,
  myInitial = '我',
  uncommittedCount = 0,
  onGoSubmit,
  revertedShas = [],
  reverting = null,
  loading = false,
  error = null,
  now,
  onRevert
}: HistoryTimelineProps): React.JSX.Element {
  const t = now ?? new Date()

  if (loading) {
    return (
      <div className={styles.state} aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className={styles.skRow}>
            <span className={cx(styles.sk, styles.skNode)} />
            <span className={cx(styles.sk, styles.skCard)} />
          </div>
        ))}
      </div>
    )
  }
  if (error) {
    return (
      <div className={styles.state}>
        <p className={styles.error} role="alert">
          读不出提交记录：{error}
        </p>
      </div>
    )
  }
  if (!commits.length && !uncommittedCount) {
    return (
      <div className={cx(styles.state, styles.empty)}>
        <span className={styles.emptyTitle}>还没有与这个作业有关的提交</span>
        <span className={styles.emptyText}>老师发布作业、你提交答案后，记录会出现在这里</span>
      </div>
    )
  }

  const reverted = new Set(revertedShas)
  const course = courseId ? courseColorVars(courseId) : null
  const total = commits.length + (uncommittedCount > 0 ? 1 : 0)

  return (
    <ol className={styles.list} aria-label="这个作业文件夹的提交记录">
      {uncommittedCount > 0 && (
        <li className={styles.item}>
          <div className={styles.rail} aria-hidden="true">
            <span className={cx(styles.node, styles.nodeNow)}>
              <IconPencil size={11} />
            </span>
            {total > 1 && <span className={styles.line} />}
          </div>
          <div className={cx(styles.card, styles.cardNow)}>
            <div className={styles.meta}>
              <span className={styles.kindNow}>未提交的改动</span>
              <span aria-hidden="true">·</span>
              <span>现在</span>
            </div>
            <div className={styles.subject}>有 {uncommittedCount} 个文件还没提交</div>
            {onGoSubmit && (
              <button type="button" className={styles.goSubmit} onClick={onGoSubmit}>
                去提交
                <IconArrowRight size={13} />
              </button>
            )}
          </div>
        </li>
      )}

      {commits.map((c, i) => {
        const kind = kindOf(c)
        const isReverted = reverted.has(c.sha)
        const canRevert = kind === 'mine' && !isReverted
        const last = i === commits.length - 1
        return (
          <li key={c.sha} className={styles.item}>
            <div className={styles.rail} aria-hidden="true">
              <span
                className={cx(styles.node, styles[`node_${kind}`])}
                style={kind === 'course' && course ? { background: course.solid, borderColor: course.solid } : undefined}
              >
                {kind === 'course' && <IconBook size={12} />}
                {kind === 'mine' && myInitial.slice(0, 1)}
                {kind === 'revert' && <IconUndo size={12} strokeWidth={2.4} />}
                {kind === 'merge' && <IconGitMerge size={12} />}
              </span>
              {!last && <span className={styles.line} />}
            </div>
            <div className={styles.card}>
              <div className={styles.meta}>
                <span className={styles[`kind_${kind}`]} style={kind === 'course' && course ? { color: course.text } : undefined}>
                  {/* 合并的是作业库（刷新时合并老师推上来的评语等、推送前合并）：应用写的说明是「合并远端作业库的提交（…）」 */}
                  {kind === 'merge' && /^合并远端作业库的提交/.test(c.subject) ? '合并作业库的提交' : KIND_LABEL[kind]}
                </span>
                <span aria-hidden="true">·</span>
                <span className={styles.time}>{formatShortTime(c.date, t)}</span>
                {isReverted && <span className={styles.revertedTag}>已撤回</span>}
              </div>
              <div className={styles.subject}>{c.subject}</div>
              <div className={styles.facts}>
                <span>{c.files.length} 个文件</span>
                {c.isMine &&
                  (c.pushed ? (
                    <span className={styles.pushed}>
                      <IconCloudCheck size={13} />
                      已推送
                    </span>
                  ) : (
                    <span className={styles.unpushed} title="只在这台电脑上，老师还看不到">
                      <IconCloudOff size={13} />
                      未推送
                    </span>
                  ))}
                <span className={styles.mono}>{c.shortSha}</span>
              </div>
              {canRevert && (
                <button
                  type="button"
                  className={styles.revert}
                  disabled={!!reverting}
                  aria-busy={reverting === c.sha || undefined}
                  onClick={() => onRevert(c)}
                >
                  {reverting === c.sha ? <IconSpinner size={13} className={styles.spin} /> : <IconUndo size={13} />}
                  {reverting === c.sha ? '正在撤回…' : '撤回此次提交'}
                </button>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
