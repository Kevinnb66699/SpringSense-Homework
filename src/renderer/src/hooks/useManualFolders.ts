import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { cycles, manualCards, type ManualAssignment, type ManualCard } from '@shared/manualAssignments'
import type { AssignmentInfo } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'

/**
 * 看板上手动作业的「打开」：在它那门课的作业库里建好文件夹（第一次）再进作业工作区，之后和老师的作业一样写、提交并推送；
 * 卡片上显示文件夹的提交状态（建好了才有；一个作业只有一个文件夹，每一期共用，见 folderOf）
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
    /**
     * 这一期的卡片上显示的文件夹提交状态；还没建好、课不在了为 null。文件夹每一期共用，所以只显示在最新的那张进行中的卡片上
     * （这一期；这一期提前完成了才是上一期已截止的那张），历史里的不显示；每周的在上一期截止时间之前（含）提交的是上一期交的，
     * 这一期算未开始（之后又改了的算编辑中）
     */
    folderOf: (c: ManualCard, now: Date): AssignmentInfo | null => {
      const m = c.item
      const f = m.folder?.created && m.folder.courseId === m.courseId ? (folders[m.id] ?? null) : null
      if (!f || (c.state !== 'current' && c.state !== 'overdue')) return null
      if (c.state === 'overdue' && manualCards(m, now).some((x) => x.state === 'current')) return null
      if (m.schedule.kind !== 'weekly' || (f.status !== 'submitted' && f.status !== 'modified_after_submit') || !f.lastSubmittedAt) return f
      const all = cycles(m, now)
      const prev = all[all.findIndex((d) => d.toISOString() === c.deadline) - 1]
      if (!prev || Date.parse(f.lastSubmittedAt) > prev.getTime()) return f
      return { ...f, status: f.status === 'submitted' ? 'not_submitted' : 'editing', lastSubmittedAt: null }
    }
  }
}
