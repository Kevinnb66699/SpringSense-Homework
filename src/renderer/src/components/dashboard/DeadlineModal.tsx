import { useState } from 'react'
import { DatePicker, Modal, Typography } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'

/** 把选中的时刻表示成北京时间 ISO：2026-10-18T21:00:00+08:00 */
function toBeijingIso(d: Dayjs): string {
  const ms = d.second(0).millisecond(0).valueOf() + 8 * 3600e3
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+08:00')
}

interface Props {
  /** 正在修改的作业，显示在弹窗里 */
  subject: string
  initial: string | null
  onOk(deadline: string): Promise<void>
  onCancel(): void
}

/** 修改截止时间（挂载即打开，关闭由父组件卸载） */
export default function DeadlineModal({ subject, initial, onOk, onCancel }: Props): React.JSX.Element {
  const [value, setValue] = useState<Dayjs | null>(initial ? dayjs(initial) : null)
  const [saving, setSaving] = useState(false)
  return (
    <Modal
      open
      title="修改截止时间"
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: !value }}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={async () => {
        if (!value) return
        setSaving(true)
        try {
          await onOk(toBeijingIso(value))
        } finally {
          setSaving(false)
        }
      }}
    >
      <Typography.Paragraph type="secondary">{subject}</Typography.Paragraph>
      <DatePicker
        showTime={{ format: 'HH:mm' }}
        format="YYYY-MM-DD HH:mm"
        value={value}
        onChange={(v) => setValue(v)}
        style={{ width: '100%' }}
      />
      <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
        手动设置的截止时间优先于 AI / 规则识别的结果。
      </Typography.Paragraph>
    </Modal>
  )
}
