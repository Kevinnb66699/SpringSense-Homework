import { useState } from 'react'
import { Dropdown, type MenuProps } from 'antd'
import { ruleLabel } from '@shared/courseDeadline'
import type { AssignmentInfo } from './types'
import CourseTag from './CourseTag'
import DeadlineCountdown from './DeadlineCountdown'
import SubmissionStatusTag from './SubmissionStatusTag'
import { cx, formatDuration, timeSummary, urgencyOf } from './format'
import { useNow } from './useNow'
import {
  IconAlertTriangle,
  IconArchive,
  IconCalendar,
  IconCalendarClock,
  IconChevronDown,
  IconEye,
  IconEyeOff,
  IconMessage,
  IconMore,
  IconSparkles,
  IconSpinner,
  IconTimer,
  IconUsers
} from './icons'
import styles from './AssignmentCard.module.css'

export type AssignmentCardAction = 'editDeadline' | 'clearDeadline' | 'editEstimate' | 'clearEstimate' | 'reextract' | 'toggleArchived' | 'toggleHidden'

/** 卡片上同学们的提交情况（「同学已提交 x/N」） */
export interface CardClassmates {
  /** 在这个作业文件夹里有改动的同学数 */
  submitted: number
  /** 同学总数（不含自己）；还没查到为 null */
  total: number | null
  /** 查不了（如没有 GitHub Token）：显示灰色的「同学的提交」，点开看原因 */
  unavailable?: boolean
  checking?: boolean
  /** 还有几位同学这次没查到（网络、限流）：数字可能偏少，显示成灰色 */
  unchecked?: number
}

/** 卡片上老师的评语（老师推到你作业库里这个文件夹的评语）：fresh = 有还没看过的（「新评语」），否则是不显眼的「评语」 */
export interface CardFeedback {
  fresh: boolean
  /** 这个文件夹里有几份评语 */
  count: number
  /** 其中几份还没看过 */
  unseen: number
}

function classmatesTitle(c: CardClassmates): string {
  if (c.total !== null)
    return (
      `${c.total} 位同学里有 ${c.submitted} 位在这个文件夹里提交了改动` + (c.unchecked ? `；还有 ${c.unchecked} 位同学这次没查到，数字可能偏少，点开看原因` : '')
    )
  if (c.unavailable) return '暂时查不到同学的提交情况，点开看原因'
  return c.checking ? '正在查询同学的提交情况' : '上次没有查到同学的提交情况，点开看原因'
}

export interface AssignmentCardProps {
  item: AssignmentInfo
  /** 配置了 DeepSeek 才能「重新 AI 提取」 */
  canReextract?: boolean
  /** 正在重新提取（和 extraction === 'pending' 一样显示骨架屏） */
  extracting?: boolean
  /** 当前时间；看板里所有卡片传同一个值，避免每张卡各自计时 */
  now?: Date
  onOpen(item: AssignmentInfo): void
  onAction(action: AssignmentCardAction, item: AssignmentInfo): void
  /** 没配置 DeepSeek（extraction === 'skipped'）且没有摘要时，显示「配置 DeepSeek 后会自动提取…去配置」 */
  onConfigureAi?(): void
  /** 同学们的提交情况；不传不显示 */
  classmates?: CardClassmates | null
  /** 点「同学已提交 x/N」：打开同学列表 */
  onOpenClassmates?(item: AssignmentInfo): void
  /** 老师的评语；没有不传 */
  feedback?: CardFeedback | null
  /** 点「新评语」/「评语」：打开评语 */
  onOpenFeedback?(item: AssignmentInfo): void
  className?: string
}

/**
 * 作业卡片。整张卡可点（进入作业工作区），右上角「…」菜单；
 * 状态：AI 提取中（骨架屏）/ 提取失败（警告 + 重试）/ 已隐藏（虚线框）/ 不到 24 小时（描边变红）。
 * 截止时间下面一行是用时：「预计约 2 小时 · 已花 45 分钟」（AI 的预计或你自己的预计，和在应用里实际花的时间）。
 */
export default function AssignmentCard({
  item,
  canReextract = true,
  extracting = false,
  now: fixedNow,
  onOpen,
  onAction,
  onConfigureAi,
  classmates,
  onOpenClassmates,
  feedback,
  onOpenFeedback,
  className
}: AssignmentCardProps): React.JSX.Element {
  const now = useNow(fixedNow)
  const [expanded, setExpanded] = useState(false)
  const pending = extracting || item.extraction === 'pending'
  const failed = !pending && item.extraction === 'failed'
  const urgent = !item.hidden && !pending && urgencyOf(item.deadline, now) === 'urgent'
  const act = (a: AssignmentCardAction): void => onAction(a, item)
  const time = item.time
  const timeText = timeSummary(time)
  // 悬停时说明预计用时是怎么来的
  const timeTip =
    time.manualMinutes !== null
      ? time.aiMinutes !== null
        ? `你自己的估计（AI 预计约 ${formatDuration(time.aiMinutes, true)}）`
        : '你自己的估计'
      : time.aiMinutes !== null
        ? `AI 根据作业要求估计${time.aiBasis ? `：${time.aiBasis}` : ''}`
        : undefined

  const menu: MenuProps = {
    items: [
      { key: 'editDeadline', label: '修改截止时间', icon: <IconCalendarClock /> },
      ...(item.deadlineSource === 'manual' ? [{ key: 'clearDeadline', label: '清除手动截止时间', icon: <IconCalendar strokeWidth={1.75} /> }] : []),
      { key: 'editEstimate', label: '修改预计用时', icon: <IconTimer strokeWidth={1.75} /> },
      ...(time.manualMinutes !== null ? [{ key: 'clearEstimate', label: '清除我的预计用时', icon: <IconTimer strokeWidth={1.75} /> }] : []),
      { key: 'reextract', label: '重新 AI 提取', icon: <IconSparkles />, disabled: !canReextract || pending },
      { key: 'toggleArchived', label: item.archived ? '取消归档' : '归档', icon: <IconArchive /> },
      { type: 'divider' as const },
      {
        key: 'toggleHidden',
        label: item.hidden ? '取消隐藏' : '隐藏（这不是作业）',
        icon: item.hidden ? <IconEye /> : <IconEyeOff />
      }
    ],
    onClick: ({ key, domEvent }) => {
      domEvent.stopPropagation()
      act(key as AssignmentCardAction)
    }
  }

  return (
    <article className={cx(styles.card, urgent && styles.urgent, item.hidden && styles.hidden, className)} aria-busy={pending || undefined}>
      <div className={styles.head}>
        <CourseTag courseId={item.courseId} courseName={item.courseName} />
        {/* 文件夹名也能点开（和整张卡一样进入工作区） */}
        <span className={styles.dir} title={item.dir} onClick={() => onOpen(item)}>
          {item.dir}
        </span>
        {pending && (
          <span className={styles.extracting}>
            <IconSpinner size={12} className={styles.spin} />
            AI 提取中
          </span>
        )}
        {item.archived && (
          <span className={styles.flag}>
            <IconArchive size={12} strokeWidth={2} />
            已归档
          </span>
        )}
        {item.hidden && (
          <span className={styles.flag}>
            <IconEyeOff size={12} strokeWidth={2} />
            已隐藏
          </span>
        )}
        <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
          <button type="button" className={styles.more} aria-label="更多操作" onClick={(e) => e.stopPropagation()}>
            <IconMore />
          </button>
        </Dropdown>
      </div>

      {pending ? (
        <div className={styles.body}>
          <button type="button" className={styles.open} onClick={() => onOpen(item)} aria-label={`打开 ${item.dir}（AI 正在提取作业信息）`}>
            <span className={cx(styles.sk, styles.skTitle)} />
          </button>
          <span className={cx(styles.sk, styles.skLine)} />
          <span className={cx(styles.sk, styles.skLine, styles.skShort)} />
        </div>
      ) : (
        <div className={styles.body}>
          <h3 className={styles.title}>
            <button type="button" className={styles.open} onClick={() => onOpen(item)}>
              {item.title || item.dir}
            </button>
          </h3>
          {item.hidden ? (
            <p className={styles.note}>已标记为“这不是作业”，平时不会显示在看板里。</p>
          ) : failed ? (
            <div className={styles.failed}>
              <IconAlertTriangle size={14} className={styles.failedIcon} />
              <span>没能读出作业标题和摘要</span>
              {canReextract && (
                <button type="button" className={styles.inlineBtn} onClick={() => act('reextract')}>
                  重试
                </button>
              )}
            </div>
          ) : (
            <>
              {item.summary && <p className={cx(styles.summary, !expanded && styles.clamp)}>{item.summary}</p>}
              {!item.summary && item.extraction === 'skipped' && onConfigureAi && (
                <div className={styles.skipped}>
                  <span>配置 DeepSeek 后会自动提取标题和摘要</span>
                  <button type="button" className={styles.inlineBtn} onClick={onConfigureAi}>
                    去配置
                  </button>
                </div>
              )}
              {item.requirements.length > 0 && (
                <>
                  <button type="button" className={styles.reqToggle} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                    {expanded ? '收起提交要求' : `提交要求 · ${item.requirements.length} 条`}
                    <IconChevronDown size={14} className={cx(styles.chevron, expanded && styles.chevronUp)} />
                  </button>
                  {expanded && (
                    <ul className={styles.reqList}>
                      {item.requirements.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}

      <div className={styles.grow} />

      {pending ? (
        <div className={styles.dueSkeleton} aria-hidden="true">
          <span className={cx(styles.sk, styles.skDue1)} />
          <span className={cx(styles.sk, styles.skDue2)} />
        </div>
      ) : (
        !item.hidden && (
          <DeadlineCountdown
            deadline={item.deadline}
            deadlineText={item.deadlineText}
            deadlineSource={item.deadlineSource}
            {...(item.deadlineSource === 'course' && item.defaultRule
              ? {
                  sourceTitle: `${item.courseName} 的默认：${ruleLabel(item.defaultRule, now)}`,
                  sourceText: 'README 里没写截止时间，按这门课的默认算（在「课程管理 → 编辑」里改）'
                }
              : {})}
            now={now}
            onSetDeadline={() => act('editDeadline')}
          />
        )
      )}

      {!pending && !item.hidden && timeText && (
        <div className={styles.time} title={timeTip}>
          <IconTimer size={13} className={styles.timeIcon} />
          <span>{timeText}</span>
        </div>
      )}

      <div className={styles.foot}>
        {item.hidden ? (
          <button type="button" className={styles.unhide} onClick={() => act('toggleHidden')}>
            <IconEye size={14} strokeWidth={2} />
            取消隐藏
          </button>
        ) : (
          <SubmissionStatusTag status={item.status} changedFiles={item.changedFiles} lastSubmittedAt={item.lastSubmittedAt} now={now} />
        )}
        {/* 隐藏了的作业（打开「显示已隐藏的项目」时看得到）也标：评语多半在交完、隐藏了之后才来 */}
        {feedback && onOpenFeedback && <FeedbackTag feedback={feedback} label={item.title || item.dir} onClick={() => onOpenFeedback(item)} />}
        {!item.hidden && classmates && onOpenClassmates && (
          <button
            type="button"
            className={cx(styles.classmates, (classmates.total === null || !!classmates.unchecked) && styles.classmatesMuted)}
            title={classmatesTitle(classmates)}
            onClick={() => onOpenClassmates(item)}
          >
            {classmates.total === null && classmates.checking ? <IconSpinner size={12} className={styles.spin} /> : <IconUsers size={14} />}
            {classmates.total === null ? '同学的提交' : `同学已提交 ${classmates.submitted}/${classmates.total}`}
          </button>
        )}
      </div>
    </article>
  )
}

/** 卡片底部的「新评语」/「评语」（手动添加的作业的卡片也用）；label：哪个作业（读屏时说出来） */
export function FeedbackTag({ feedback, label, onClick }: { feedback: CardFeedback; label: string; onClick(): void }): React.JSX.Element {
  const text = feedback.fresh ? '新评语' : '评语'
  const title =
    feedback.count > 1
      ? `老师的评语（共 ${feedback.count} 份${feedback.unseen ? `，${feedback.unseen} 份没看过` : ''}），点开查看`
      : feedback.fresh
        ? '老师给了新的评语，点开查看'
        : '老师的评语'
  return (
    <button type="button" className={cx(styles.feedback, feedback.fresh && styles.feedbackNew)} title={title} aria-label={`${text}：${label}`} onClick={onClick}>
      <IconMessage size={13} />
      {text}
    </button>
  )
}
