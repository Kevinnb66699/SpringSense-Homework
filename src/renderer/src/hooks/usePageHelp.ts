import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { helpPageOf, PAGE_HELP } from '../guide/pageHelp'
import type { PageHelp } from '../guide/types'

export interface PageHelpControl {
  /** 现在这一页的帮助 */
  help: PageHelp
  open: boolean
  setOpen(open: boolean): void
  /** 「打开完整使用指南」：关上弹层，到指南页并滚到这一页的那一部分（模块或小节） */
  openGuide(): void
  /** 挂在按钮和弹层上：Esc 关上；弹层里按 Tab 出去也关上 */
  onKeyDown(e: React.KeyboardEvent): void
  /** 顶栏的「?」按钮 */
  buttonRef: React.RefObject<HTMLButtonElement | null>
  /** 弹层（role=dialog） */
  popRef: React.RefObject<HTMLDivElement | null>
  /** 弹层里的「打开完整使用指南」：用键盘打开时焦点放到这里 */
  linkRef: React.RefObject<HTMLButtonElement | null>
}

/**
 * 顶栏「?」的逻辑（样子在 components/guide/HelpButton）：按路径挑这一页的帮助，换了页面就关上。
 * 键盘：Tab 到「?」上按 Enter / 空格打开时焦点放进弹层（弹层挂在 body 最后，不然要 Tab 过整个页面才到）；
 * Esc 关上、焦点回到「?」；弹层里 Tab 出去也关上，接着从「?」往后走（Shift+Tab 停在「?」上）。用鼠标点开的不动焦点
 */
export function usePageHelp(): PageHelpControl {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [open, setOpenState] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const linkRef = useRef<HTMLButtonElement>(null)
  /** 这次是用键盘打开的（按的时候「?」是 :focus-visible，同 useHint） */
  const viaKeys = useRef(false)
  const setOpen = (o: boolean): void => {
    if (o) viaKeys.current = !!buttonRef.current?.matches(':focus-visible')
    // 焦点在弹层里时关上：先回到「?」（弹层拿掉后焦点不会丢到 body 上）
    else if (popRef.current?.contains(document.activeElement)) buttonRef.current?.focus({ preventScroll: true })
    setOpenState(o)
  }
  useEffect(() => setOpenState(false), [pathname])
  useEffect(() => {
    if (!open || !viaKeys.current) return
    // 等弹层挂上
    const id = requestAnimationFrame(() => linkRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(id)
  }, [open])
  const help = PAGE_HELP[helpPageOf(pathname)]
  return {
    help,
    open,
    setOpen,
    openGuide: () => {
      setOpen(false)
      navigate('/guide', { state: { anchor: help.anchor } })
    },
    onKeyDown: (e) => {
      if (e.key === 'Escape' && open) {
        e.stopPropagation()
        setOpen(false)
      } else if (e.key === 'Tab' && open && popRef.current?.contains(e.target as Node)) {
        // 不拦下 Tab：焦点先回到「?」，浏览器再从它往后走；Shift+Tab 拦下，停在「?」上
        if (e.shiftKey) e.preventDefault()
        setOpen(false)
      }
    },
    buttonRef,
    popRef,
    linkRef
  }
}
