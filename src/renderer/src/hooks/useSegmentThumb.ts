import { useLayoutEffect } from 'react'

/** 每种分段开关现在选中的是第几个 */
const lastActive = new Map<string, number>()
/** 每种分段开关最近一次换选中：从哪一格换到哪一格、什么时候 */
const lastChange = new Map<string, { from: number; to: number; at: number }>()
/** 换选中之后这么久之内新挂上（或跟着换）的开关都从原来那一格滑过来 */
const CHANGE_WINDOW = 500

/**
 * 分段开关（如「即时渲染 | 源码 + 预览」）里滑动的选中底色（规则 6）：group 里 [data-seg-thumb] 是底色，[data-seg] 是各个按钮。
 * 选中的变了就从原来那一格滑到新的一格（过渡在 CSS 里，用 motion tokens，减少动态效果时为 0）。
 * 换模式时每个 Markdown 标签的工具条都整个换成新的（开关是新挂上的），而且一次换好几个（没在看的标签、分栏时的两栏）：
 * 所以记的是「这一次从哪一格换到哪一格」，同一次里挂上的开关都从原来那一格滑过来，不会被先挂上的那个改掉。
 * 开关宽度变了（工具条窄了只剩图标、没在看的标签显示出来）直接放到位，不滑
 */
export function useSegmentThumb(group: React.RefObject<HTMLElement | null>, active: number, name: string): void {
  useLayoutEffect(() => {
    const el = group.current
    const thumb = el?.querySelector<HTMLElement>('[data-seg-thumb]')
    if (!el || !thumb) return
    const place = (i: number, slide: boolean): void => {
      const b = el.querySelectorAll<HTMLElement>('[data-seg]')[i]
      if (!b) return
      thumb.style.transition = slide ? '' : 'none'
      thumb.style.width = `${b.offsetWidth}px`
      thumb.style.transform = `translateX(${b.offsetLeft}px)`
    }
    const now = performance.now()
    const known = lastActive.get(name)
    if (known !== undefined && known !== active) lastChange.set(name, { from: known, to: active, at: now })
    lastActive.set(name, active)
    const change = lastChange.get(name)
    const from = change && change.to === active && now - change.at < CHANGE_WINDOW ? change.from : undefined
    // 看不见的（没在看的标签，宽度是 0）量不出位置：直接放，显示出来时再放到位
    if (from !== undefined && el.offsetWidth) {
      place(from, false)
      // 先排一次版，让底色停在原来那一格，再滑过去
      void thumb.offsetWidth
      place(active, true)
    } else place(active, false)
    let width = el.offsetWidth
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth === width) return
      width = el.offsetWidth
      place(active, false)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [group, active, name])
}
