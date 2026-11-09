import { useState } from 'react'
import { Modal, Select } from 'antd'
import { scheduleLabel, type ManualAssignment } from '@shared/manualAssignments'
import { IconPlaza } from '../../ui/icons'
import form from '../dashboard/ManualAssignmentModal.module.css'

interface Props {
  open: boolean
  /** 要发布的作业（还没选课） */
  item: ManualAssignment
  /** 可以选的课（认得出课程代号的） */
  choices: { id: string; name: string }[]
  saving: boolean
  onOk(courseId: string): void
  onCancel(): void
  /** 关闭的动画放完了（见 useClosingModal） */
  afterClose(): void
}

/** 发布还没选课的作业：先选一门课（逻辑在 hooks/usePublishToPlaza）。只给作业设上课程，不建文件夹 */
export default function PlazaPublishCourseModal({ open, item, choices, saving, onOk, onCancel, afterClose }: Props): React.JSX.Element {
  const [courseId, setCourseId] = useState<string | null>(choices.length === 1 ? choices[0].id : null)
  return (
    <Modal
      open={open}
      width={460}
      title={
        <span className={form.title}>
          <span className={form.icon} aria-hidden="true">
            <IconPlaza size={18} />
          </span>
          发布到作业广场
        </span>
      }
      okText="发布"
      cancelText="取消"
      okButtonProps={{ disabled: !courseId }}
      confirmLoading={saving}
      onCancel={onCancel}
      afterClose={afterClose}
      onOk={() => courseId && onOk(courseId)}
    >
      <div className={form.form}>
        <p className={form.hint}>
          「{item.title}」（{scheduleLabel(item.schedule)}）还没选是哪门课。作业广场按课程分：同学们按课程找作业、拉取到自己对应的课上。
          选一门课再发布——只是给这个作业设上课程，不会在作业库里建文件夹（第一次点「打开」时才建）。发布后所有同学都能看到（作业广场是公开的 GitHub 仓库）。
        </p>
        <label className={form.field}>
          <span className={form.label}>属于哪门课</span>
          <Select
            aria-label="属于哪门课"
            value={courseId ?? undefined}
            placeholder={choices.length ? '选一门课' : '还没有课程'}
            disabled={!choices.length}
            onChange={setCourseId}
            options={choices.map((c) => ({ value: c.id, label: c.name }))}
          />
          {!choices.length && <span className={form.hint}>还没有可以发布到的课程：先在「课程管理」里添加课程。</span>}
        </label>
      </div>
    </Modal>
  )
}
