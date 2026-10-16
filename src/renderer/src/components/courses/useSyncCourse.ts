import { ApiError } from '../../lib/api'
import { useFeedback } from '../../lib/feedback'
import { useCourses } from '../../store/courses'

/** "立即同步 / 重试"：调用同步并把结果用提示反馈给用户（看板与课程页共用） */
export function useSyncCourse(): (courseId: string) => Promise<void> {
  const fb = useFeedback()
  return async (courseId) => {
    try {
      const r = await useCourses.getState().sync(courseId)
      if (r.ok) fb.success(r.newCommits > 0 ? `同步完成，合并了课程库的 ${r.newCommits} 个新提交` : '同步完成，已是最新')
      else if (r.conflict) fb.warning('同步时有文件冲突，请先解决')
      else fb.error(new ApiError(r.error ?? '同步失败', r.detail), '同步失败')
    } catch (err) {
      fb.error(err, '同步失败')
    }
  }
}
