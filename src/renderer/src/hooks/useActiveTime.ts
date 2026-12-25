import { useEffect } from 'react'
import { ActiveTime, CHECK_MS } from '../lib/activeTime'
import { api, onAppEvent } from '../lib/api'
import { useAssignments } from '../store/assignments'

/** 每分钟报一次；窗口到后台、熄屏、离开作业时马上报 */
const FLUSH_MS = 60e3

/**
 * 记录在这份作业（key = `${courseId}/${dir}`）里实际花的时间：打开着工作区、窗口在前台就算，不要求有操作（算法见 lib/activeTime.ts）。
 * 熄屏、锁屏、睡眠时不算：窗口不一定收得到 blur，由主进程通知（screen 事件）。
 * enabled = false（作业还没读出来、找不到）时不记
 */
export function useActiveTime(key: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const timer = new ActiveTime()
    let screenOn = true
    const inFront = (): boolean => screenOn && document.visibilityState === 'visible' && document.hasFocus()
    const check = (): void => {
      if (inFront()) timer.running(Date.now())
      // 焦点在 PDF 预览（iframe）里时切到别的程序，窗口收不到 blur：不知道什么时候离开的
      else timer.stop()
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
    // 点进 PDF 预览时窗口也会收到 blur，但焦点还在这个窗口里（document.hasFocus() 仍为 true），不算离开
    const onChange = (): void => (inFront() ? check() : onLeave())
    window.addEventListener('focus', onChange)
    window.addEventListener('blur', onChange)
    document.addEventListener('visibilitychange', onChange)
    const offScreen = onAppEvent((e) => {
      if (e.type !== 'screen') return
      screenOn = e.on
      onChange()
    })
    const checking = setInterval(check, CHECK_MS)
    const flushing = setInterval(() => {
      check()
      flush()
    }, FLUSH_MS)
    check()
    return () => {
      clearInterval(checking)
      clearInterval(flushing)
      window.removeEventListener('focus', onChange)
      window.removeEventListener('blur', onChange)
      document.removeEventListener('visibilitychange', onChange)
      offScreen()
      onLeave()
    }
  }, [key, enabled])
}
