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
 * 滑着的行带 data-moving（capture(key) 传了的那一行是 data-moving="top"）：样式据此铺上底色、那一行盖在别的行上面，滑过别的行时字不叠在一起。
 * 时长和缓动是 tokens.css 的 --ss-motion、--ss-ease；系统设置了「减少动态效果」时直接到位
 */
export function useReorderMotion(ref: React.RefObject<HTMLElement | null>): { capture(key?: string): void } {
  const before = useRef<{ tops: Map<string, number>; lift?: string } | null>(null)
  /** 每一行正在放的动画：上一次的还没放完又挪了，放完上一次的不去掉 data-moving */
  const running = useRef(new WeakMap<HTMLElement, Animation>())
  useLayoutEffect(() => {
    const prev = before.current
    if (!prev) return
    before.current = null
    const ms = motionMs()
    if (ms <= 0) return
    const easing = getComputedStyle(document.documentElement).getPropertyValue('--ss-ease').trim() || 'ease-out'
    for (const el of ref.current?.querySelectorAll<HTMLElement>('[data-motion-key]') ?? []) {
      const from = prev.tops.get(el.dataset.motionKey!)
      const dy = from === undefined ? 0 : from - el.getBoundingClientRect().top
      if (Math.abs(dy) < 1 || typeof el.animate !== 'function') continue
      const anim = el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: ms, easing })
      running.current.set(el, anim)
      el.dataset.moving = el.dataset.motionKey === prev.lift ? 'top' : ''
      const done = (): void => {
        if (running.current.get(el) !== anim) return
        running.current.delete(el)
        delete el.dataset.moving
      }
      anim.addEventListener('finish', done)
      anim.addEventListener('cancel', done)
    }
  })
  return {
    /** key：挪的是哪一行（它盖在别的行上面）；不传 = 好几行一起挪 */
    capture(key) {
      before.current = { tops: measure(ref.current), lift: key }
    }
  }
}
