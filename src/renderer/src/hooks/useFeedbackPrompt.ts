import { useEffect, useState } from 'react'
import type { TeacherFeedback } from '@shared/types'
import { useRefresh } from '../store/refresh'
import { feedbackKey, useTeacherFeedback } from '../store/teacherFeedback'

/**
 * 焦点在能打字的地方（作业里的编辑器、输入框）或者别的弹窗里：先不弹。不然正在打的字会打进弹窗、一个回车就把它关掉了（关了就算提示过），
 * 也不会和别的弹窗（比如新版本的提示）叠在一起。离开编辑器、关掉那个弹窗时再弹
 */
function focusBusy(): boolean {
  const el = typeof document === 'undefined' ? null : (document.activeElement as HTMLInputElement | null)
  if (!el) return false
  // 单选、勾选这类输入框（看板上的「进行中 / 历史作业」）不是在打字
  const typing = el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(el.type))
  return typing || !!el.closest?.('[role="dialog"]')
}

/**
 * 「老师给了新的评语」：刷新之后有还没提示过的评语，就弹一次（一个弹窗列出全部；刷新中先等它结束，几门课的一起列）。
 * 列出来就记为提示过：关掉不看也不会每次自动刷新都再弹（卡片上还标着「新评语」）。弹窗开着时又来了新的，加进同一个弹窗。
 * 正在编辑器里打字、开着别的弹窗时先等等（见 focusBusy）。
 * list：看板上点「老师的评语」打开的全部评语
 */
export function useFeedbackPrompt() {
  const items = useTeacherFeedback((s) => s.items)
  const keys = useTeacherFeedback((s) => s.prompt)
  const listing = useTeacherFeedback((s) => s.listing)
  const running = useRefresh((s) => s.state.running)
  const [busy, setBusy] = useState(focusBusy)

  useEffect(() => {
    // focusin / focusout 的时候焦点还没换完：等换完了再看
    const check = (): void => void setTimeout(() => setBusy(focusBusy()), 0)
    document.addEventListener('focusin', check)
    document.addEventListener('focusout', check)
    return () => {
      document.removeEventListener('focusin', check)
      document.removeEventListener('focusout', check)
    }
  }, [])

  // 弹窗已经开着（焦点就在它里面）时照样往里加
  const waiting = running || (busy && keys.length === 0)
  useEffect(() => {
    if (waiting) return
    const fresh = items.filter((f) => !f.notified)
    if (!fresh.length) return
    const store = useTeacherFeedback.getState()
    store.addPrompt(fresh.map(feedbackKey))
    void store.markNotified(fresh)
  }, [items, waiting])

  // 弹窗里的按列出的顺序；老师又改了的（版本变了）不在了，新版本会作为新的一条加进来
  const listed = keys.flatMap((k) => items.find((f) => feedbackKey(f) === k) ?? [])
  return {
    open: listed.length > 0,
    items: listed,
    close: (): void => useTeacherFeedback.getState().closePrompt(),
    view: (f: TeacherFeedback): void => useTeacherFeedback.getState().open(f.courseId, f.dir, f.path),
    list: {
      open: listing && items.length > 0,
      items,
      close: (): void => useTeacherFeedback.getState().closeList()
    }
  }
}
