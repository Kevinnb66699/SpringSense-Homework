import { useRef, useState } from 'react'
import { DatePicker, Input, Popover } from 'antd'
import dayjs from 'dayjs'
import { MEMO_CONTENT_MAX } from '@shared/memos'
import type { Memo } from '@shared/types'
import { IconArrowRight } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconTrash } from '../courses/icons'
import { IconImagePlus } from '../workspace/icons'
import styles from './Memos.module.css'

interface DetailsProps {
  memo: Memo
  /** 备注（正在改的，或者存好的） */
  notes: string
  now: Date
  /** 改了就自动保存（父组件管） */
  onNotesChange(text: string): void
  /** 选好就保存；null = 不提醒 */
  onRemindChange(remindAt: string | null): void
  /** 「添加图片」：选文件 */
  onAddImage(): void
  /** 搬自作业备忘、那个作业还在：显示「打开作业」 */
  onOpenAssignment?: () => void
  onDelete(): void
  /** 按 Esc 关上（父组件把光标放回这一条） */
  onClose(): void
}

/** ⓘ 弹层里的内容：备注、提醒时间、添加图片、打开作业、删除。没有保存按钮，改了就存 */
export function MemoDetails({ memo, notes, now, onNotesChange, onRemindChange, onAddImage, onOpenAssignment, onDelete, onClose }: DetailsProps): React.JSX.Element {
  // 日期面板开着时的 Esc 是关上日期面板（选择框自己管），不关弹层。面板开关由这里控制（open）：antd 晚一帧才通知「关上了」，
  // 机器忙时紧接着按的第二下 Esc 会被当成面板还开着、关不上弹层，所以按下 Esc 时这里马上记为关上（见 onKeyDownCapture）
  const [pickerOpen, setPickerOpen] = useState(false)
  // 关上日期面板的那一下 Esc（捕获阶段记为关上后，React 马上重新渲染，冒泡阶段看到的已经是「关着」：靠它认出来，不连弹层一起关）
  const pickerEsc = useRef<Event | null>(null)
  // 选了一个已经过了的时间、还没提醒：马上就会提醒（已完成的不提醒）
  const passed = !memo.done && !!memo.remindAt && memo.remindedFor !== memo.remindAt && Date.parse(memo.remindAt) <= now.getTime()
  return (
    <div
      className={styles.details}
      role="dialog"
      aria-label="备注和提醒"
      onKeyDownCapture={(e) => {
        if (e.key !== 'Escape' || !pickerOpen) return
        pickerEsc.current = e.nativeEvent
        setPickerOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || pickerOpen || pickerEsc.current === e.nativeEvent) return
        e.stopPropagation()
        onClose()
      }}
    >
      <Input.TextArea
        aria-label="备注"
        autoFocus
        value={notes}
        maxLength={MEMO_CONTENT_MAX}
        showCount={notes.length > MEMO_CONTENT_MAX - 1000}
        autoSize={{ minRows: 3, maxRows: 10 }}
        placeholder="备注（可以不写，可以换行）"
        onChange={(e) => onNotesChange(e.target.value)}
      />
      <DatePicker
        aria-label="提醒时间"
        showTime={{ format: 'HH:mm' }}
        format="YYYY-MM-DD HH:mm"
        placeholder="提醒时间（可以不设）"
        value={memo.remindAt ? dayjs(memo.remindAt) : null}
        onChange={(d) => onRemindChange(d ? d.second(0).millisecond(0).toISOString() : null)}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        disabledDate={(d) => d.isBefore(dayjs(now), 'day')}
        style={{ width: '100%' }}
      />
      <p className={styles.detailsNote}>
        {passed ? '这个时间已经过了，马上提醒。' : '到了提醒时间会发一条系统通知，点通知回到这里。应用没开着时过了的，下次打开时补一条；已完成的不提醒。'}
      </p>
      <div className={styles.detailsFoot}>
        <Btn size="sm" variant="link" icon={<IconImagePlus size={13} />} onClick={onAddImage}>
          添加图片
        </Btn>
        {onOpenAssignment && (
          <Btn size="sm" variant="link" icon={<IconArrowRight size={13} />} onClick={onOpenAssignment}>
            打开作业
          </Btn>
        )}
        <div className={styles.grow} />
        <Btn size="sm" variant="dangerText" icon={<IconTrash size={13} />} onClick={onDelete}>
          删除
        </Btn>
      </div>
    </div>
  )
}

interface Props extends DetailsProps {
  open: boolean
  onOpenChange(open: boolean): void
  /** 点了打开弹层的按钮（ⓘ） */
  children: React.ReactElement
}

/** 一条备忘的 ⓘ 弹层（不是对话框：点外面、按 Esc 就关上） */
export default function MemoDetailsPopover({ open, onOpenChange, children, ...details }: Props): React.JSX.Element {
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      destroyOnHidden
      content={<MemoDetails {...details} />}
      styles={{ container: { padding: 0 } }}
    >
      {children}
    </Popover>
  )
}
