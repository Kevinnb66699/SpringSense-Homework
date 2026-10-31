import { Tooltip } from 'antd'
import type { AssignmentInfo } from './types'
import { beijingHint, beijingHintShort, cx, formatCountdown, formatDeadline, formatDeadlineShort, urgencyOf } from './format'
import { IconAlarm, IconCalendar, IconClock } from './icons'
import { useNow } from './useNow'
import styles from './DeadlineCountdown.module.css'

export interface DeadlineCountdownProps {
  deadline: string | null
  /** README 原文片段，悬停来源角标时显示 */
  deadlineText?: string | null
  deadlineSource?: AssignmentInfo['deadlineSource']
  /** 当前时间；不传则组件每分钟自己刷新 */
  now?: Date
  /** block：看板卡片里的色块；pill：工作区顶栏里的胶囊 */
  variant?: 'block' | 'pill'
  /** 没有截止时间时显示「手动设置」按钮（只在 block 里） */
  onSetDeadline?(): void
  className?: string
}

const SOURCE_LABEL = { ai: 'AI 提取', regex: '规则识别', manual: '手动设置' } as const
const SOURCE_TIP = { ai: 'AI 从 README 里找到的原文', regex: '按规则从 README 里识别的原文', manual: '你手动设置的 · README 原文' } as const

/**
 * 截止时间 + 倒计时。按剩余时间变色：>3 天正常、1–3 天橙、<24 小时红且更醒目、已截止灰、未注明灰。
 */
export default function DeadlineCountdown({
  deadline,
  deadlineText,
  deadlineSource,
  now: fixedNow,
  variant = 'block',
  onSetDeadline,
  className
}: DeadlineCountdownProps): React.JSX.Element {
  const now = useNow(fixedNow)
  const u = urgencyOf(deadline, now)
  const countdown = deadline ? formatCountdown(deadline, now) : '未注明截止时间'
  const icon = u === 'urgent' ? <IconAlarm size={variant === 'pill' ? 13 : 16} /> : u === 'none' ? <IconCalendar size={variant === 'pill' ? 13 : 16} /> : <IconClock size={variant === 'pill' ? 13 : 16} />

  if (variant === 'pill') {
    const full = deadline ? `${formatDeadline(deadline, now)} 截止${deadlineSource ? ` · ${SOURCE_LABEL[deadlineSource]}` : ''}` : undefined
    return (
      <span className={cx(styles.pill, styles[`pill_${u}`], className)} title={full}>
        <span className={styles.icon}>{icon}</span>
        <span className={styles.pillText}>
          {countdown}
          {deadline && <span className={styles.pillDate}>{` · ${formatDeadlineShort(deadline, now)}`}</span>}
        </span>
      </span>
    )
  }

  const hint = deadline ? beijingHint(deadline) : null
  return (
    <div className={cx(styles.block, styles[`block_${u}`], className)}>
      <div className={styles.countdown}>
        <span className={styles.icon}>{icon}</span>
        <span>{countdown}</span>
      </div>
      <div className={styles.meta}>
        <span>{deadline ? `${formatDeadline(deadline, now)} 截止` : 'README 里没有找到截止时间'}</span>
        {hint && (
          <span className={styles.hint} title={hint}>
            {beijingHintShort(deadline!)}
          </span>
        )}
        {deadlineSource && (
          <Tooltip
            trigger={['hover', 'focus']}
            title={
              <span className={styles.tip}>
                <span className={styles.tipTitle}>{SOURCE_TIP[deadlineSource]}</span>
                <span className={styles.tipText}>{deadlineText ? `“${deadlineText}”` : 'README 里没有对应的原文'}</span>
              </span>
            }
          >
            <button type="button" className={styles.source} onClick={(e) => e.stopPropagation()}>
              {SOURCE_LABEL[deadlineSource]}
            </button>
          </Tooltip>
        )}
        {u === 'none' && onSetDeadline && (
          <button
            type="button"
            className={styles.setDeadline}
            onClick={(e) => {
              e.stopPropagation()
              onSetDeadline()
            }}
          >
            手动设置
          </button>
        )}
      </div>
    </div>
  )
}
