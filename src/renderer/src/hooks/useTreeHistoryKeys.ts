import { useEffect, useRef } from 'react'
import { historyKeyOf } from './treeMove'

/**
 * 文件栏里有焦点的那一行被拿走了（撤销 / 重做 / 删除时那一行从文件树里没了），焦点掉到 <body> 上：
 * 文件树重新读好、把焦点放回文件栏之前按的 ⌘Z / ⇧⌘Z 照样算文件栏的（不然快速连按 ⌘Z、⇧⌘Z 时第二下没反应）。
 * 只认「最后一次焦点在文件栏里，之后没有点过文件栏外面、焦点也没进别处」：在编辑器等别处时一律不管
 */
export function useTreeHistoryKeys(paneRef: React.RefObject<HTMLElement | null>, onKey: (key: 'undo' | 'redo') => void): void {
  const latest = useRef(onKey)
  latest.current = onKey
  useEffect(() => {
    let inTree = false
    const inPane = (t: EventTarget | null): boolean => t instanceof Node && !!paneRef.current?.contains(t)
    const onFocusIn = (e: FocusEvent): void => {
      inTree = inPane(e.target)
    }
    const onDown = (e: MouseEvent): void => {
      if (!inPane(e.target)) inTree = false
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!inTree || document.activeElement !== document.body) return
      const key = historyKeyOf(e)
      if (!key) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) latest.current(key)
    }
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [paneRef])
}
