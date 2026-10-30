import type { Ref } from 'react'
import { MEMO_TITLE_MAX } from '@shared/memos'
import type { Memo } from '@shared/types'
import { formatDeadline } from '../../lib/time'
import { cx } from '../../ui/format'
import { IconAlarm, IconCheck } from '../../ui/icons'
import { IconInfo } from '../courses/icons'
import MemoDetailsPopover from './MemoDetailsPopover'
import styles from './Memos.module.css'

/** 备忘在页面里的元素 id（点了备忘提醒时滚动到这里） */
export const memoDomId = (id: string): string => `memo-${id}`

/**
 * 提醒时间的小标签：10月25日 周日 21:00 提醒 / 已提醒 / 已完成不提醒。已完成的到点只记下、不发，不说「已提醒」：
 * 之后取消完成了也照实说当时没有提醒（改一下提醒时间会重新提醒）
 */
export function remindLabel(memo: Memo, now: Date): string {
  const when = formatDeadline(memo.remindAt!, now)
  if (memo.done) return `${when} · 已完成，不提醒`
  if (memo.remindedFor !== memo.remindAt) return `${when} 提醒`
  return memo.remindSkipped ? `${when} 已过（当时已完成，没有提醒）` : `${when} 已提醒`
}

interface Props {
  memo: Memo
  /** 输入框里的标题（正在改的，或者存好的） */
  title: string
  /** 备注（正在改的，或者存好的）：标题下面灰色的一行 */
  notes: string
  now: Date
  /** 点了备忘提醒打开的就是这条：闪一下 */
  highlighted?: boolean
  detailsOpen: boolean
  inputRef: Ref<HTMLTextAreaElement>
  onTitleChange(text: string): void
  onTitleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void
  onTitleBlur(): void
  onToggleDone(): void
  onDetailsOpenChange(open: boolean): void
  /** 在弹层里按 Esc 关上 */
  onDetailsClose(): void
  onNotesChange(text: string): void
  onRemindChange(remindAt: string | null): void
  /** 搬自作业备忘、那个作业还在：弹层里有「打开作业」 */
  onOpenAssignment?: () => void
  onDelete(): void
}

/** 备忘录里的一条：圆形的勾、直接能改的标题、备注的第一行和提醒时间，右边 ⓘ 打开弹层（备注、提醒时间、打开作业、删除） */
export default function MemoRow(p: Props): React.JSX.Element {
  const { memo } = p
  const reminded = !!memo.remindAt && memo.remindedFor === memo.remindAt
  return (
    <div
      id={memoDomId(memo.id)}
      role="listitem"
      aria-label={memo.title}
      className={cx(styles.row, memo.done && styles.done, p.highlighted && styles.highlight, p.detailsOpen && styles.rowOpen)}
      data-highlighted={p.highlighted ? 'true' : undefined}
    >
      <button type="button" role="checkbox" aria-checked={memo.done} aria-label="完成" className={styles.check} onClick={p.onToggleDone}>
        {memo.done && <IconCheck size={13} strokeWidth={3} />}
      </button>
      <div className={styles.body}>
        <textarea
          ref={p.inputRef}
          className={styles.input}
          aria-label="标题"
          rows={1}
          maxLength={MEMO_TITLE_MAX}
          value={p.title}
          onChange={(e) => p.onTitleChange(e.target.value)}
          onKeyDown={p.onTitleKeyDown}
          onBlur={p.onTitleBlur}
        />
        {(memo.remindAt || p.notes) && (
          <div className={styles.meta}>
            {memo.remindAt && (
              <span className={cx(styles.remind, (reminded || memo.done) && styles.remindQuiet)}>
                <IconAlarm size={12} />
                {remindLabel(memo, p.now)}
              </span>
            )}
            {p.notes && <span className={styles.notes}>{p.notes}</span>}
          </div>
        )}
      </div>
      <MemoDetailsPopover
        memo={memo}
        notes={p.notes}
        now={p.now}
        open={p.detailsOpen}
        onOpenChange={p.onDetailsOpenChange}
        onClose={p.onDetailsClose}
        onNotesChange={p.onNotesChange}
        onRemindChange={p.onRemindChange}
        onOpenAssignment={p.onOpenAssignment}
        onDelete={p.onDelete}
      >
        <button type="button" className={styles.info} aria-label="备注和提醒" aria-haspopup="dialog" aria-expanded={p.detailsOpen}>
          <IconInfo size={16} />
        </button>
      </MemoDetailsPopover>
    </div>
  )
}
