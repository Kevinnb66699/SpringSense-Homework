import { useEffect, useRef, useState } from 'react'
import type { Group } from './useEditorTabs'

/** 按下后横着移动超过这么多像素才算拖动，不然是点击 */
const DRAG_START = 5
/** 拖到标签栏左右两头这么宽的地方时，标签栏往那边滚（标签多到要横向滚动时） */
const DRAG_EDGE = 32

/**
 * 拖动标签时松开会放到哪：标签栏里那一栏的第 gap 个空隙；或者编辑区上的一块（zone）——
 * half = 不分栏时编辑区的右半边（在右边打开），0 / 1 = 分栏时另一栏（挪过去，放到最后面）
 */
export type DropTarget = { group: Group; gap: number } | { zone: 'half' | Group }

/** 拖动时指针在哪：第几栏的标签栏上；编辑区上哪一栏（不分栏时 0 / 1 = 左半边 / 右半边）；别处是 null */
export type DragOver = { bar: Group } | { body: Group } | null

/**
 * 松开会放到哪：from = 拖出来的那一栏，split = 分成了两栏，canMove = 能挪到另一栏（左边只剩这一个标签时不能挪到右边：左边不能空着）；
 * gapIn(g) = 指针在 g 那一栏标签栏的第几个空隙（在原来那一栏里放回原来的位置算 null）。
 * 在标签栏上：放到那个空隙（挪不过去的另一栏不算）；在编辑区的另一栏上（不分栏时右半边）：挪过去；别处按指针横着的位置在原来那一栏里换顺序
 */
export function dropTargetOf(from: Group, split: boolean, canMove: boolean, over: DragOver, gapIn: (g: Group) => DropTarget | null): DropTarget | null {
  if (over && 'bar' in over) return over.bar === from || canMove ? gapIn(over.bar) : null
  if (over && over.body !== from && canMove) return split ? { zone: over.body } : { zone: 'half' }
  return gapIn(from)
}

interface Options {
  /** 两栏的标签栏（role=tablist 那个元素，里面的标签带 data-tab-path；它的父元素是这一栏标签栏那一整条） */
  bars: React.RefObject<[HTMLDivElement | null, HTMLDivElement | null]>
  /** 编辑区 */
  body: React.RefObject<HTMLDivElement | null>
  /** 分成了两栏 */
  split: boolean
  canOpenRight(path: string): boolean
  /** 在同一栏里换顺序：放到第 gap 个空隙 */
  onMove(path: string, gap: number): void
  /** 放到另一栏：gap 不传放到最后面 */
  onMoveToGroup(path: string, group: Group, gap?: number): void
}

export interface TabDrag {
  /** 正在拖动的标签，和松开后会放到哪（null = 原来的位置，不显示竖线） */
  drag: { path: string; target: DropTarget | null } | null
  /** 在标签上按下（from = 它在哪一栏） */
  onTabPointerDown(e: React.PointerEvent<HTMLElement>, path: string, from: Group): void
}

/**
 * 拖动标签（逻辑部分；竖线、编辑区上的提示在组件里按 drag 画）：在标签上按下后横着移动超过 DRAG_START 才开始拖动；
 * 拖动时 drag.target 是松开会放到哪（见 dropTargetOf），拖到标签栏两头时标签栏往那边滚；松开时换位置 / 挪过去，按 Esc 取消。关闭按钮、中键照旧
 */
export function useTabDrag(opts: Options): TabDrag {
  const [drag, setDrag] = useState<TabDrag['drag']>(null)
  const dragEnd = useRef<(() => void) | null>(null)
  useEffect(() => () => dragEnd.current?.(), [])
  const live = useRef(opts)
  live.current = opts

  const onTabPointerDown = (e: React.PointerEvent<HTMLElement>, path: string, from: Group): void => {
    const bars = opts.bars.current
    if (e.button !== 0 || !bars[from] || (e.target as Element).closest('[data-tab-close]')) return
    const startX = e.clientX
    let x = startX
    let y = e.clientY
    let moving = false
    /** 按了 Esc：不换位置，松开前也不再跟着动 */
    let cancelled = false
    let target: DropTarget | null = null
    /** 指针在哪一栏的标签栏上（不在标签栏上时是拖出来的那一栏）：拖到两头时滚它 */
    let scrolling: Group = from
    let frame = 0
    const inside = (el: Element | null | undefined): boolean => {
      const r = el?.getBoundingClientRect()
      return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    }
    /** 指针在 group 那一栏标签栏的第几个空隙（按各标签的中线分，只看横着的位置）；在原来那一栏里放回原来的位置（它前后两个空隙）算 null */
    const gapIn = (group: Group): DropTarget | null => {
      const els = [...(bars[group]?.querySelectorAll<HTMLElement>('[data-tab-path]') ?? [])]
      let g = els.findIndex((el) => {
        const r = el.getBoundingClientRect()
        return x < r.left + r.width / 2
      })
      if (g < 0) g = els.length
      if (group !== from) return { group, gap: g }
      const at = els.findIndex((el) => el.dataset.tabPath === path)
      return at < 0 || g === at || g === at + 1 ? null : { group, gap: g }
    }
    const update = (): void => {
      const { split: two, canOpenRight, body } = live.current
      let over: DragOver = null
      const overBar = ([0, 1] as const).find((g) => (g === 0 || two) && inside(bars[g]?.parentElement))
      scrolling = overBar ?? from
      if (overBar !== undefined) over = { bar: overBar }
      else if (inside(body.current)) {
        const r = body.current!.getBoundingClientRect()
        // 指针在哪一栏上（分栏时按右边那栏的左边分；不分栏时按编辑区的中线分）
        const right = two ? x >= (bars[1]?.parentElement?.getBoundingClientRect().left ?? r.right) : x >= r.left + r.width / 2
        over = { body: right ? 1 : 0 }
      }
      const next = dropTargetOf(from, two, from === 1 || canOpenRight(path), over, gapIn)
      if (JSON.stringify(next) === JSON.stringify(target)) return
      target = next
      setDrag({ path, target })
    }
    // 拖到标签栏两头时一直往那边滚，边滚边更新竖线的位置
    const autoScroll = (): void => {
      const bar = bars[scrolling]
      const r = bar?.getBoundingClientRect()
      const step = !r || (target && 'zone' in target) ? 0 : x < r.left + DRAG_EDGE ? -8 : x > r.right - DRAG_EDGE ? 8 : 0
      if (bar && step) {
        bar.scrollLeft += step
        update()
      }
      frame = requestAnimationFrame(autoScroll)
    }
    const onMove = (ev: PointerEvent): void => {
      // 在窗口外面松开的（没收到 pointerup）：不换位置
      if (!(ev.buttons & 1)) return end()
      if (cancelled) return
      x = ev.clientX
      y = ev.clientY
      if (!moving) {
        if (Math.abs(x - startX) < DRAG_START) return
        moving = true
        document.body.style.cursor = 'grabbing'
        setDrag({ path, target: null })
        frame = requestAnimationFrame(autoScroll)
      }
      update()
    }
    /** 拖动的样子收起来（松开、Esc、取消） */
    const stop = (): void => {
      cancelAnimationFrame(frame)
      if (!moving) return
      document.body.style.cursor = ''
      setDrag(null)
    }
    const end = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', onKey, true)
      dragEnd.current = null
      stop()
    }
    const onUp = (): void => {
      if (moving) {
        // 拖过了：松开后的 click 不算点了标签（Esc 取消之后也是）
        const swallow = (ev: MouseEvent): void => {
          ev.stopPropagation()
          ev.preventDefault()
        }
        window.addEventListener('click', swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', swallow, true), 0)
        const p = live.current
        if (cancelled || !target) {
          // 没放到别处
        } else if ('zone' in target) p.onMoveToGroup(path, target.zone === 'half' ? 1 : target.zone)
        else if (target.group === from) p.onMove(path, target.gap)
        else p.onMoveToGroup(path, target.group, target.gap)
      }
      end()
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || !moving || cancelled) return
      ev.preventDefault()
      ev.stopPropagation()
      cancelled = true
      stop()
    }
    dragEnd.current?.()
    dragEnd.current = end
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', onKey, true)
  }

  return { drag, onTabPointerDown }
}
