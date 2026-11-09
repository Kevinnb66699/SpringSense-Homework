import { useState } from 'react'
import type { ManualAssignment } from '@shared/manualAssignments'
import { plazaCourseKey, sameCourseKey } from '@shared/plaza'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'
import { usePlaza } from '../store/plaza'
import type { usePlazaActions } from './usePlazaActions'

/** 发布时选的科目：自己的一门课（作业设上这门课，不建文件夹），或者没有课程库时自己填的科目名（作业还是不属于任何课） */
export type PlazaPublishChoice = { courseId: string } | { subject: string }

/**
 * 作业广场上已经有的科目名（不是自己的课的那些，如别人填的「语文」）：发布时自己填科目名的提示，让大家用一样的名字。
 * 列表还没读过时 want() 读一次（有缓存，不会每次都连 GitHub）
 */
export function usePlazaSubjects(): { subjects: string[]; want(): void } {
  const statuses = useCourses((s) => s.statuses)
  const items = usePlaza((s) => s.list?.items)
  const mine = statuses.map((s) => plazaCourseKey(s.course)).filter((k): k is string => !!k)
  const subjects: string[] = []
  for (const i of items ?? []) if (!mine.some((k) => sameCourseKey(k, i.course)) && !subjects.some((k) => sameCourseKey(k, i.course))) subjects.push(i.course)
  return {
    subjects,
    want: () => {
      if (!usePlaza.getState().list) void usePlaza.getState().load()
    }
  }
}

/**
 * 看板卡片「…」里的「发布到作业广场」（逻辑部分；弹窗在 components/plaza/PlazaPublishModal）：
 * 属于某门课（认得出课程代号）的先问一句再发；不属于任何课的先选科目——自己的一门课（只给这个作业设上课程，不建文件夹，
 * 第一次「打开」时才建），或者没有课程库时自己填一个科目名（如 语文），再发布。作业广场按科目分：同学们按科目找作业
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
    /** 选科目的弹窗：要发布的作业（null = 不显示）、可以选的课 */
    item: target,
    choices,
    saving,
    cancel(): void {
      if (!saving) setTarget(null)
    },
    /** 选好了：选的课就先设上课程（设上了就不退回）再发布；填的科目名直接发布。发布成功、失败各有提示 */
    async confirm(choice: PlazaPublishChoice): Promise<void> {
      const m = target
      if (!m || saving) return
      if ('subject' in choice) {
        setTarget(null)
        void plaza.publish(m, { subject: choice.subject })
        return
      }
      setSaving(true)
      try {
        const saved = await api.manual.update(m.id, { title: m.title, note: m.note, courseId: choice.courseId, schedule: m.schedule })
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
