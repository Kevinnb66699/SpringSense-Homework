import type { Memo } from '@shared/types'
import { formatDeadline, formatShortTime } from '../../lib/time'
import { cx } from '../../ui/format'
import { IconAlarm, IconArrowRight, IconCheck, IconUndo } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconEdit, IconTrash } from '../courses/icons'
import styles from './Memos.module.css'

/** 备忘在页面里的元素 id（点了备忘提醒时滚动到这里） */
export const memoDomId = (id: string): string => `memo-${id}`

interface Props {
  memo: Memo
  now: Date
  /** 点了备忘提醒打开的就是这条：描边闪一下 */
  highlighted?: boolean
  /** 搬自作业备忘、那个作业还在：显示「打开作业」 */
  onOpenAssignment?: () => void
  onToggleDone(): void
  onEdit(): void
  onDelete(): void
}

/**
 * 提醒时间那一行：10月25日 周日 21:00 提醒 / 已提醒 / 已完成不提醒。已完成的到点只记下、不发，不说「已提醒」：
 * 之后取消完成了也照实说当时没有提醒（改一下提醒时间会重新提醒）
 */
function remindLabel(memo: Memo, now: Date): string {
  const when = formatDeadline(memo.remindAt!, now)
  if (memo.done) return `${when} · 已完成，不提醒`
  if (memo.remindedFor !== memo.remindAt) return `${when} 提醒`
  return memo.remindSkipped ? `${when} 已过（当时已完成，没有提醒）` : `${when} 已提醒`
}

/** 备忘录里的一条：标题、提醒时间、内容（保留换行）、创建 / 更新时间，操作：标记完成 / 取消完成、编辑、删除、打开作业 */
export default function MemoCard({ memo, now, highlighted, onOpenAssignment, onToggleDone, onEdit, onDelete }: Props): React.JSX.Element {
  const reminded = !!memo.remindAt && memo.remindedFor === memo.remindAt
  const created = formatShortTime(memo.createdAt, now)
  const updated = formatShortTime(memo.updatedAt, now)
  return (
    <article
      id={memoDomId(memo.id)}
      className={cx(styles.card, memo.done && styles.done, highlighted && styles.highlight)}
      data-highlighted={highlighted ? 'true' : undefined}
      aria-label={memo.title}
    >
      <div className={styles.head}>
        <h3 className={styles.title}>{memo.title}</h3>
        {memo.remindAt && (
          <span className={cx(styles.remind, (reminded || memo.done) && styles.remindQuiet)}>
            <IconAlarm size={13} />
            {remindLabel(memo, now)}
          </span>
        )}
      </div>
      {memo.content && <p className={styles.content}>{memo.content}</p>}
      <div className={styles.foot}>
        <span className={styles.meta}>
          创建于 {created}
          {/* 同一分钟里改的不重复写 */}
          {updated !== created && ` · 更新于 ${updated}`}
        </span>
        <div className={styles.grow} />
        {onOpenAssignment && (
          <Btn size="sm" variant="link" icon={<IconArrowRight size={13} />} onClick={onOpenAssignment}>
            打开作业
          </Btn>
        )}
        <Btn size="sm" variant={memo.done ? 'default' : 'soft'} icon={memo.done ? <IconUndo size={13} /> : <IconCheck size={13} />} onClick={onToggleDone}>
          {memo.done ? '取消完成' : '标记完成'}
        </Btn>
        <Btn size="sm" icon={<IconEdit size={13} />} onClick={onEdit}>
          编辑
        </Btn>
        <Btn size="sm" variant="dangerText" icon={<IconTrash size={13} />} onClick={onDelete}>
          删除
        </Btn>
      </div>
    </article>
  )
}
