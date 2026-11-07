import { useEffect, useRef, useState } from 'react'

/** 「复制」按钮现在的样子：复制 / 已复制 / 复制失败 */
export type CopyState = 'idle' | 'copied' | 'failed'

export interface CopyText {
  state: CopyState
  /** 写进剪贴板：真的写进去了才算「已复制」，写不进去（没有权限、窗口不在前台……）是「复制失败」；1.6 秒后回到「复制」 */
  copy(text: string): void
  /** 回到「复制」（换了要复制的内容时） */
  reset(): void
}

/** 「复制」按钮的逻辑（#30：以前不管写没写进去都显示「已复制」） */
export function useCopyText(): CopyText {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const show = (s: CopyState): void => {
    setState(s)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 1600)
  }

  return {
    state,
    copy: (text) => {
      const write = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('没有剪贴板'))
      write.then(
        () => show('copied'),
        (err: unknown) => {
          console.error('[copy] clipboard.writeText', err)
          show('failed')
        }
      )
    },
    reset: () => {
      if (timer.current) clearTimeout(timer.current)
      setState('idle')
    }
  }
}
