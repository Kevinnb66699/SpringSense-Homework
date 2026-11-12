import { useState } from 'react'
import { Checkbox, Input, Modal } from 'antd'
import { parseRepoUrl, sameRepoUrl } from '@shared/githubUrl'
import type { AssignmentInfo, Course, CourseDeadlineRule, CourseStatus, LocalFolderPlan } from '@shared/types'
import { useDefaultDeadlineDraft } from '../../hooks/useDefaultDeadlineDraft'
import { CourseTag } from '../../ui'
import Btn from './Btn'
import DefaultDeadlineField from './DefaultDeadlineField'
import { panelModalStyles } from './modalStyles'
import { tildePath } from './paths'
import { leftBehind, oldFolderGone, relocateBlockedReason } from './relocation'
import styles from './CourseModals.module.css'

interface Props {
  course: Course
  /** false：正在放关闭的动画（父组件用 useClosingModal 留着它） */
  open: boolean
  /** 当前文件夹的状态（换文件夹前提醒没推送的提交、没提交的修改）；还没读到为 null */
  status: CourseStatus | null
  /** 这门课最新发布的作业（预览默认截止时间）；没有为 null */
  newest: AssignmentInfo | null
  /** defaultDeadline：改了的默认截止时间（null = 不设）；没改是 undefined */
  onOk(patch: { name?: string; upstreamUrl?: string | null }, defaultDeadline: CourseDeadlineRule | null | undefined): Promise<void>
  onCancel(): void
  /** 关闭的动画放完了 */
  afterClose(): void
  /** 在 Finder 中显示本地副本 */
  onReveal(): void
  /** 选文件夹并检查能不能用（取消返回 null；不能用抛错） */
  onPickFolder(): Promise<LocalFolderPlan | null>
  /** 改成用这个文件夹；成功返回改好的课程（弹窗不关，名称等没保存的修改还在），失败返回 null */
  onRelocate(folder: string, opts: { replaceUpstream?: boolean }): Promise<Course | null>
}

const MONO: React.CSSProperties = { fontFamily: 'var(--ss-font-mono)', fontSize: 12 }

/** 编辑课程：显示名称、课程库链接、默认截止时间 */
export default function EditCourseModal({ course, open, status, newest, onOk, onCancel, afterClose, onReveal, onPickFolder, onRelocate }: Props): React.JSX.Element {
  const [name, setName] = useState(course.name)
  const [upstream, setUpstream] = useState(course.upstreamUrl ?? '')
  const deadline = useDefaultDeadlineDraft(status?.defaultDeadline ?? null, newest)
  const [saving, setSaving] = useState(false)
  // 换成已有文件夹：选好的文件夹、不能用的原因、仓库里 upstream 指向别处时的确认
  const [plan, setPlan] = useState<LocalFolderPlan | null>(null)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [moving, setMoving] = useState(false)
  const [replaceUpstream, setReplaceUpstream] = useState(false)
  const reusable = plan?.mode === 'reuse'
  const conflict = reusable && !!plan.upstreamUrl && !!course.upstreamUrl && !sameRepoUrl(plan.upstreamUrl, course.upstreamUrl)
  const upstreamChanged = (upstream.trim() || null) !== course.upstreamUrl
  // 原来文件夹里还没处理完的东西换了位置就找不到了；课程库链接改了一半时，换文件夹会按保存的链接核对你的仓库
  const relocateBlocked =
    relocateBlockedReason(status) ?? (upstreamChanged ? '课程库链接改了还没保存：请先保存（或改回原来的链接），再换文件夹' : null)
  const oldGone = oldFolderGone(status)
  const left = leftBehind(status)
  // 正在换文件夹时不能关闭或保存：关掉之后换好了又会打开
  const cancel = (): void => {
    if (!moving) onCancel()
  }

  const pick = async (): Promise<void> => {
    setFolderError(null)
    setPicking(true)
    try {
      const p = await onPickFolder()
      if (!p) return
      setPlan(p)
      setReplaceUpstream(false)
      if (p.mode !== 'reuse') setFolderError(`这个位置没有 ${course.owner}/${course.repo} 的仓库。只能换成电脑上已有的、同一个作业库的文件夹`)
    } catch (err) {
      setPlan(null)
      setFolderError(err instanceof Error ? err.message : String(err))
    } finally {
      setPicking(false)
    }
  }
  const relocate = async (): Promise<void> => {
    if (!plan || !reusable) return
    setMoving(true)
    try {
      const next = await onRelocate(plan.localPath, { replaceUpstream: replaceUpstream || undefined })
      if (!next) return
      setPlan(null)
      // 课程库可能换成了你仓库里的 upstream：输入框跟着更新（上面已经保证它没有没保存的修改）
      setUpstream(next.upstreamUrl ?? '')
    } finally {
      setMoving(false)
    }
  }
  const upstreamInvalid = !!upstream.trim() && !parseRepoUrl(upstream)
  // 课程库链接空着：用不了默认截止时间（按老师在课程库里发布作业的时间算），不能改、也不保存
  const noCourseRepo = !upstream.trim()
  const deadlineInvalid = !noCourseRepo && !deadline.valid
  const deadlineChanged = !noCourseRepo && deadline.changed

  const submit = async (): Promise<void> => {
    if (moving) return
    const patch: { name?: string; upstreamUrl?: string | null } = {}
    const n = name.trim() || course.repo
    if (n !== course.name) patch.name = n
    const u = upstream.trim() || null
    if (u !== course.upstreamUrl) patch.upstreamUrl = u
    if (deadlineInvalid) return
    if (Object.keys(patch).length === 0 && !deadlineChanged) return onCancel()
    setSaving(true)
    try {
      await onOk(patch, deadlineChanged ? deadline.rule : undefined)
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
      open={open}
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
      onCancel={cancel}
      afterClose={afterClose}
      footer={
        <div className={styles.footer}>
          <Btn size="lg" disabled={moving} onClick={cancel}>
            取消
          </Btn>
          <Btn variant="primary" size="lg" className={styles.save} loading={saving} disabled={upstreamInvalid || deadlineInvalid || moving} onClick={() => void submit()}>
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
            <span className={styles.hint}>
              {source}
              {course.reused && upstreamChanged && (upstream.trim() ? '。会同时改你仓库里的 upstream 远端' : '（你仓库里的 upstream 远端会保留）')}
            </span>
          )}
        </div>

        <DefaultDeadlineField draft={deadline} newest={newest} noCourseRepo={noCourseRepo} />

        <div className={styles.field}>
          <span className={styles.label}>本地位置</span>
          <span className={styles.pathRow}>
            <span className={styles.pathText} title={course.localPath}>
              {tildePath(course.localPath)}
            </span>
            <Btn variant="link" size="sm" onClick={onReveal}>
              在 Finder 中显示
            </Btn>
            <Btn variant="link" size="sm" loading={picking} disabled={moving || !!relocateBlocked} onClick={() => void pick()}>
              换成已有文件夹…
            </Btn>
          </span>
          <span className={styles.hint}>
            {course.reused ? '这是你自己的文件夹：应用不改它的 origin 和提交身份，移除课程时也不会删除它。' : '电脑上已经有这个作业库的仓库？可以换成用它（不搬文件）。'}
          </span>
          {relocateBlocked && <span className={styles.hint}>{relocateBlocked}</span>}
          {folderError && <span className={`${styles.hint} ${styles.error}`}>{folderError}</span>}
          {reusable && (
            <div className={styles.relocate}>
              <span className={styles.hint}>
                改成用 <strong className={styles.pathText}>{tildePath(plan.localPath)}</strong>（分支 {plan.branch}
                {plan.dirtyFiles > 0 && `，${plan.dirtyFiles} 个未提交的修改会保留`}）。{oldGone ? '原来的位置已经找不到了。' : `原来的文件夹不动，还在 ${tildePath(course.localPath)}。`}
              </span>
              {left.length > 0 && (
                <span className={`${styles.hint} ${styles.error}`}>原来的文件夹里还有 {left.join('、')}，换了之后应用里就看不到它们了{oldGone ? '。' : '（文件还在原来的文件夹里）。'}</span>
              )}
              {conflict && (
                <Checkbox checked={replaceUpstream} onChange={(e) => setReplaceUpstream(e.target.checked)}>
                  你的仓库里 upstream 指向 {plan.upstreamUrl}，把它改成这门课的课程库
                </Checkbox>
              )}
              <span className={styles.pathRow}>
                <Btn variant="primary" size="sm" loading={moving} disabled={(conflict && !replaceUpstream) || !!relocateBlocked} onClick={() => void relocate()}>
                  改用这个文件夹
                </Btn>
                <Btn variant="link" size="sm" disabled={moving} onClick={() => setPlan(null)}>
                  不换了
                </Btn>
              </span>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
