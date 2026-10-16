import { useCallback, useEffect, useRef } from 'react'

/** 防抖回调：连续调用只在停止 ms 毫秒后执行一次（总是执行最新的 fn） */
export function useDebouncedCallback(fn: () => void, ms: number): () => void {
  const fnRef = useRef(fn)
  fnRef.current = fn
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => fnRef.current(), ms)
  }, [ms])
}
