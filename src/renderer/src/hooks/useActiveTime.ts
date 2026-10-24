import { useEffect } from 'react'
import { ActiveTime } from '../lib/activeTime'
import { api } from '../lib/api'
import { useAssignments } from '../store/assignments'

/** 每分钟报一次；窗口到后台、离开作业时马上报 */
const FLUSH_MS = 60e3
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll'] as const

/**
 * 记录在这份作业（key = `${courseId}/${dir}`）里实际花的时间：打开着工作区、窗口在前台、并且一直有操作（算法见 lib/activeTime.ts）。
 * enabled = false（作业还没读出来、找不到）时不记
 */
export function useActiveTime(key: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const timer = new ActiveTime()
    const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus()
    const onActivity = (): void => {
      if (inFront()) timer.activity(Date.now())
    }
    const flush = (): void => {
      const ms = timer.take()
      if (ms < 1000) return timer.restore(ms)
      api.assignments.addTime(key, ms).then(
        (total) => useAssignments.getState().setSpent(key, total),
        () => timer.restore(ms)
      )
    }
    const onLeave = (): void => {
      timer.pause(Date.now())
      flush()
    }
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible') onLeave()
    }
    const opts = { capture: true, passive: true }
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, onActivity, opts)
    window.addEventListener('focus', onActivity)
    window.addEventListener('blur', onLeave)
    document.addEventListener('visibilitychange', onVisibility)
    const interval = setInterval(flush, FLUSH_MS)
    // 打开作业本身就是一次操作
    onActivity()
    return () => {
      clearInterval(interval)
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onActivity, opts)
      window.removeEventListener('focus', onActivity)
      window.removeEventListener('blur', onLeave)
      document.removeEventListener('visibilitychange', onVisibility)
      onLeave()
    }
  }, [key, enabled])
}
