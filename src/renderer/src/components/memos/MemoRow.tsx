import type { Ref } from 'react'
import { MEMO_TITLE_MAX } from '@shared/memos'
import type { Memo } from '@shared/types'
import { formatDeadline } from '../../lib/time'
import { cx } from '../../ui/format'
import { IconAlarm, IconCheck } from '../../ui/icons'
import { IconInfo } from '../courses/icons'
import { IconImagePlus } from '../workspace/icons'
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
  /** 缩略图（按加的先后），显示在标题下面 */
  images: { name: string; url: string }[]
  /** 正拖着文件经过这一行：松手就加成它的图片 */
  dropping?: boolean
  /** 这一行上的拖放（拖着文件时接住） */
  dropHandlers: Pick<React.HTMLAttributes<HTMLElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>
  inputRef: Ref<HTMLTextAreaElement>
  checkRef: Ref<HTMLButtonElement>
  onTitleChange(text: string): void
  onTitleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void
  onTitleBlur(): void
  /** 在标题里粘贴（是图片就加成这条的图片） */
  onTitlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>): void
  onToggleDone(): void
  /** 点了缩略图：看大图 */
  onOpenImage(name: string): void
  /** 「添加图片」：选文件 */
  onAddImage(): void
  onDetailsOpenChange(open: boolean): void
  /** 在弹层里按 Esc 关上 */
  onDetailsClose(): void
  onNotesChange(text: string): void
  onRemindChange(remindAt: string | null): void
  /** 搬自作业备忘、那个作业还在：弹层里有「打开作业」 */
  onOpenAssignment?: () => void
  onDelete(): void
}

/**
 * 备忘录里的一条：圆形的勾、直接能改的标题、备注的第一行和提醒时间、图片的缩略图，
 * 右边「添加图片」和 ⓘ 打开弹层（备注、提醒时间、添加图片、打开作业、删除）
 */
export default function MemoRow(p: Props): React.JSX.Element {
  const { memo } = p
  const reminded = !!memo.remindAt && memo.remindedFor === memo.remindAt
  return (
    <div
      id={memoDomId(memo.id)}
      role="listitem"
      aria-label={memo.title}
      className={cx(styles.row, memo.done && styles.done, p.highlighted && styles.highlight, p.detailsOpen && styles.rowOpen, p.dropping && styles.dropInto)}
      data-highlighted={p.highlighted ? 'true' : undefined}
      data-motion-key={memo.id}
      {...p.dropHandlers}
    >
      <button type="button" ref={p.checkRef} role="checkbox" aria-checked={memo.done} aria-label="完成" className={styles.check} onClick={p.onToggleDone}>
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
          onPaste={p.onTitlePaste}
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
        {p.images.length > 0 && (
          <div className={styles.thumbs} role="group" aria-label="图片">
            {p.images.map((img, i) => (
              <button key={img.name} type="button" className={styles.thumb} aria-label={`图片 ${i + 1}`} onClick={() => p.onOpenImage(img.name)}>
                <img src={img.url} alt="" loading="lazy" decoding="async" draggable={false} />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={styles.tools}>
        <button type="button" className={styles.info} aria-label="添加图片" title="添加图片（也可以在标题里粘贴，或者把图片拖到这一行上）" onClick={p.onAddImage}>
          <IconImagePlus size={16} />
        </button>
        <MemoDetailsPopover
          memo={memo}
          notes={p.notes}
          now={p.now}
          open={p.detailsOpen}
          onOpenChange={p.onDetailsOpenChange}
          onClose={p.onDetailsClose}
          onNotesChange={p.onNotesChange}
          onRemindChange={p.onRemindChange}
          onAddImage={p.onAddImage}
          onOpenAssignment={p.onOpenAssignment}
          onDelete={p.onDelete}
        >
          <button type="button" className={styles.info} aria-label="备注和提醒" aria-haspopup="dialog" aria-expanded={p.detailsOpen}>
            <IconInfo size={16} />
          </button>
        </MemoDetailsPopover>
      </div>
    </div>
  )
}
