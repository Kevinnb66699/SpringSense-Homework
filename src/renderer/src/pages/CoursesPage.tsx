import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Button, Spin } from 'antd'
import type { Course, CourseStatus } from '@shared/types'
import AddCourseChoices from '../components/courses/AddCourseChoices'
import AddCourseModal from '../components/courses/AddCourseModal'
import Btn from '../components/courses/Btn'
import CourseCard from '../components/courses/CourseCard'
import EditCourseModal from '../components/courses/EditCourseModal'
import { IconPlus } from '../components/courses/icons'
import LocalChangesList from '../components/courses/LocalChangesList'
import RemoveCourseModal from '../components/courses/RemoveCourseModal'
import { useAddCourses } from '../components/courses/useAddCourses'
import { useLocalChanges } from '../components/courses/useLocalChanges'
import { useRestoreStash, useSyncCourse } from '../components/courses/useSyncCourse'
import { useClosingModal } from '../hooks/useClosingModal'
import { newestAssignment } from '../hooks/useDefaultDeadlineDraft'
import { api, ApiError } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAssignments } from '../store/assignments'
import { useCourses } from '../store/courses'
import { useSettings } from '../store/settings'
import { IconFolder, IconLibrary } from '../ui/icons'
import styles from '../components/courses/CoursesPage.module.css'

export default function CoursesPage(): React.JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const fb = useFeedback()
  const syncCourse = useSyncCourse()
  const restoreStash = useRestoreStash()
  const { statuses, loaded, error, syncing, restoring, load } = useCourses()
  const view = useSettings((s) => s.view)
  const add = useAddCourses(statuses)
  const local = useLocalChanges(statuses)
  const [editing, setEditing] = useState<Course | null>(null)
  // 编辑课程（关的时候放完动画再拿掉；这期间显示关之前的那门课）
  const editModal = useClosingModal(!!editing, editing)
  const edited = editModal.value
  const assignments = useAssignments((s) => s.items)
  const [removing, setRemoving] = useState<CourseStatus | null>(null)

  // 从看板的引导清单进入时直接打开添加弹窗，或直接选文件夹（fromFolders）
  const { openAdd, fromFolders } = (location.state as { openAdd?: boolean; fromFolders?: boolean } | null) ?? {}
  // 开发时 StrictMode 会把 effect 多跑一遍：选文件夹的系统对话框只弹一次
  const pickedOnEntry = useRef(false)
  useEffect(() => {
    if (!openAdd && !fromFolders) return
    if (fromFolders) {
      if (pickedOnEntry.current) return
      pickedOnEntry.current = true
      void add.fromFolders()
    } else add.openModal()
    navigate('/courses', { replace: true })
  }, [openAdd, fromFolders])

  const reveal = (id: string): void => {
    api.courses.reveal(id).catch((err) => fb.error(err))
  }
  const openUrl = (url: string): void => {
    api.app.openExternal(url).catch((err) => fb.error(err))
  }
  /** 打开作业工作区；openPath：进去后打开这个文件 */
  const openAssignment = (courseId: string, dir: string, openPath?: string): void => {
    navigate(`/assignment/${encodeURIComponent(courseId)}/${encodeURIComponent(dir)}`, openPath ? { state: { openPath } } : undefined)
  }

  const addButton = (
    <div className={styles.addActions}>
      {/* 电脑上已经有的作业库：选文件夹，从 .git 认出作业库和课程库 */}
      <Btn size="lg" icon={<IconFolder size={15} />} loading={add.scanning} onClick={add.fromFolders}>
        从文件夹添加…
      </Btn>
      <Btn variant="primary" size="lg" className={styles.addBtn} icon={<IconPlus size={16} />} onClick={add.openModal}>
        添加课程
      </Btn>
    </div>
  )

  return (
    <div className={styles.page}>
      {error && (
        <Alert
          type="error"
          showIcon
          title={`读取课程列表失败：${error}`}
          action={<Button size="small" onClick={() => void load()}>重试</Button>}
        />
      )}
      {!loaded ? (
        <div className={styles.loading}>
          <Spin />
        </div>
      ) : statuses.length === 0 ? (
        <div className={styles.empty}>
          <span className={styles.emptyArt} aria-hidden="true">
            <IconLibrary size={28} />
          </span>
          <span className={styles.emptyTitle}>还没有课程</span>
          <span className={styles.emptyText}>每门课 = 你 fork 的作业库 + 老师的课程库。粘贴作业库链接，或者直接用电脑上已经有的作业库。</span>
          <AddCourseChoices scanning={add.scanning} onPasteLinks={add.openModal} onFromFolders={add.fromFolders} />
        </div>
      ) : (
        <>
          <div className={styles.bar}>
            <div className={styles.count}>
              <span className={styles.countMain}>{statuses.length} 门课</span>
              <span className={styles.countSub}>每门课 = 你 fork 的作业库 + 老师的课程库</span>
            </div>
            {addButton}
          </div>
          {statuses.map((s) => (
            <CourseCard
              key={s.course.id}
              status={s}
              syncing={syncing.includes(s.course.id)}
              restoring={restoring.includes(s.course.id)}
              onSync={() => void syncCourse(s.course.id)}
              onRestoreStash={() => void restoreStash(s.course.id)}
              onReveal={() => reveal(s.course.id)}
              onEdit={() => setEditing(s.course)}
              onRemove={() => setRemoving(s)}
              onResolveConflict={() => navigate(`/conflicts/${encodeURIComponent(s.course.id)}`)}
              onShowError={() => {
                if (s.state.kind === 'error') fb.error(new ApiError(s.state.message, s.state.detail), '同步失败')
              }}
              onOpenUrl={openUrl}
              localOpen={local.isOpen(s.course.id)}
              onToggleLocal={() => local.toggle(s.course.id)}
              localDetails={
                <LocalChangesList
                  view={local.view(s.course.id)}
                  inConflict={s.state.kind === 'conflict'}
                  onOpenFile={(dir, path) => openAssignment(s.course.id, dir, path)}
                  onGoPush={(dir) => openAssignment(s.course.id, dir)}
                  onRetry={() => local.retry(s.course.id)}
                />
              }
            />
          ))}
        </>
      )}

      <AddCourseModal
        flow={add}
        hasToken={!!view?.github.hasToken}
        tokenUnreadable={!!view?.github.tokenUnreadable}
        sshConfigured={!!view?.ssh.verifiedLogin}
        knownUpstreams={statuses.map((s) => s.course.upstreamUrl)}
        reposRoot={view?.reposRoot ?? ''}
        onGoSettings={() => {
          add.close()
          navigate('/settings')
        }}
      />
      {editModal.mounted && edited && (
        <EditCourseModal
          key={edited.id}
          course={edited}
          open={!!editing}
          status={statuses.find((s) => s.course.id === edited.id) ?? null}
          newest={newestAssignment(assignments, edited.id)}
          onReveal={() => reveal(edited.id)}
          onCancel={() => setEditing(null)}
          afterClose={editModal.afterClose}
          onPickFolder={async () => {
            const folder = await api.app.pickFolder({ title: `选择电脑上已有的「${edited.repo}」仓库` })
            return folder ? api.courses.inspectFolder({ courseId: edited.id }, folder) : null
          }}
          onRelocate={async (folder, opts) => {
            const old = edited.localPath
            const oldGone = statuses.find((s) => s.course.id === edited.id)?.state.kind === 'not_cloned'
            try {
              const { course } = await api.courses.relocate(edited.id, folder, opts)
              fb.success(oldGone ? '已改为使用你的文件夹' : `已改为使用你的文件夹。原来的文件夹还在：${old}`)
              setEditing(course)
              return course
            } catch (err) {
              fb.error(err, '更换位置失败')
              return null
            }
          }}
          onOk={async (patch, defaultDeadline) => {
            try {
              if (Object.keys(patch).length) await api.courses.update(edited.id, patch)
              if (defaultDeadline !== undefined) useCourses.getState().applyStatus(await api.courses.setDefaultDeadline(edited.id, defaultDeadline))
              fb.success('已保存')
              setEditing(null)
            } catch (err) {
              fb.error(err, '保存失败')
            }
          }}
        />
      )}
      {removing && (
        <RemoveCourseModal
          status={removing}
          onCancel={() => setRemoving(null)}
          onOk={async (deleteLocal) => {
            try {
              await api.courses.remove(removing.course.id, { deleteLocal })
              fb.success(deleteLocal ? '已移除，本地副本已移到废纸篓' : '已移除')
              setRemoving(null)
            } catch (err) {
              fb.error(err, '移除失败')
            }
          }}
        />
      )}
    </div>
  )
}
