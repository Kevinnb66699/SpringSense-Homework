import { useEffect, useRef } from 'react'
import type { ReadingPosition } from '@shared/types'
import { api } from '../lib/api'
import { isUnder } from './fileKind'

/** 记下的位置攒这么久再一起交给主进程（滚动时一秒几十次） */
const FLUSH_MS = 400

/**
 * 这门课每个文件读到哪了（这次运行期间，记在主进程里，见 api.positions）：这里留一份，编辑器打开时马上就能拿到；
 * 记下的先放这里，攒一会儿一起交给主进程，离开工作区、重新加载页面、关窗口时马上交
 */
export function useReadingPositions(courseId: string) {
  const all = useRef(new Map<string, ReadingPosition>())
  const dirty = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const loading = useRef<Promise<void> | null>(null)

  const flush = (): void => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (!dirty.current.size) return
    const changes = Object.fromEntries([...dirty.current].map((p) => [p, all.current.get(p) ?? null]))
    dirty.current.clear()
    api.positions.set(courseId, changes).catch((err) => console.error('[positions] set', err))
  }
  const flushRef = useRef(flush)
  flushRef.current = flush

  /** 从主进程取这门课记着的（只取一次）；这期间已经记下的新位置不被盖掉 */
  const load = (): Promise<void> =>
    (loading.current ??= api.positions
      .get(courseId)
      .then((saved) => {
        for (const [path, p] of Object.entries(saved ?? {})) if (!all.current.has(path)) all.current.set(path, p)
      })
      .catch((err) => console.error('[positions] get', err)))

  // 重新加载页面、关窗口时（不会卸载组件）也马上交
  useEffect(() => {
    void load()
    const onLeave = (): void => flushRef.current()
    window.addEventListener('pagehide', onLeave)
    return () => {
      window.removeEventListener('pagehide', onLeave)
      flushRef.current()
    }
  }, [courseId])

  return {
    load,
    get: (path: string): ReadingPosition | null => all.current.get(path) ?? null,
    /** 记下 path 读到哪（和记着的合在一起：只报了滚动的，光标照旧） */
    set(path: string, p: ReadingPosition) {
      all.current.set(path, { ...all.current.get(path), ...p })
      dirty.current.add(path)
      timer.current ??= setTimeout(() => flushRef.current(), FLUSH_MS)
    },
    /** 文件或文件夹改了名：位置跟过去（先把攒着的交了，主进程那边再一起挪） */
    rename(from: string, to: string) {
      flush()
      for (const [path, p] of [...all.current]) {
        if (!isUnder(path, from)) continue
        all.current.delete(path)
        all.current.set(to + path.slice(from.length), p)
      }
      api.positions.rename(courseId, from, to).catch((err) => console.error('[positions] rename', err))
    },
    /** 文件或文件夹删掉了：它和它下面的都不再记 */
    forget(path: string) {
      for (const p of [...all.current.keys()]) if (isUnder(p, path)) all.current.delete(p)
      for (const p of [...dirty.current]) if (isUnder(p, path)) dirty.current.delete(p)
      api.positions.forget(courseId, path).catch((err) => console.error('[positions] forget', err))
    }
  }
}
