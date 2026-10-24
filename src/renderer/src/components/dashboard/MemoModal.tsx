import { useState } from 'react'
import { Input, Modal } from 'antd'
import { MEMO_MAX_LENGTH } from '@shared/reminders'
import type { AssignmentInfo } from '@shared/types'
import CourseTag from '../../ui/CourseTag'
import { IconPencil } from '../../ui/icons'
import styles from './DeadlineModal.module.css'

interface Props {
  /** 正在写备忘的作业，显示在弹窗里 */
  item: AssignmentInfo
  /** 清空后保存 = 删掉备忘 */
  onOk(memo: string): Promise<void>
  onCancel(): void
}

/** 写 / 改作业备忘（挂载即打开，关闭由父组件卸载）。看板卡片和作业工作区共用 */
export default function MemoModal({ item, onOk, onCancel }: Props): React.JSX.Element {
  const [value, setValue] = useState(item.memo ?? '')
  const [saving, setSaving] = useState(false)
  return (
    <Modal
      open
      width={480}
      title={
        <span className={styles.title}>
          <span className={styles.icon} aria-hidden="true">
            <IconPencil size={16} strokeWidth={2} />
          </span>
          {item.memo ? '编辑备忘' : '写备忘'}
        </span>
      }
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: value.trim() === (item.memo ?? '') }}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={async () => {
        setSaving(true)
        try {
          await onOk(value)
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
      <Input.TextArea
        aria-label="备忘"
        autoFocus
        value={value}
        maxLength={MEMO_MAX_LENGTH}
        showCount
        autoSize={{ minRows: 3, maxRows: 8 }}
        placeholder="例如：第 3 题还没做完；周五前问助教实验数据"
        onChange={(e) => setValue(e.target.value)}
      />
      <p className={styles.note}>备忘只存在这台电脑上，不会提交到作业库。清空后保存就是删掉备忘。</p>
    </Modal>
  )
}
