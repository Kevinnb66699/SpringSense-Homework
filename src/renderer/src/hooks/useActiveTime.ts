import { useEffect } from 'react'
import { ActiveTime, IDLE_MS } from '../lib/activeTime'
import { api } from '../lib/api'
import { useAssignments } from '../store/assignments'

/** 每分钟报一次；窗口到后台、离开作业时马上报 */
const FLUSH_MS = 60e3
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll'] as const

/**
 * 记录在这份作业（key = `${courseId}/${dir}`）里实际花的时间：打开着工作区、窗口在前台、并且一直有操作（算法见 lib/activeTime.ts）。
 * 焦点在 PDF 预览（iframe）里时，里面的滚动、按键这里收不到：每分钟看一次整台电脑多久没有键盘鼠标操作了，用它来算。
 * enabled = false（作业还没读出来、找不到）时不记
 */
export function useActiveTime(key: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const timer = new ActiveTime()
    let live = true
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
    // 点进 PDF 预览时窗口也会收到 blur，但焦点还在这个窗口里（document.hasFocus() 仍为 true）：这一下点击算操作，不算离开
    const onBlur = (): void => (document.hasFocus() ? onActivity() : onLeave())
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible') onLeave()
    }
    const tick = async (): Promise<void> => {
      if (!inFront()) {
        // 焦点在 PDF 预览里时切到了别的程序：窗口收不到 blur，不知道什么时候离开的，上一次操作之后的不算
        timer.stop()
      } else if (document.activeElement?.tagName === 'IFRAME') {
        const idle = await api.app.idleMs().catch(() => null)
        if (!live) return
        if (idle !== null && idle <= IDLE_MS && inFront()) timer.pastActivity(Date.now() - idle)
      }
      flush()
    }
    const opts = { capture: true, passive: true }
    for (const type of ACTIVITY_EVENTS) window.addEventListener(type, onActivity, opts)
    window.addEventListener('focus', onActivity)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibility)
    const interval = setInterval(() => void tick(), FLUSH_MS)
    // 打开作业本身就是一次操作
    onActivity()
    return () => {
      live = false
      clearInterval(interval)
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onActivity, opts)
      window.removeEventListener('focus', onActivity)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibility)
      onLeave()
    }
  }, [key, enabled])
}
