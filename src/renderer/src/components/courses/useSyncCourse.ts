import type { SyncResult } from '@shared/types'
import { ApiError } from '../../lib/api'
import { useFeedback } from '../../lib/feedback'
import { useCourses } from '../../store/courses'

/** 调用一个返回 SyncResult 的课程操作，并把结果（含 notice 补充说明）用提示反馈给用户 */
function useSyncAction(
  run: (courseId: string) => Promise<SyncResult>,
  texts: { ok: (r: SyncResult) => string; conflict: string; failed: string }
): (courseId: string) => Promise<void> {
  const fb = useFeedback()
  return async (courseId) => {
    try {
      const r = await run(courseId)
      if (r.ok) fb.success(texts.ok(r))
      else if (r.conflict) fb.warning(texts.conflict)
      else fb.error(new ApiError(r.error ?? texts.failed, r.detail), texts.failed)
      // 出现冲突或失败时也可能已经改名了文件，同样要告诉用户
      if (r.notice) fb.warning(r.notice, { duration: 10 })
    } catch (err) {
      fb.error(err, texts.failed)
    }
  }
}

/** 合并了哪儿的几个新提交：课程库的、作业库的（老师推上来的评语等） */
function mergedText(r: SyncResult): string {
  const fromOrigin = r.originCommits ?? 0
  const fromUpstream = r.newCommits - fromOrigin
  if (!fromOrigin) return `课程库的 ${fromUpstream} 个新提交`
  return fromUpstream > 0 ? `课程库的 ${fromUpstream} 个、作业库的 ${fromOrigin} 个新提交` : `作业库的 ${fromOrigin} 个新提交`
}

/** "立即同步 / 重试"（看板与课程页共用） */
export function useSyncCourse(): (courseId: string) => Promise<void> {
  return useSyncAction((id) => useCourses.getState().sync(id), {
    ok: (r) => (r.newCommits > 0 ? `同步完成，合并了${mergedText(r)}` : '同步完成，已是最新'),
    conflict: '同步时有文件冲突，请先解决',
    failed: '同步失败'
  })
}

/** "恢复暂存的修改"：重试恢复被应用自动暂存的未提交修改（看板与课程页共用） */
export function useRestoreStash(): (courseId: string) => Promise<void> {
  return useSyncAction((id) => useCourses.getState().restoreStash(id), {
    ok: () => '已恢复暂存的修改',
    conflict: '恢复暂存的修改时有文件冲突，请先解决',
    failed: '恢复暂存的修改失败'
  })
}
