import { useEffect } from 'react'
import type { TeacherFeedback } from '@shared/types'
import { useRefresh } from '../store/refresh'
import { feedbackKey, useTeacherFeedback } from '../store/teacherFeedback'

/**
 * 「老师给了新的评语」：刷新之后有还没提示过的评语，就弹一次（一个弹窗列出全部；刷新中先等它结束，几门课的一起列）。
 * 列出来就记为提示过：关掉不看也不会每次自动刷新都再弹（卡片上还标着「新评语」）。弹窗开着时又来了新的，加进同一个弹窗
 */
export function useFeedbackPrompt() {
  const items = useTeacherFeedback((s) => s.items)
  const keys = useTeacherFeedback((s) => s.prompt)
  const running = useRefresh((s) => s.state.running)

  useEffect(() => {
    if (running) return
    const fresh = items.filter((f) => !f.notified)
    if (!fresh.length) return
    const store = useTeacherFeedback.getState()
    store.addPrompt(fresh.map(feedbackKey))
    void store.markNotified(fresh)
  }, [items, running])

  // 弹窗里的按列出的顺序；老师又改了的（版本变了）不在了，新版本会作为新的一条加进来
  const listed = keys.flatMap((k) => items.find((f) => feedbackKey(f) === k) ?? [])
  return {
    open: listed.length > 0,
    items: listed,
    close: (): void => useTeacherFeedback.getState().closePrompt(),
    view: (f: TeacherFeedback): void => useTeacherFeedback.getState().open(f.courseId, f.dir, f.path)
  }
}
