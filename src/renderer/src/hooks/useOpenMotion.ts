import { useEffect, useState } from 'react'

/** 系统设置了「减少动态效果」 */
const reduceMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 动画的时长，毫秒：tokens.css 的 --ss-motion（展开 / 收起），token 可以换成 --ss-motion-fast（小的变化） */
export function motionMs(token = '--ss-motion'): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  const n = parseFloat(v)
  if (!Number.isFinite(n)) return 200
  return v.endsWith('ms') ? n : n * 1000
}

/** 缓动（tokens.css 的 --ss-ease），给 Element.animate 用 */
export function motionEase(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--ss-ease').trim() || 'ease-out'
}

interface State {
  open: boolean
  moving: boolean
}
const ended = (s: State): State => (s.moving ? { ...s, moving: false } : s)

export interface OpenMotion {
  /** 内容挂不挂：展开着，或者正在收起（收起的动画放完才拿掉） */
  shown: boolean
  /** 正在展开 / 收起：只在这期间加 CSS 过渡（拖动条拖的时候不能有），拖动条暂时不能拖 */
  moving: boolean
  /** 挂在做过渡的那个元素上：它自己的过渡放完了（里面元素的过渡冒上来的不算） */
  onTransitionEnd(e: React.TransitionEvent): void
}

/**
 * 栏、面板展开 / 收起的动画状态（逻辑部分；样子在 CSS 里：moving 时加过渡）。
 * open 变了就 moving，过渡放完（transitionend）结束；收起时内容留到放完再拿掉。系统设置了「减少动态效果」时直接变，不动。
 * 过渡没有正常结束（窗口没显示、被打断）时，过了时长也按结束算，不会一直卡在 moving。
 * still：open 在这次渲染里变了也不动，直接是最后的样子（比如重新载入时接过来的查找栏）
 */
export function useOpenMotion(open: boolean, still = false): OpenMotion {
  const [state, setState] = useState<State>({ open, moving: false })
  // open 变了：这次渲染就带上 moving（过渡要和宽度 / 高度的变化同时加上才会动）
  if (state.open !== open) setState({ open, moving: !still && !reduceMotion() })
  const moving = state.open === open ? state.moving : !still && !reduceMotion()

  useEffect(() => {
    if (!moving) return
    const timer = setTimeout(() => setState(ended), motionMs() + 200)
    return () => clearTimeout(timer)
  }, [moving, open])

  return {
    shown: open || moving,
    moving,
    onTransitionEnd: (e) => {
      if (e.target === e.currentTarget) setState(ended)
    }
  }
}
