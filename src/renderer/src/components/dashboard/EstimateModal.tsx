import { useState } from 'react'
import { InputNumber, Modal } from 'antd'
import type { AssignmentInfo } from '@shared/types'
import CourseTag from '../../ui/CourseTag'
import { formatDuration } from '../../ui/format'
import { IconTimer } from '../../ui/icons'
import HelpHint from '../guide/HelpHint'
import styles from './DeadlineModal.module.css'

interface Props {
  /** 正在修改的作业，显示在弹窗里 */
  item: AssignmentInfo
  /** minutes：你自己的预计用时（分钟） */
  onOk(minutes: number): Promise<void>
  onCancel(): void
}

/** 修改预计用时（挂载即打开，关闭由父组件卸载）；按小时填，可以有小数 */
export default function EstimateModal({ item, onOk, onCancel }: Props): React.JSX.Element {
  // 只预填你自己的预计：AI 的预计换算成小时会变（45 分钟 → 0.8 小时），不动直接保存就成了另一个「你的估计」
  const manual = item.time.manualMinutes
  const [hours, setHours] = useState<number | null>(manual !== null ? Math.round(manual / 6) / 10 : null)
  const [saving, setSaving] = useState(false)
  const valid = hours !== null && hours > 0
  return (
    <Modal
      open
      width={440}
      title={
        <span className={styles.title}>
          <span className={styles.icon} aria-hidden="true">
            <IconTimer size={18} />
          </span>
          修改预计用时
        </span>
      }
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: !valid }}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={async () => {
        if (!valid) return
        setSaving(true)
        try {
          await onOk(Math.max(1, Math.round(hours * 60)))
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
      {item.time.aiMinutes !== null && (
        <p className={styles.quote}>
          AI 预计：<span>约 {formatDuration(item.time.aiMinutes, true)}{item.time.aiBasis ? `（${item.time.aiBasis}）` : ''}</span>
        </p>
      )}
      <InputNumber
        aria-label="预计用时（小时）"
        value={hours}
        min={0.1}
        max={500}
        step={0.5}
        precision={1}
        suffix="小时"
        placeholder={item.time.aiMinutes !== null ? `AI 预计约 ${formatDuration(item.time.aiMinutes, true)}` : undefined}
        onChange={(v) => setHours(v)}
        style={{ width: '100%' }}
      />
      <p className={styles.note}>
        你自己的预计优先于 AI 的估计；之后可以在「…」菜单里清除，改回 AI 的估计。
        <HelpHint id="estimate" />
      </p>
    </Modal>
  )
}
