import { useEffect, useRef, useState } from 'react'
import { AutoComplete, Modal, Segmented, Select } from 'antd'
import { scheduleLabel, type ManualAssignment } from '@shared/manualAssignments'
import { PLAZA_SUBJECT_MAX, plazaPublishNote, plazaSubject } from '@shared/plaza'
import type { PlazaPublishChoice } from '../../hooks/usePublishToPlaza'
import { IconPlaza } from '../../ui/icons'
import form from '../dashboard/ManualAssignmentModal.module.css'
import styles from './Plaza.module.css'

interface Props {
  open: boolean
  /** 要发布的作业（还不属于任何课） */
  item: ManualAssignment
  /** 自己的课（认得出课程代号的） */
  choices: { id: string; name: string }[]
  /** 作业广场上已经有的科目名（填科目名时提示） */
  subjects: string[]
  saving: boolean
  onOk(choice: PlazaPublishChoice): void
  onCancel(): void
  /** 要填科目名了：读一次作业广场上已有的科目名 */
  onWantSubjects(): void
  /** 关闭的动画放完了（见 useClosingModal） */
  afterClose(): void
}

type Mode = 'course' | 'subject'

/**
 * 发布不属于任何课的作业：先选科目（逻辑在 hooks/usePublishToPlaza）——自己的一门课（只给作业设上课程，不建文件夹），
 * 或者没有课程库时自己填一个科目名（如 语文；提示作业广场上已经有的，大家用一样的名字）
 */
export default function PlazaPublishModal({ open, item, choices, subjects, saving, onOk, onCancel, onWantSubjects, afterClose }: Props): React.JSX.Element {
  const [mode, setMode] = useState<Mode>(choices.length ? 'course' : 'subject')
  const [courseId, setCourseId] = useState<string | null>(choices.length === 1 ? choices[0].id : null)
  const [subject, setSubject] = useState('')
  // 要填科目名时读一次作业广场上已有的科目名
  const want = useRef(onWantSubjects)
  want.current = onWantSubjects
  useEffect(() => {
    if (mode === 'subject') want.current()
  }, [mode])
  const cleanSubject = plazaSubject(subject)
  const choice: PlazaPublishChoice | null = mode === 'course' ? (courseId ? { courseId } : null) : cleanSubject ? { subject: cleanSubject } : null
  const filter = subject.trim().toLowerCase()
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
      okButtonProps={{ disabled: !choice }}
      confirmLoading={saving}
      onCancel={onCancel}
      afterClose={afterClose}
      onOk={() => choice && onOk(choice)}
    >
      <div className={form.form}>
        <p className={form.hint}>
          「{item.title}」（{scheduleLabel(item.schedule, new Date())}）还没选是哪个科目。作业广场按科目分，同学们按科目找作业。发布后所有同学都能看到（作业广场是公开的 GitHub 仓库）。
          {plazaPublishNote(item.schedule, new Date())}
        </p>
        <Segmented<Mode>
          aria-label="科目从哪里来"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'course', label: '我的课程', disabled: !choices.length },
            { value: 'subject', label: '其他科目' }
          ]}
        />
        {/* 换「我的课程 / 其他科目」时下面这一栏淡入（key 换了重新挂上） */}
        {mode === 'course' ? (
          <label key="course" className={`${form.field} ${styles.fadeIn}`}>
            <span className={form.label}>属于哪门课</span>
            <Select
              aria-label="属于哪门课"
              value={courseId ?? undefined}
              placeholder="选一门课"
              onChange={setCourseId}
              options={choices.map((c) => ({ value: c.id, label: c.name }))}
            />
            <span className={form.hint}>只是给这个作业设上课程，不会在作业库里建文件夹（第一次点「打开」时才建）。</span>
          </label>
        ) : (
          <label key="subject" className={`${form.field} ${styles.fadeIn}`}>
            <span className={form.label}>科目名</span>
            <AutoComplete
              aria-label="科目名"
              value={subject}
              placeholder="例如：语文"
              maxLength={PLAZA_SUBJECT_MAX}
              status={subject.trim() && !cleanSubject ? 'error' : undefined}
              onChange={setSubject}
              options={subjects.filter((s) => !filter || s.toLowerCase().includes(filter)).map((s) => ({ value: s }))}
            />
            <span className={form.hint}>
              没有课程库的科目（语文、体育……）填一个科目名；作业广场上已经有的科目会提示出来，尽量用一样的名字。作业还是「不属于任何课」，不建文件夹。
            </span>
          </label>
        )}
      </div>
    </Modal>
  )
}
