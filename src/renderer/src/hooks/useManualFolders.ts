import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ManualAssignment } from '@shared/manualAssignments'
import type { AssignmentInfo } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'

/**
 * 看板上手动作业的「打开」：在它那门课的作业库里建好文件夹（第一次）再进作业工作区，之后和老师的作业一样写、提交并推送；
 * 卡片上显示文件夹的提交状态（建好了才有）
 */
export function useManualFolders() {
  const navigate = useNavigate()
  const fb = useFeedback()
  const statuses = useCourses((s) => s.statuses)
  const folders = useManual((s) => s.folders)
  const [opening, setOpening] = useState<string[]>([])

  /** 属于某门课、课还在、仓库已经下载到本地 */
  const canOpen = (m: ManualAssignment): boolean => !!m.courseId && statuses.some((s) => s.course.id === m.courseId && s.state.kind !== 'not_cloned')

  const open = async (m: ManualAssignment): Promise<void> => {
    if (opening.includes(m.id)) return
    setOpening((ids) => [...ids, m.id])
    try {
      const { courseId, dir } = await api.manual.openFolder(m.id)
      void navigate(`/assignment/${encodeURIComponent(courseId)}/${encodeURIComponent(dir)}`)
    } catch (err) {
      fb.error(err, '没能打开')
    } finally {
      setOpening((ids) => ids.filter((id) => id !== m.id))
    }
  }

  return {
    canOpen,
    open,
    /** 正在建文件夹、打开（按钮转圈） */
    opening: (m: ManualAssignment): boolean => opening.includes(m.id),
    /** 文件夹的提交状态；还没建好、课不在了为 null */
    folderOf: (m: ManualAssignment): AssignmentInfo | null => (m.folder?.created && m.folder.courseId === m.courseId ? (folders[m.id] ?? null) : null)
  }
}
