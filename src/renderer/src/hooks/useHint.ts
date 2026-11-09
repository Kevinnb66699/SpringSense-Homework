import { useEffect, useRef, useState } from 'react'

/** 鼠标移上去 / 移开多久之后才开、关（从按钮移到说明上时不会关掉） */
const ENTER_MS = 120
const LEAVE_MS = 180

export interface HintControl {
  open: boolean
  buttonRef: React.RefObject<HTMLButtonElement | null>
  popupRef: React.RefObject<HTMLDivElement | null>
  /** 挂在「?」按钮上 */
  button: {
    onMouseEnter(): void
    onMouseLeave(): void
    onFocus(e: React.FocusEvent<HTMLButtonElement>): void
    onBlur(): void
    onClick(): void
    onKeyDown(e: React.KeyboardEvent): void
  }
  /** 挂在说明上：鼠标在说明上时不关 */
  popup: { onMouseEnter(): void; onMouseLeave(): void }
  /** 收起（不管是悬停、Tab 过来还是点了固定住的）：弹层要关时调用（焦点不在「?」上按 Esc，见 HelpHint 的 onOpenChange） */
  close(): void
}

/**
 * 小「?」说明的开关（样子在 components/guide/HelpHint）：鼠标停上去就显示、移开就收起；点一下固定住（再点一下、点别处、Esc 收起）；
 * 用键盘 Tab 到它上面时也显示（Enter / 空格固定，Esc 收起）。焦点在别处（比如弹窗里的输入框）时按 Esc 先收起说明，再按一次才关弹窗
 */
export function useHint(): HintControl {
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const [pinned, setPinned] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const hoverLater = (v: boolean): void => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHover(v), v ? ENTER_MS : LEAVE_MS)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  // 固定住之后，点别处收起
  useEffect(() => {
    if (!pinned) return
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node
      if (buttonRef.current?.contains(t) || popupRef.current?.contains(t)) return
      setPinned(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [pinned])
  const open = hover || focus || pinned
  const closeAll = (): void => {
    clearTimeout(timer.current)
    setHover(false)
    setFocus(false)
    setPinned(false)
  }
  return {
    open,
    buttonRef,
    popupRef,
    button: {
      onMouseEnter: () => hoverLater(true),
      onMouseLeave: () => hoverLater(false),
      // 用键盘移过来的才显示（鼠标点的走 onClick）
      onFocus: (e) => {
        if (e.currentTarget.matches(':focus-visible')) setFocus(true)
      },
      onBlur: () => setFocus(false),
      onClick: () => {
        if (pinned) closeAll()
        else setPinned(true)
      },
      onKeyDown: (e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation()
          closeAll()
        }
      }
    },
    popup: { onMouseEnter: () => hoverLater(true), onMouseLeave: () => hoverLater(false) },
    close: closeAll
  }
}
