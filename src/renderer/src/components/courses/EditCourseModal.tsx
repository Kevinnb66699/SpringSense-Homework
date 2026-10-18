import { useState } from 'react'
import { Input, Modal } from 'antd'
import { parseRepoUrl } from '@shared/githubUrl'
import type { Course } from '@shared/types'
import { CourseTag } from '../../ui'
import Btn from './Btn'
import { panelModalStyles } from './modalStyles'
import { tildePath } from './paths'
import styles from './CourseModals.module.css'

interface Props {
  course: Course
  onOk(patch: { name?: string; upstreamUrl?: string | null }): Promise<void>
  onCancel(): void
  /** 在 Finder 中显示本地副本 */
  onReveal(): void
}

const MONO: React.CSSProperties = { fontFamily: 'var(--ss-font-mono)', fontSize: 12 }

/** 编辑课程：显示名称、课程库链接（挂载即打开） */
export default function EditCourseModal({ course, onOk, onCancel, onReveal }: Props): React.JSX.Element {
  const [name, setName] = useState(course.name)
  const [upstream, setUpstream] = useState(course.upstreamUrl ?? '')
  const [saving, setSaving] = useState(false)
  const upstreamInvalid = !!upstream.trim() && !parseRepoUrl(upstream)
  const upstreamChanged = (upstream.trim() || null) !== course.upstreamUrl

  const submit = async (): Promise<void> => {
    const patch: { name?: string; upstreamUrl?: string | null } = {}
    const n = name.trim() || course.repo
    if (n !== course.name) patch.name = n
    const u = upstream.trim() || null
    if (u !== course.upstreamUrl) patch.upstreamUrl = u
    if (Object.keys(patch).length === 0) return onCancel()
    setSaving(true)
    try {
      await onOk(patch)
    } finally {
      setSaving(false)
    }
  }

  const source = upstreamChanged
    ? upstream.trim()
      ? '来源：手动填写（保存后生效，会立即重新获取课程库）'
      : '保存后不再关联课程库'
    : !course.upstreamUrl
      ? '还没有课程库，拿不到老师发布的作业'
      : course.upstreamSource === 'auto'
        ? '来源：自动识别（fork 来源）'
        : course.upstreamSource === 'same-name'
          ? '来源：自动识别（老师组织下的同名仓库）'
          : '来源：手动填写'

  return (
    <Modal
      open
      centered
      width={560}
      closable={false}
      mask={{ closable: false }}
      styles={panelModalStyles(20, '18px 20px 14px', '4px 20px 20px')}
      title={
        <span className={styles.title}>
          <CourseTag courseId={course.id} courseName={course.name} />
          编辑课程
        </span>
      }
      onCancel={onCancel}
      footer={
        <div className={styles.footer}>
          <Btn size="lg" onClick={onCancel}>
            取消
          </Btn>
          <Btn variant="primary" size="lg" className={styles.save} loading={saving} disabled={upstreamInvalid} onClick={() => void submit()}>
            保存
          </Btn>
        </div>
      }
    >
      <div className={styles.fields}>
        <div className={styles.field}>
          <label htmlFor="course-name" className={styles.label}>
            课程名称
          </label>
          <Input id="course-name" value={name} placeholder={course.repo} onChange={(e) => setName(e.target.value)} onPressEnter={() => void submit()} />
          <span className={styles.hint}>默认是仓库名 {course.repo}，可以改成好记的名字</span>
        </div>

        <div className={styles.field}>
          <span className={styles.label}>
            我的作业库<span className={styles.proto}>{course.protocol === 'https' ? 'HTTPS' : 'SSH'}</span>
          </span>
          <div className={styles.readonly}>{course.originUrl}</div>
          <span className={styles.hint}>作业库不能在这里改。要换仓库，先移除这门课，再重新添加。</span>
        </div>

        <div className={styles.field}>
          <label htmlFor="course-upstream" className={styles.label}>
            课程库链接
          </label>
          <Input
            id="course-upstream"
            value={upstream}
            status={upstreamInvalid ? 'error' : undefined}
            placeholder="留空表示不关联课程库"
            spellCheck={false}
            style={MONO}
            onChange={(e) => setUpstream(e.target.value)}
          />
          {upstreamInvalid ? (
            <span className={`${styles.hint} ${styles.error}`}>无法识别的仓库链接</span>
          ) : (
            <span className={styles.hint}>{source}</span>
          )}
        </div>

        <div className={styles.field}>
          <span className={styles.label}>本地位置</span>
          <span className={styles.pathRow}>
            <span className={styles.pathText} title={course.localPath}>
              {tildePath(course.localPath)}
            </span>
            <Btn variant="link" size="sm" onClick={onReveal}>
              在 Finder 中显示
            </Btn>
          </span>
        </div>
      </div>
    </Modal>
  )
}
