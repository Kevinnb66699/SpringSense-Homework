import { useLayoutEffect, useRef } from 'react'
import { motionMs } from './useOpenMotion'

/** 带 data-motion-key 的行现在在哪（屏幕上的 y） */
function measure(root: HTMLElement | null): Map<string, number> {
  const tops = new Map<string, number>()
  for (const el of root?.querySelectorAll<HTMLElement>('[data-motion-key]') ?? []) tops.set(el.dataset.motionKey!, el.getBoundingClientRect().top)
  return tops
}

/**
 * 列表里的行换了位置时滑过去（FLIP）：要挪之前调 capture() 记下各行的位置，下一次渲染完把挪了的行从原来的位置滑到新位置。
 * 行用 data-motion-key 认（换到另一组、重新挂上的也认得出）；没 capture 的渲染（打字、新建、删除）什么都不做。
 * 时长和缓动是 tokens.css 的 --ss-motion、--ss-ease；系统设置了「减少动态效果」时直接到位
 */
export function useReorderMotion(ref: React.RefObject<HTMLElement | null>): { capture(): void } {
  const before = useRef<Map<string, number> | null>(null)
  useLayoutEffect(() => {
    const prev = before.current
    if (!prev) return
    before.current = null
    const ms = motionMs()
    if (ms <= 0) return
    const easing = getComputedStyle(document.documentElement).getPropertyValue('--ss-ease').trim() || 'ease-out'
    for (const el of ref.current?.querySelectorAll<HTMLElement>('[data-motion-key]') ?? []) {
      const from = prev.get(el.dataset.motionKey!)
      const dy = from === undefined ? 0 : from - el.getBoundingClientRect().top
      if (Math.abs(dy) >= 1 && typeof el.animate === 'function') el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: ms, easing })
    }
  })
  return {
    capture() {
      before.current = measure(ref.current)
    }
  }
}
