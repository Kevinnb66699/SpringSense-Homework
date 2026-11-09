// 第一次打开时的引导（逻辑部分，不碰 DOM，方便测试）：一步一步亮出界面上真的按钮和栏目，上一步 / 下一步 / 跳过，Esc 关掉。
// 目标不在页面上的步骤跳过（没有课程时的筛选、「添加作业」，还没有的导航项）；没有目标的步骤（欢迎）放在窗口中间。
// 「在不在」由界面每次问一遍（available），所以页面后来才画出来的目标、中途不见了的目标都按当时的样子算。
import type { TourSide, TourStep } from './types'

/** 引导没在放，或者放到第 index 步（steps 里的下标） */
export type TourStatus = { running: false } | { running: true; index: number }

export type TourAction = 'start' | 'next' | 'prev' | 'close' | 'recheck'

/** 这一步现在能不能放：没有目标的总能放，有目标的要目标在页面上 */
export type Available = (step: TourStep) => boolean

/** 从 from 开始往 dir 方向找第一个能放的步骤（含 from）；没有返回 -1 */
export function findStep(steps: readonly TourStep[], from: number, dir: 1 | -1, available: Available): number {
  for (let i = from; i >= 0 && i < steps.length; i += dir) if (available(steps[i])) return i
  return -1
}

/**
 * 按一下按钮之后到哪一步：
 * start 从第一个能放的开始（一个都没有就不放）；from 不是 0 时（中途被弹窗打断，接着放）从 from 开始往后找，后面没有就往前；
 * next 到后面第一个能放的，没有了就结束；prev 到前面第一个能放的，已经是第一个就不动；
 * close 结束（跳过、Esc、完成）；recheck：这一步的目标不见了，往后找能放的（后面没有就往前，都没有就结束）
 */
export function tourReducer(state: TourStatus, action: TourAction, steps: readonly TourStep[], available: Available, from = 0): TourStatus {
  const go = (i: number): TourStatus => (i < 0 ? { running: false } : { running: true, index: i })
  if (action === 'start') {
    const i = findStep(steps, from, 1, available)
    return go(i >= 0 ? i : findStep(steps, Math.min(from, steps.length) - 1, -1, available))
  }
  if (!state.running || action === 'close') return { running: false }
  const at = state.index
  if (action === 'next') return go(findStep(steps, at + 1, 1, available))
  if (action === 'prev') {
    const i = findStep(steps, at - 1, -1, available)
    return i < 0 ? state : go(i)
  }
  // recheck
  if (at < steps.length && available(steps[at])) return state
  const ahead = findStep(steps, at + 1, 1, available)
  return go(ahead >= 0 ? ahead : findStep(steps, Math.min(at, steps.length) - 1, -1, available))
}

/** 「第 pos 步，共 total 步」：只数现在能放的；isFirst / isLast：前面 / 后面还有没有能放的 */
export function tourProgress(steps: readonly TourStep[], index: number, available: Available): { pos: number; total: number; isFirst: boolean; isLast: boolean } {
  let pos = 0
  let total = 0
  steps.forEach((s, i) => {
    if (!available(s)) return
    total++
    if (i <= index) pos++
  })
  return { pos, total, isFirst: findStep(steps, index - 1, -1, available) < 0, isLast: findStep(steps, index + 1, 1, available) < 0 }
}

/** 自动放引导（第一次打开）：还没放过、在看板上、看板已经画出来了（有课程或手动作业，不是首次使用的引导清单）、没有别的弹窗挡着 */
export interface AutoStartInfo {
  autoTour: boolean
  running: boolean
  onBoard: boolean
  boardReady: boolean
  modalOpen: boolean
}
export function shouldAutoStart(i: AutoStartInfo): boolean {
  return i.autoTour && !i.running && i.onBoard && i.boardReady && !i.modalOpen
}

/** 「重新看一遍引导」：回到看板后，看板画好了，或者等了 waitMs 还没有（没有课程：只放导航栏、顶栏那几步）就开始 */
export function shouldManualStart(i: { onBoard: boolean; boardReady: boolean; modalOpen: boolean; waitedMs: number }, waitMs = 1500): boolean {
  return i.onBoard && !i.modalOpen && (i.boardReady || i.waitedMs >= waitMs)
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 换了一步时目标要不要先滚进来：box 是看得见的范围（窗口和外面每一层会滚动的容器露出来的部分的交集，如顶栏下面的内容区）。
 * 完整露出来了不滚；完全在外面的滚到中间；露出一部分的（被顶栏挡住了一截）滚到刚好露出来。比看得见的范围还高的只在完全看不见时滚
 */
export function scrollNeed(target: { top: number; bottom: number }, box: { top: number; bottom: number }): 'center' | 'nearest' | null {
  const outside = target.bottom <= box.top || target.top >= box.bottom
  if (outside) return 'center'
  const inside = target.top >= box.top - 0.5 && target.bottom <= box.bottom + 0.5
  return inside || target.bottom - target.top > box.bottom - box.top ? null : 'nearest'
}

/** 亮出来的框：目标四周留 pad，不超出窗口 */
export function spotlightRect(target: Rect, view: { width: number; height: number }, pad = 6): Rect {
  const left = Math.max(2, target.left - pad)
  const top = Math.max(2, target.top - pad)
  const right = Math.min(view.width - 2, target.left + target.width + pad)
  const bottom = Math.min(view.height - 2, target.top + target.height + pad)
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

const OPPOSITE: Record<TourSide, TourSide> = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' }

/**
 * 卡片放在哪：没有目标就在窗口正中；有目标先试 side，放不下试对面，再试另外两边；都放不下就放在空间最大的一边、挤进窗口里。
 * 沿着那条边的方向和目标的中间对齐，夹在窗口里（四周留 margin）
 */
export function placeCard(
  target: Rect | null,
  card: { width: number; height: number },
  view: { width: number; height: number },
  side: TourSide = 'bottom',
  gap = 14,
  margin = 16
): { left: number; top: number; side: TourSide | 'center' } {
  const clamp = (v: number, size: number, max: number): number => Math.max(margin, Math.min(v, max - size - margin))
  if (!target) return { left: Math.max(margin, (view.width - card.width) / 2), top: Math.max(margin, (view.height - card.height) / 2), side: 'center' }
  const room: Record<TourSide, number> = {
    right: view.width - (target.left + target.width) - gap - margin,
    left: target.left - gap - margin,
    bottom: view.height - (target.top + target.height) - gap - margin,
    top: target.top - gap - margin
  }
  const need = (s: TourSide): number => (s === 'left' || s === 'right' ? card.width : card.height)
  const order: TourSide[] = [side, OPPOSITE[side], ...(['right', 'bottom', 'left', 'top'] as TourSide[]).filter((s) => s !== side && s !== OPPOSITE[side])]
  const best = order.find((s) => room[s] >= need(s)) ?? order.reduce((a, b) => (room[b] - need(b) > room[a] - need(a) ? b : a))
  const cx = target.left + target.width / 2 - card.width / 2
  const cy = target.top + target.height / 2 - card.height / 2
  if (best === 'right') return { left: clamp(target.left + target.width + gap, card.width, view.width), top: clamp(cy, card.height, view.height), side: best }
  if (best === 'left') return { left: clamp(target.left - gap - card.width, card.width, view.width), top: clamp(cy, card.height, view.height), side: best }
  if (best === 'bottom') return { left: clamp(cx, card.width, view.width), top: clamp(target.top + target.height + gap, card.height, view.height), side: best }
  return { left: clamp(cx, card.width, view.width), top: clamp(target.top - gap - card.height, card.height, view.height), side: best }
}
