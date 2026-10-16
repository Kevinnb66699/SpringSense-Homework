import { useEffect, useRef } from 'react'
import type { AppEvent } from '@shared/types'
import { onAppEvent } from './api'

/** 订阅主进程事件；types 为空则接收全部 */
export function useAppEvent(types: AppEvent['type'][], handler: (event: AppEvent) => void): void {
  const ref = useRef(handler)
  ref.current = handler
  const key = types.join(',')
  useEffect(() => {
    const wanted = new Set(key ? key.split(',') : [])
    return onAppEvent((e) => {
      if (wanted.size === 0 || wanted.has(e.type)) ref.current(e)
    })
  }, [key])
}
