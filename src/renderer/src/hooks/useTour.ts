import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { placeCard, scrollNeed, shouldAutoStart, shouldManualStart, spotlightRect, tourProgress, type Available, type Rect } from '../guide/tour'
import { TOUR_STEPS } from '../guide/tourSteps'
import type { TourSide, TourStep, TourTarget } from '../guide/types'
import { api } from '../lib/api'
import { useTourStore } from '../store/tour'
import { useOpenMotion } from './useOpenMotion'

/** 看板画好了：有「进行中 / 历史作业」那一组（没有课程时看板是首次使用的引导清单，没有它） */
const BOARD_READY = '[aria-label="作业分类"]'
/** 条件都满足后再等这么久才开始（换页面的淡入放完、卡片读出来，目标不再挪） */
const SETTLE_MS = 500
/** 多久看一次（等着开始时看条件；放着时重新量目标的位置：目标挪了、变了大小、不见了） */
const POLL_MS = 300

/** 页面上看得见的这个目标（有 text 时要文字正好是它）；没有返回 null */
export function findTarget(t: TourTarget): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(t.selector))) {
    if (t.text !== undefined && el.textContent?.trim() !== t.text) continue
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el
  }
  return null
}

/** el 看得见的范围（上下）：窗口，和外面每一层能滚动的容器露出来的部分（如顶栏下面的内容区；只裁掉溢出、不能滚的不算，不去滚它） */
function visibleBox(el: HTMLElement): { top: number; bottom: number } {
  let top = 0
  let bottom = window.innerHeight
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY
    if (oy !== 'auto' && oy !== 'scroll') continue
    const r = p.getBoundingClientRect()
    top = Math.max(top, r.top + p.clientTop)
    bottom = Math.min(bottom, r.top + p.clientTop + p.clientHeight)
  }
  return { top, bottom }
}

/** 这一步现在能不能放：没有目标的总能放，有目标的要页面上看得见 */
export const stepAvailable: Available = (s) => !s.target || !!findTarget(s.target)

/** 开着 antd 的弹窗（新版本提示、老师的评语…）：先不开始，等它关了；放着的时候弹出来就先停下（见 useTour） */
function modalOpen(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-wrap')).some((el) => getComputedStyle(el).display !== 'none')
}

/**
 * 什么时候开始：第一次打开（主进程说还没放过）时等到在看板上、看板画好、没有弹窗挡着；「重新看一遍引导」、被弹窗打断后接着放：
 * 回到看板、没有弹窗就开始。开始时记下放过了（每个人只自动放一次，中途退出也不再放）
 */
function useTourStarter(): void {
  const { pathname } = useLocation()
  const pending = useTourStore((s) => s.pending)
  const running = useTourStore((s) => s.status.running)
  useEffect(() => {
    let alive = true
    api.guide.state().then(
      (s) => {
        if (alive && s.autoTour) useTourStore.getState().request('auto')
      },
      (err) => console.error('guide.state failed', err)
    )
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (!pending || running) return
    const since = Date.now()
    let readyAt: number | null = null
    const tick = (): void => {
      const info = { onBoard: pathname === '/', boardReady: !!document.querySelector(BOARD_READY), modalOpen: modalOpen() }
      const ok = pending === 'auto' ? shouldAutoStart({ ...info, autoTour: true, running: false }) : shouldManualStart({ ...info, waitedMs: Date.now() - since })
      if (!ok) {
        readyAt = null
        return
      }
      readyAt ??= Date.now()
      if (Date.now() - readyAt < SETTLE_MS) return
      clearInterval(timer)
      useTourStore.getState().act('start', stepAvailable)
      api.guide.markTourSeen().catch((err) => console.error('guide.markTourSeen failed', err))
    }
    const timer = setInterval(tick, POLL_MS)
    tick()
    return () => clearInterval(timer)
  }, [pending, running, pathname])
}

type CardPlace = { left: number; top: number; side: TourSide | 'center' }
interface Geometry {
  /** 亮出来的框；null = 这一步不指着什么，整个界面都盖上 */
  spot: Rect | null
  card: CardPlace
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5
const sameRect = (a: Rect | null, b: Rect | null): boolean =>
  a === b || (!!a && !!b && near(a.left, b.left) && near(a.top, b.top) && near(a.width, b.width) && near(a.height, b.height))
const sameGeo = (a: Geometry | null, b: Geometry): boolean =>
  !!a && sameRect(a.spot, b.spot) && near(a.card.left, b.card.left) && near(a.card.top, b.card.top) && a.card.side === b.card.side

export interface TourView {
  /** 挂不挂：放着，或者正在淡出（放完才拿掉） */
  shown: boolean
  open: boolean
  /** 挂在最外层：它自己的淡出放完了 */
  onTransitionEnd(e: React.TransitionEvent): void
  /** 现在这一步（关的时候停在最后那一步） */
  step: TourStep | null
  progress: { pos: number; total: number; isFirst: boolean; isLast: boolean }
  /** 位置还没量出来时为 null（先不显示） */
  geometry: Geometry | null
  /** 第一次放好位置之后才加过渡（不然框和卡片从左上角滑过来） */
  placed: boolean
  cardRef: React.RefObject<HTMLDivElement | null>
  next(): void
  prev(): void
  close(): void
}

/**
 * 引导的界面逻辑（样子在 components/guide/GuideTour）：量目标的位置、放卡片，键盘（Esc 关、← → 换一步、Tab 只在卡片里转），
 * 焦点（开始时放到卡片上、Enter 是下一步，结束后回到原来的地方），目标不见了跳到下一步，弹出了别的弹窗先停下、关了接着放。
 * 开、关都有淡入淡出（useOpenMotion），减少动态效果时直接没了
 */
export function useTour(): TourView {
  useTourStarter()
  const status = useTourStore((s) => s.status)
  const act = useTourStore((s) => s.act)
  const open = status.running
  const motion = useOpenMotion(open)
  const lastIndex = useRef(0)
  if (status.running) lastIndex.current = status.index
  const step = motion.shown ? (TOUR_STEPS[lastIndex.current] ?? null) : null
  const cardRef = useRef<HTMLDivElement>(null)
  const [geometry, setGeometry] = useState<Geometry | null>(null)
  const [placed, setPlaced] = useState(false)

  const measure = useCallback(() => {
    if (!open || !step) return
    const view = { width: window.innerWidth, height: window.innerHeight }
    const el = step.target ? findTarget(step.target) : null
    if (step.target && !el) {
      act('recheck', stepAvailable)
      return
    }
    const r = el?.getBoundingClientRect()
    const spot = r ? spotlightRect({ left: r.left, top: r.top, width: r.width, height: r.height }, view) : null
    const c = cardRef.current
    const card = placeCard(spot, { width: c?.offsetWidth ?? 320, height: c?.offsetHeight ?? 160 }, view, step.side)
    const next = { spot, card }
    setGeometry((g) => (sameGeo(g, next) ? g : next))
  }, [open, step, act])

  // 换了一步：目标没有完整露出来（看板往下滚过，被顶栏挡住了、在窗口外面）先滚进来，再马上量（在画出来之前，卡片不会在旧位置闪一下）
  useLayoutEffect(() => {
    if (!open || !step?.target) return
    const el = findTarget(step.target)
    const r = el?.getBoundingClientRect()
    const block = el && r ? scrollNeed(r, visibleBox(el)) : null
    if (el && block) el.scrollIntoView({ block })
  }, [open, step])
  useLayoutEffect(() => measure(), [measure])
  useEffect(() => {
    if (!open) return
    const timer = setInterval(measure, POLL_MS)
    window.addEventListener('resize', measure)
    return () => {
      clearInterval(timer)
      window.removeEventListener('resize', measure)
    }
  }, [open, measure])
  // 放着的时候弹出了弹窗（启动时的刷新带来「老师给了新的评语」、新版本下载好了…）：antd 的弹窗在遮罩下面看不见，还会把焦点抢进去
  // （以为按的是「下一步」，按到的是看不见的按钮）。先停下让它露出来，弹窗都关了再从这一步接着放（useTourStarter、store/tour 的 pause）
  useEffect(() => {
    if (!open) return
    const check = (): void => {
      if (modalOpen()) useTourStore.getState().pause()
    }
    const timer = setInterval(check, POLL_MS)
    check()
    return () => clearInterval(timer)
  }, [open])
  useEffect(() => {
    if (geometry && !placed) {
      const id = requestAnimationFrame(() => setPlaced(true))
      return () => cancelAnimationFrame(id)
    }
    return undefined
  }, [geometry, placed])
  // 完全拿掉之后忘掉位置：下次开始时重新放，不从上次的位置滑过来
  useEffect(() => {
    if (!motion.shown) {
      setGeometry(null)
      setPlaced(false)
    }
  }, [motion.shown])

  // 焦点：开始时记下原来在哪，放好后到卡片上（和 antd 的弹窗一样，按钮上不一直亮着焦点框）；结束后回去（被弹窗打断时不动，焦点留在弹窗里）
  useEffect(() => {
    if (!open) return
    const back = document.activeElement
    return () => {
      if (modalOpen()) return
      if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true })
    }
  }, [open])
  useEffect(() => {
    if (open && placed) cardRef.current?.focus({ preventScroll: true })
  }, [open, placed])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      const stop = (): void => {
        e.preventDefault()
        e.stopPropagation()
      }
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
      if (e.key === 'Escape') {
        stop()
        act('close', stepAvailable)
      } else if (plain && e.key === 'ArrowRight') {
        stop()
        act('next', stepAvailable)
      } else if (plain && e.key === 'ArrowLeft') {
        stop()
        act('prev', stepAvailable)
      } else if (plain && e.key === 'Enter' && document.activeElement === cardRef.current) {
        // 焦点在卡片上（刚放出来）时 Enter = 下一步；在按钮上时按钮自己处理
        stop()
        act('next', stepAvailable)
      } else if (e.key === 'Tab') {
        // 焦点只在卡片的几个按钮里转
        const items = Array.from(cardRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])
        if (!items.length) return
        stop()
        const i = items.indexOf(document.activeElement as HTMLElement)
        items[i < 0 ? (e.shiftKey ? items.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, act])

  return {
    shown: motion.shown,
    open,
    onTransitionEnd: motion.onTransitionEnd,
    step,
    progress: tourProgress(TOUR_STEPS, lastIndex.current, stepAvailable),
    geometry,
    placed,
    cardRef,
    next: () => act('next', stepAvailable),
    prev: () => act('prev', stepAvailable),
    close: () => act('close', stepAvailable)
  }
}
