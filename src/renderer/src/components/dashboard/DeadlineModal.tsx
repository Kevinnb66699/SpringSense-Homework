import { useState } from 'react'
import { DatePicker, Modal } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import type { AssignmentInfo } from '@shared/types'
import CourseTag from '../../ui/CourseTag'
import { IconCalendarClock } from '../../ui/icons'
import HelpHint from '../guide/HelpHint'
import styles from './DeadlineModal.module.css'

/** 把选中的时刻表示成北京时间 ISO：2026-10-18T21:00:00+08:00 */
function toBeijingIso(d: Dayjs): string {
  const ms = d.second(0).millisecond(0).valueOf() + 8 * 3600e3
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+08:00')
}

interface Props {
  /** 正在修改的作业，显示在弹窗里 */
  item: AssignmentInfo
  onOk(deadline: string): Promise<void>
  onCancel(): void
}

/** 修改截止时间（挂载即打开，关闭由父组件卸载） */
export default function DeadlineModal({ item, onOk, onCancel }: Props): React.JSX.Element {
  const [value, setValue] = useState<Dayjs | null>(item.deadline ? dayjs(item.deadline) : null)
  const [saving, setSaving] = useState(false)
  return (
    <Modal
      open
      width={440}
      title={
        <span className={styles.title}>
          <span className={styles.icon} aria-hidden="true">
            <IconCalendarClock size={18} />
          </span>
          修改截止时间
        </span>
      }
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
      <div className={styles.subject}>
        <CourseTag courseId={item.courseId} courseName={item.courseName} size="small" />
        <span className={styles.subjectTitle}>{item.title || item.dir}</span>
        <span className={styles.dir}>{item.dir}</span>
      </div>
      {item.deadlineText && (
        <p className={styles.quote}>
          README 原文：<span>“{item.deadlineText}”</span>
        </p>
      )}
      <DatePicker
        aria-label="截止时间"
        showTime={{ format: 'HH:mm' }}
        format="YYYY-MM-DD HH:mm"
        value={value}
        onChange={(v) => setValue(v)}
        style={{ width: '100%' }}
      />
      <p className={styles.note}>
        手动设置的截止时间优先于 AI / 规则识别的结果；之后可以在「…」菜单里清除手动设置。
        <HelpHint id="deadline" />
      </p>
    </Modal>
  )
}
