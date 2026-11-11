import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { caretCell, placeCaretIn, runTableAction, TABLE_CHANGED, tableCellOf, type TableAction, type TableCell, type TableHost } from '../components/workspace/tableActions'
import { useOpenMotion, type OpenMotion } from './useOpenMotion'

interface BarState {
  open: boolean
  /** 光标所在的格子；收起时留着最后那一格（收起的动画放完前按钮照旧） */
  at: TableCell | null
  /** 在编辑器外层（wrap）里的位置 */
  top: number
  left: number
  /** 换到了另一张表格：位置的变化带过渡（跟着滚动时不带，不然跟不上） */
  smooth: boolean
}

interface MenuState {
  open: boolean
  /** 右键的那一格 */
  at: TableCell | null
  /** 打开时的光标：关掉菜单回到编辑区时放回去 */
  range: Range | null
  x: number
  y: number
  /** 量过大小、挪进编辑器里面了 */
  placed: boolean
}

export interface TableTools {
  bar: Omit<BarState, 'open'> & { open: boolean; motion: OpenMotion; ref: React.RefObject<HTMLDivElement | null> }
  menu: Omit<MenuState, 'range' | 'placed'> & { motion: OpenMotion; ref: React.RefObject<HTMLDivElement | null> }
  /** 在光标那一格（菜单开着时是右键的那一格）上做（tableActions.ts 的 runTableAction） */
  run(action: TableAction): void
  /** 菜单里的按键：↑ ↓ Home End 换一项，Esc / Tab 关掉、回到编辑区 */
  onMenuKeyDown(e: React.KeyboardEvent): void
}

const CLOSED_BAR: BarState = { open: false, at: null, top: 0, left: 0, smooth: false }
const CLOSED_MENU: MenuState = { open: false, at: null, range: null, x: 0, y: 0, placed: false }

/** 两次量到的是同一格、位置也一样（每次量都是新的对象） */
const sameCell = (a: TableCell | null, b: TableCell | null): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.cell === b.cell &&
    a.table === b.table &&
    a.row === b.row &&
    a.col === b.col &&
    a.header === b.header &&
    a.columns === b.columns &&
    a.align === b.align)

/**
 * Markdown 编辑器（即时渲染）表格的小工具条和右键菜单（逻辑部分；样子在 components/workspace/TableTools.tsx，做什么在 tableActions.ts）。
 * - 工具条：光标在表格格子里、编辑区有焦点（或者焦点在工具条、菜单上）时显示在表格上面，跟着滚动；表格上面放不下（滚出去了一截）时贴在编辑区顶上；
 *   表格整个滚出编辑区、光标离开表格、编辑区没有焦点时收起。出现 / 收起有动画（useOpenMotion，收起的动画放完才拿掉）。
 * - 右键菜单：只在表格的格子里右键时打开（表格外面照旧：编辑器没有右键菜单），打开时焦点在第一项；点外面、焦点到了外面时关掉（焦点留在那里），
 *   Esc / Tab、滚动编辑区、切到别的窗口时关掉并回到编辑区（光标放回右键时的地方）。
 * wrapRef：编辑器外层（工具条、菜单按它定位）；host()：编辑器准备好了时给出编辑区等；ready：编辑器好了没有
 */
export function useTableTools(wrapRef: React.RefObject<HTMLElement | null>, host: () => TableHost | null, ready: boolean): TableTools {
  const barRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef(host)
  hostRef.current = host
  const [bar, setBar] = useState<BarState>(CLOSED_BAR)
  const [menu, setMenu] = useState<MenuState>(CLOSED_MENU)
  const menuNow = useRef(menu)
  menuNow.current = menu
  const barMotion = useOpenMotion(bar.open)
  const menuMotion = useOpenMotion(menu.open)
  const frame = useRef(0)

  /** 量一次：光标在哪一格、表格在哪，工具条放哪 */
  const measure = useCallback((): void => {
    const root = hostRef.current()?.root
    const wrap = wrapRef.current
    const m = menuNow.current.open ? menuNow.current : null
    const focused = document.activeElement
    const active = !!root && (focused === root || !!m || !!barRef.current?.contains(focused))
    const at = !root || !active ? null : m?.at ? tableCellOf(root, m.at.cell) : caretCell(root)
    const hide = (): void => setBar((b) => (b.open ? { ...b, open: false, smooth: false } : b))
    if (!root || !wrap || !at) return hide()
    const t = at.table.getBoundingClientRect()
    const v = root.getBoundingClientRect()
    const w = wrap.getBoundingClientRect()
    const bw = barRef.current?.offsetWidth || 280
    const bh = barRef.current?.offsetHeight || 34
    // 表格整个滚出了编辑区
    if (t.bottom < v.top + bh + 8 || t.top > v.bottom - bh) return hide()
    const top = Math.round(Math.max(t.top - bh - 6, v.top + 6) - w.top)
    const left = Math.round(Math.max(v.left + 8, Math.min(t.left, v.right - bw - 16)) - w.left)
    setBar((b) => {
      if (b.open && sameCell(b.at, at) && b.top === top && b.left === left) return b
      // 原来那张表格不在了：是 Vditor 打字时把整张表格换成了新的（ir/input.ts），还是这一张，不滑
      return { open: true, at, top, left, smooth: b.open && !!b.at && b.at.table.isConnected && b.at.table !== at.table }
    })
  }, [wrapRef])
  const schedule = useCallback((): void => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(measure)
  }, [measure])

  /** 关掉菜单；back：回到编辑区，光标放回右键时的地方（菜单开着时选区不在编辑区里，见下面打开时） */
  const closeMenu = useCallback((back: boolean): void => {
    const m = menuNow.current
    if (!m.open) return
    setMenu({ ...m, open: false })
    menuNow.current = { ...m, open: false }
    const root = hostRef.current()?.root
    if (!back || !root) return
    root.focus({ preventScroll: true })
    const sel = getSelection()
    if (sel && m.range && m.at?.cell.isConnected && m.at.cell.contains(m.range.startContainer)) {
      sel.removeAllRanges()
      sel.addRange(m.range)
    }
  }, [])

  useEffect(() => {
    const root = ready ? hostRef.current()?.root : null
    if (!root) return
    const onScroll = (): void => {
      schedule()
      closeMenu(true)
    }
    // 表格的格子里右键：打开菜单。光标不在这一格里（选区在别处时右键）时放到点的地方
    const onContext = (e: MouseEvent): void => {
      const wrap = wrapRef.current
      const target = e.target instanceof Element ? e.target.closest('td, th') : null
      const at = target ? tableCellOf(root, target) : null
      if (!wrap || !at) return
      e.preventDefault()
      const sel = getSelection()
      if (caretCell(root)?.cell !== at.cell) {
        const r = document.caretRangeFromPoint(e.clientX, e.clientY)
        if (sel && r && at.cell.contains(r.startContainer)) {
          sel.removeAllRanges()
          sel.addRange(r)
        } else placeCaretIn(at.cell)
      }
      const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null
      const w = wrap.getBoundingClientRect()
      let { clientX: x, clientY: y } = e
      // 键盘打开的（⇧F10 等，没有鼠标位置）：放在光标下面
      if (!x && !y && range) {
        const r = range.getBoundingClientRect()
        x = r.left
        y = r.bottom
      }
      const next = { open: true, at, range, x: x - w.left, y: y - w.top, placed: false }
      menuNow.current = next
      setMenu(next)
      schedule()
    }
    // 切到别的窗口：关掉，回来时光标在编辑区里；焦点只是到了这个窗口里的 iframe（另一栏的 PDF 预览）时 document 还有焦点，不拉回来
    const onBlur = (): void => closeMenu(!document.hasFocus())
    const ro = new ResizeObserver(schedule)
    ro.observe(root)
    document.addEventListener('selectionchange', schedule)
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)
    root.addEventListener('scroll', onScroll, { passive: true })
    root.addEventListener(TABLE_CHANGED, schedule)
    root.addEventListener('contextmenu', onContext)
    window.addEventListener('resize', schedule)
    window.addEventListener('blur', onBlur)
    schedule()
    return () => {
      cancelAnimationFrame(frame.current)
      ro.disconnect()
      document.removeEventListener('selectionchange', schedule)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
      root.removeEventListener('scroll', onScroll)
      root.removeEventListener(TABLE_CHANGED, schedule)
      root.removeEventListener('contextmenu', onContext)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('blur', onBlur)
      setBar(CLOSED_BAR)
      menuNow.current = CLOSED_MENU
      setMenu(CLOSED_MENU)
    }
  }, [ready, schedule, closeMenu, wrapRef])

  // 工具条刚挂上：按它真的大小再量一次（画出来之前）
  useLayoutEffect(() => {
    if (barMotion.shown) measure()
  }, [barMotion.shown, measure])

  // 菜单刚打开：量大小，右边、下面放不下时往左挪、翻到上面，焦点放到第一项
  useLayoutEffect(() => {
    const el = menuRef.current
    const wrap = wrapRef.current
    if (!menu.open || menu.placed || !el || !wrap) return
    const x = Math.max(8, Math.min(menu.x, wrap.clientWidth - el.offsetWidth - 8))
    const y = menu.y + el.offsetHeight > wrap.clientHeight - 8 ? Math.max(8, menu.y - el.offsetHeight) : menu.y
    const next = { ...menu, x, y, placed: true }
    menuNow.current = next
    setMenu(next)
    el.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true })
    // 选区先拿出编辑区（关掉时放回去）：Vditor 改动后停顿一会儿记撤销时，看到选区在编辑区里就把它重新放一次，焦点跟着回到编辑区、菜单的键盘用不了
    // （node_modules/vditor/src/ts/undo/index.ts 的 addCaret）
    getSelection()?.removeAllRanges()
  }, [menu, wrapRef])

  // 菜单开着时点了外面：关掉（点的地方自己拿焦点）；点的是表格工具条时光标放回去，工具条照样对这一格做。
  // 没点鼠标、焦点到了菜单外面（⌘J 打开终端之类）：也关掉，焦点留在那里
  useEffect(() => {
    if (!menu.open) return
    const outside = (t: EventTarget | null): boolean => !(t instanceof Node && menuRef.current?.contains(t))
    const onDown = (e: MouseEvent): void => {
      const t = e.target instanceof Node ? e.target : null
      if (outside(t)) closeMenu(!!t && !!barRef.current?.contains(t))
    }
    const onFocus = (e: FocusEvent): void => {
      if (outside(e.target)) closeMenu(false)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('focusin', onFocus)
    }
  }, [menu.open, closeMenu])

  const run = (action: TableAction): void => {
    const h = hostRef.current()
    if (!h) return
    const m = menuNow.current.open ? menuNow.current : null
    if (m) closeMenu(true)
    const at = caretCell(h.root) ?? (m?.at ? tableCellOf(h.root, m.at.cell) : null)
    if (at) runTableAction(h, at, action)
    schedule()
  }

  const onMenuKeyDown = (e: React.KeyboardEvent): void => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])
    const i = items.indexOf(document.activeElement as HTMLElement)
    const go = (n: number): void => items[(n + items.length) % items.length]?.focus()
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Escape' || e.key === 'Tab') closeMenu(true)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return {
    bar: { ...bar, motion: barMotion, ref: barRef },
    menu: { open: menu.open, at: menu.at, x: menu.x, y: menu.y, motion: menuMotion, ref: menuRef },
    run,
    onMenuKeyDown
  }
}
