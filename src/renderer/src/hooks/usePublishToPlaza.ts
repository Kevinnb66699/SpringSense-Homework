import { useState } from 'react'
import type { ManualAssignment } from '@shared/manualAssignments'
import { plazaCourseKey } from '@shared/plaza'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'
import type { usePlazaActions } from './usePlazaActions'

/**
 * 看板卡片「…」里的「发布到作业广场」（逻辑部分；选课的弹窗在 components/plaza/PlazaPublishCourseModal）：
 * 属于某门课（认得出课程代号）的先问一句再发；还没选课的先选一门课——只给这个作业设上课程（不建文件夹，第一次「打开」时才建），再发布。
 * 作业广场按课程分：同学们按课程找作业、拉到自己对应的课上
 */
export function usePublishToPlaza(plaza: ReturnType<typeof usePlazaActions>) {
  const fb = useFeedback()
  const statuses = useCourses((s) => s.statuses)
  const [target, setTarget] = useState<ManualAssignment | null>(null)
  const [saving, setSaving] = useState(false)
  // 能发布的课：认得出课程代号的
  const choices = statuses.filter((s) => !!plazaCourseKey(s.course)).map((s) => ({ id: s.course.id, name: s.course.name }))
  const courseOk = (m: ManualAssignment): boolean => !!m.courseId && choices.some((c) => c.id === m.courseId)

  return {
    /** 点了「发布到作业广场」 */
    start(m: ManualAssignment): void {
      if (courseOk(m)) void plaza.publish(m, { confirm: true })
      else setTarget(m)
    },
    /** 选课的弹窗：要发布的作业（null = 不显示）、可以选的课 */
    item: target,
    choices,
    saving,
    cancel(): void {
      if (!saving) setTarget(null)
    },
    /** 选好了课：设上课程再发布（发布成功、失败各有提示；课程设上了就不退回） */
    async confirm(courseId: string): Promise<void> {
      const m = target
      if (!m || saving) return
      setSaving(true)
      try {
        const saved = await api.manual.update(m.id, { title: m.title, note: m.note, courseId, schedule: m.schedule })
        useManual.getState().upsert(saved)
        setTarget(null)
        void plaza.publish(saved, { failTitle: `已经把「${saved.title}」设到这门课上了，但没能发布到作业广场` })
      } catch (err) {
        fb.error(err, '没能设上课程')
      } finally {
        setSaving(false)
      }
    }
  }
}
