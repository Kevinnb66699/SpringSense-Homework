import { useState } from 'react'
import { Popover } from 'antd'
import CourseTag from './CourseTag'
import { cx, formatShortTime } from './format'
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconArrowRight,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconRefresh,
  IconSpinner,
  IconXCircle
} from './icons'
import styles from './RefreshButton.module.css'

export interface RefreshProblem {
  courseId: string
  courseName: string
  /** error = 同步失败；conflict = 课程库的更新和你的修改冲突；notice = 同步了，但有要留意的补充说明（如你的文件被改名另存） */
  kind: 'error' | 'conflict' | 'notice'
  /** 一句话：「同步失败：网络错误」「课程库的更新和你的修改冲突（2 个文件）」；notice 时是补充说明本身 */
  message: string
  /** 失败、冲突的课附带的补充说明，显示在状态下面 */
  notice?: string
  /** 这一门正在重试 */
  retrying?: boolean
  /** 重试成功：这一行变成「已同步 · 刚刚」 */
  recovered?: boolean
}

export interface RefreshButtonProps {
  running: boolean
  /** 刷新中：已同步 / 总课程数 */
  progress?: { done: number; total: number }
  /** 上次刷新完成的时间（ISO）；从没刷新过为 null */
  lastAt: string | null
  /** 下一次自动刷新的时间（ISO），鼠标停在「上次刷新」或「N 门课需要处理」上时、弹层底部显示；没开定时刷新或还没排上为 null */
  nextAt?: string | null
  /** 到点了但先不自动刷新时在等什么，如「没联网，联网后再自动刷新」；有它时代替下次的时间显示 */
  nextWaiting?: string
  /** 上次刷新里有问题的课（失败、冲突、有补充说明）；没有就传 [] */
  problems: RefreshProblem[]
  /** 上次刷新成功的课程数 */
  okCount?: number
  /** 成功那几门的一句话汇总，如「数学 I 拉取了 3 个更新；2026-CSF、2026-AIL 已是最新。」 */
  okSummary?: string
  now?: Date
  onRefresh(): void
  onRetry?(courseId: string): void
  onShowDetail?(courseId: string): void
  onResolve?(courseId: string): void
  onManageCourses?(): void
}

/**
 * 顶栏右侧的全局刷新：空闲「上次刷新 10:32」/ 刷新中「正在同步 3/5 门课」/
 * 部分失败「N 门课需要处理」，点开弹层看是哪门课、怎么处理。顶栏挤时依次收起状态文字、按钮文字（容器查询，见 AppLayout.module.css）。
 */
export default function RefreshButton(p: RefreshButtonProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const now = p.now ?? new Date()
  const active = p.problems.filter((x) => !x.recovered)
  const showProblems = !p.running && active.length > 0
  const time = p.lastAt ? formatShortTime(p.lastAt, now) : null
  const next = p.nextWaiting ?? (p.nextAt ? `下次自动刷新 ${formatShortTime(p.nextAt, now)}` : undefined)
  // 刷新按钮左边的状态；顶栏挤时不显示（见 CSS），刷新按钮的悬停提示里也有
  const status = p.running ? (p.progress ? `正在同步 ${p.progress.done}/${p.progress.total} 门课` : '正在同步…') : time ? `上次刷新 ${time}` : '还没有刷新过'

  // Esc 关闭弹层（焦点在按钮或弹层里时）
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation()
      setOpen(false)
    }
  }

  const content = (
    <div className={styles.pop} role="dialog" aria-label="刷新结果" onKeyDown={onKeyDown}>
      <div className={styles.popHead}>
        <span className={styles.popTitle}>{time ? `${time} 刷新结果` : '刷新结果'}</span>
        <span className={styles.popSub}>
          {p.okCount ?? 0} 门已同步 · {active.length} 门需要处理
        </span>
      </div>
      {p.problems.map((x) => (
        <div key={x.courseId} className={styles.row}>
          <CourseTag courseId={x.courseId} courseName={x.courseName} size="small" />
          <div className={styles.rowMain}>
            <span className={styles.rowName}>{x.courseName}</span>
            {x.recovered ? (
              <span className={cx(styles.rowStatus, styles.ok)}>
                <IconCheck size={13} />
                已同步 · 刚刚
              </span>
            ) : x.retrying ? (
              <span className={cx(styles.rowStatus, styles.busy)} role="status">
                <IconSpinner size={13} className={styles.spin} />
                正在重试…
              </span>
            ) : x.kind === 'error' ? (
              <span className={cx(styles.rowStatus, styles.err)}>
                <IconXCircle size={13} />
                {x.message}
              </span>
            ) : (
              <span className={cx(styles.rowStatus, styles.warn)}>
                <IconAlertTriangle size={13} />
                {x.message}
              </span>
            )}
            {x.notice && <span className={styles.rowSub}>{x.notice}</span>}
          </div>
          {!x.recovered && !x.retrying && x.kind === 'conflict' && p.onResolve && (
            <button
              type="button"
              className={styles.resolve}
              onClick={() => {
                setOpen(false)
                p.onResolve?.(x.courseId)
              }}
            >
              去解决
              <IconArrowRight size={13} />
            </button>
          )}
          {!x.recovered && !x.retrying && x.kind === 'error' && (
            <div className={styles.rowActions}>
              {p.onRetry && (
                <button type="button" className={styles.retry} onClick={() => p.onRetry?.(x.courseId)}>
                  重试
                </button>
              )}
              {p.onShowDetail && (
                <button type="button" className={styles.detail} onClick={() => p.onShowDetail?.(x.courseId)}>
                  详情
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      {!!p.okCount && (
        <div className={styles.row}>
          <IconCheckCircle size={16} className={styles.okIcon} />
          <div className={styles.rowMain}>
            <span className={cx(styles.rowName, styles.okTitle)}>其余 {p.okCount} 门已同步</span>
            {p.okSummary && <span className={styles.rowSub}>{p.okSummary}</span>}
          </div>
        </div>
      )}
      <div className={styles.popFoot}>
        <span>
          没处理的会留在这里，直到下次刷新
          {next && <span className={styles.popNext}>{next}</span>}
        </span>
        {p.onManageCourses && (
          <button
            type="button"
            className={styles.link}
            onClick={() => {
              setOpen(false)
              p.onManageCourses?.()
            }}
          >
            去课程管理
          </button>
        )}
      </div>
    </div>
  )

  return (
    <div className={styles.wrap}>
      {p.running ? (
        <span className={cx(styles.status, styles.statusBusy)} role="status">
          {status}
        </span>
      ) : showProblems ? (
        <Popover
          open={open}
          onOpenChange={setOpen}
          trigger="click"
          placement="bottomRight"
          arrow={false}
          content={content}
          styles={{ container: { padding: 0 } }}
        >
          <button
            type="button"
            className={cx(styles.problems, open && styles.problemsOpen)}
            data-refresh-problems
            title={next ? `${active.length} 门课需要处理 · ${next}` : `${active.length} 门课需要处理`}
            aria-label={`${active.length} 门课需要处理`}
            aria-haspopup="dialog"
            aria-expanded={open}
            onKeyDown={onKeyDown}
          >
            <IconAlertCircle size={16} className={styles.problemsIcon} />
            {active.length}
            <span className={styles.problemsText}>门课需要处理</span>
            <IconChevronDown size={14} className={cx(styles.chevron, open && styles.chevronUp)} />
          </button>
        </Popover>
      ) : (
        <span className={styles.status} title={next}>
          {status}
        </span>
      )}
      {/* 顶栏挤时只留图标（见 CSS），名字固定写全；悬停看上次、下次刷新或同步进度 */}
      <button
        type="button"
        className={styles.refresh}
        disabled={p.running}
        aria-busy={p.running || undefined}
        aria-label={p.running ? '刷新中' : '刷新'}
        title={next && !p.running ? `${status} · ${next}` : status}
        onClick={p.onRefresh}
      >
        {p.running ? <IconSpinner size={16} className={cx(styles.spin, styles.spinPrimary)} /> : <IconRefresh size={16} className={styles.refreshIcon} />}
        <span className={styles.refreshLabel}>{p.running ? '刷新中' : '刷新'}</span>
      </button>
    </div>
  )
}
