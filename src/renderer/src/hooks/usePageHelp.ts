import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { helpPageOf, PAGE_HELP } from '../guide/pageHelp'
import type { PageHelp } from '../guide/types'

export interface PageHelpControl {
  /** 现在这一页的帮助 */
  help: PageHelp
  open: boolean
  setOpen(open: boolean): void
  /** 「打开完整使用指南」：关上弹层，到指南页并滚到这一页的那一部分 */
  openGuide(): void
  /** 焦点在按钮或弹层里时按 Esc 关上 */
  onKeyDown(e: React.KeyboardEvent): void
}

/** 顶栏「?」的逻辑（样子在 components/guide/HelpButton）：按路径挑这一页的帮助，换了页面就关上 */
export function usePageHelp(): PageHelpControl {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [pathname])
  const help = PAGE_HELP[helpPageOf(pathname)]
  return {
    help,
    open,
    setOpen,
    openGuide: () => {
      setOpen(false)
      navigate('/guide', { state: { module: help.module } })
    },
    onKeyDown: (e) => {
      if (e.key === 'Escape' && open) {
        e.stopPropagation()
        setOpen(false)
      }
    }
  }
}
