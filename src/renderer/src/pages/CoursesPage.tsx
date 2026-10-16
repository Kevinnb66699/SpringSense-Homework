import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Button, Empty, Flex, Spin } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import type { Course, CourseStatus } from '@shared/types'
import AddCourseModal from '../components/courses/AddCourseModal'
import CourseCard from '../components/courses/CourseCard'
import EditCourseModal from '../components/courses/EditCourseModal'
import RemoveCourseModal from '../components/courses/RemoveCourseModal'
import { useAddCourses } from '../components/courses/useAddCourses'
import { useRestoreStash, useSyncCourse } from '../components/courses/useSyncCourse'
import { api, ApiError } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useSettings } from '../store/settings'

export default function CoursesPage(): React.JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const fb = useFeedback()
  const syncCourse = useSyncCourse()
  const restoreStash = useRestoreStash()
  const { statuses, loaded, error, syncing, restoring, load } = useCourses()
  const view = useSettings((s) => s.view)
  const add = useAddCourses(statuses.map((s) => s.course.id))
  const [editing, setEditing] = useState<Course | null>(null)
  const [removing, setRemoving] = useState<CourseStatus | null>(null)

  // 从看板的引导清单进入时直接打开添加弹窗
  const openAdd = (location.state as { openAdd?: boolean } | null)?.openAdd
  useEffect(() => {
    if (!openAdd) return
    add.openModal()
    navigate('/courses', { replace: true })
  }, [openAdd])

  const reveal = (id: string): void => {
    api.courses.reveal(id).catch((err) => fb.error(err))
  }

  return (
    <>
      <Flex justify="flex-end" style={{ marginBottom: 16 }}>
        <Button type="primary" icon={<PlusOutlined />} onClick={add.openModal}>
          添加课程
        </Button>
      </Flex>
      {error && (
        <Alert
          type="error"
          showIcon
          title={`读取课程列表失败：${error}`}
          action={<Button size="small" onClick={() => void load()}>重试</Button>}
          style={{ marginBottom: 16 }}
        />
      )}
      {!loaded ? (
        <Spin style={{ display: 'block', margin: '80px auto' }} />
      ) : statuses.length === 0 ? (
        <Empty style={{ marginTop: 80 }} description="还没有添加课程">
          <Button type="primary" onClick={add.openModal}>
            添加课程
          </Button>
        </Empty>
      ) : (
        <Flex vertical gap={16}>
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
            />
          ))}
        </Flex>
      )}

      <AddCourseModal
        flow={add}
        hasToken={!!view?.github.hasToken}
        sshConfigured={!!view && view.ssh.mode !== 'default'}
        onGoSettings={() => {
          add.close()
          navigate('/settings')
        }}
      />
      {editing && (
        <EditCourseModal
          course={editing}
          onCancel={() => setEditing(null)}
          onOk={async (patch) => {
            try {
              await api.courses.update(editing.id, patch)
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
    </>
  )
}
