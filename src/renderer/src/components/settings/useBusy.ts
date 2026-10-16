import { useState } from 'react'

/** 记录当前正在执行的按钮（同一时间只允许一个操作），用于 loading/禁用 */
export function useBusy(): [string | null, <T>(key: string, fn: () => Promise<T>) => Promise<T>] {
  const [busy, setBusy] = useState<string | null>(null)
  const run = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    setBusy(key)
    try {
      return await fn()
    } finally {
      setBusy(null)
    }
  }
  return [busy, run]
}
