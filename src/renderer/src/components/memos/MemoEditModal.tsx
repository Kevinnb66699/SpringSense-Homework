import { useState } from 'react'
import { DatePicker, Input, Modal } from 'antd'
import dayjs from 'dayjs'
import { MEMO_CONTENT_MAX, MEMO_TITLE_MAX } from '@shared/memos'
import type { Memo, MemoInput } from '@shared/types'
import { IconNote } from '../../ui/icons'
import styles from '../dashboard/DeadlineModal.module.css'

interface Props {
  /** 要编辑的备忘；null = 新建 */
  memo: Memo | null
  now: Date
  /** 成功后由父组件卸载弹窗；失败时弹窗留着 */
  onOk(draft: MemoInput): Promise<void>
  onCancel(): void
}

/** 新建 / 编辑备忘（挂载即打开）：标题、内容、可选的提醒时间。改过内容后按 Esc、点遮罩不会关掉，免得一下子没了 */
export default function MemoEditModal({ memo, now, onOk, onCancel }: Props): React.JSX.Element {
  const [title, setTitle] = useState(memo?.title ?? '')
  const [content, setContent] = useState(memo?.content ?? '')
  // 没改提醒时间就原样传回去（不会因为取整到分钟变成「改了时间」而再提醒一次）
  const [remindAt, setRemindAt] = useState<string | null>(memo?.remindAt ?? null)
  const [saving, setSaving] = useState(false)
  const dirty = title !== (memo?.title ?? '') || content !== (memo?.content ?? '') || remindAt !== (memo?.remindAt ?? null)
  // 已完成的不提醒：不说「保存后马上提醒」
  const passed = !memo?.done && remindAt !== null && remindAt !== (memo?.remindAt ?? null) && Date.parse(remindAt) <= now.getTime()
  return (
    <Modal
      open
      width={520}
      title={
        <span className={styles.title}>
          <span className={styles.icon} aria-hidden="true">
            <IconNote size={17} />
          </span>
          {memo ? '编辑备忘' : '新建备忘'}
        </span>
      }
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: !title.trim() || !dirty }}
      confirmLoading={saving}
      keyboard={!dirty}
      maskClosable={false}
      onCancel={onCancel}
      onOk={async () => {
        setSaving(true)
        try {
          await onOk({ title, content, remindAt })
        } finally {
          setSaving(false)
        }
      }}
    >
      <Input
        aria-label="标题"
        autoFocus
        value={title}
        maxLength={MEMO_TITLE_MAX}
        placeholder="标题，例如：周五前问助教实验数据"
        onChange={(e) => setTitle(e.target.value)}
        style={{ marginBottom: 12 }}
      />
      <Input.TextArea
        aria-label="内容"
        value={content}
        maxLength={MEMO_CONTENT_MAX}
        showCount={content.length > MEMO_CONTENT_MAX - 1000}
        autoSize={{ minRows: 4, maxRows: 14 }}
        placeholder="内容（可以不写，可以换行）"
        onChange={(e) => setContent(e.target.value)}
      />
      <DatePicker
        aria-label="提醒时间"
        showTime={{ format: 'HH:mm' }}
        format="YYYY-MM-DD HH:mm"
        placeholder="提醒时间（可以不设）"
        value={remindAt ? dayjs(remindAt) : null}
        onChange={(d) => setRemindAt(d ? d.second(0).millisecond(0).toISOString() : null)}
        disabledDate={(d) => d.isBefore(dayjs(now), 'day')}
        style={{ width: '100%', marginTop: 12 }}
      />
      <p className={styles.note}>
        {passed ? '这个时间已经过了，保存后马上提醒。' : '到了提醒时间会发一条系统通知，点通知回到这里。应用没开着时过了的，下次打开时补一条；已完成的不提醒。'}
        备忘只存在这台电脑上，不会提交到作业库。
      </p>
    </Modal>
  )
}
