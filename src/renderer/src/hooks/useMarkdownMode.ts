import { useEffect, useRef } from 'react'
import type { Group } from './useEditorTabs'
import { usePaneMarkdown, type MarkdownMode } from './useMarkdownPrefs'
import { motionEase, motionMs } from './useOpenMotion'

/**
 * 编辑区里的元素比这多时不复制一份来淡出（一千个约 4 毫秒：公式多的长文件有好几万个，复制一份、排一遍版要好几百毫秒，换模式会顿一下）：
 * 换好的编辑区淡入
 */
const GHOST_MAX = 10_000

/**
 * 换 Markdown 编辑模式时的交叉淡化：编辑区现在的样子复制一份（静态的 DOM：点不到、读屏读不到、没有编辑器在后面跑）盖在上面淡出，
 * 新的编辑器在下面换好。滚动区复制出来都在最上面，滚到和原来一样的地方。系统设置了「减少动态效果」时不做
 */
function crossFade(pane: HTMLElement): void {
  const ms = motionMs('--ss-motion-fast')
  if (!ms || !pane.parentElement) return
  const easing = motionEase()
  if (pane.getElementsByTagName('*').length > GHOST_MAX) {
    pane.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing })
    return
  }
  const ghost = pane.cloneNode(true) as HTMLElement
  ghost.inert = true
  ghost.setAttribute('aria-hidden', 'true')
  ghost.dataset.fading = ''
  ghost.style.pointerEvents = 'none'
  ghost.style.zIndex = '1'
  // 复制出来的「即时渲染 | 源码 + 预览」不显示：新工具条上同一个位置的开关自己把选中的底色滑过去（useSegmentThumb）
  ghost.querySelectorAll<HTMLElement>('[data-md-switch]').forEach((el) => (el.style.visibility = 'hidden'))
  pane.parentElement.appendChild(ghost)
  const from = pane.querySelectorAll('*')
  const to = ghost.querySelectorAll('*')
  from.forEach((el, i) => {
    if (!el.scrollTop && !el.scrollLeft) return
    to[i].scrollTop = el.scrollTop
    to[i].scrollLeft = el.scrollLeft
  })
  const done = (): void => ghost.remove()
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing, fill: 'forwards' }).finished.then(done, done)
}

/**
 * Markdown 的编辑模式（即时渲染 / 源码 + 预览）怎么换（逻辑部分，EditorTabs 用）：分成两栏时各换各的，同一栏里的 Markdown 标签一起换，记在本机（usePaneMarkdown）。
 * 换掉编辑器之前先把还没报告的内容记到标签上（flush：即时渲染的有约 1 秒延迟），新的编辑器打开的是最新的内容，未保存照旧（撤销记录不带过去）；
 * 光标两种编辑器数法不一样，各自只放回自己记的（ReadingPosition 的 caret.view），滚到哪按比例换算（readingPosition.ts）。
 * 这一栏看得见的编辑区交叉淡化；换的时候焦点在「即时渲染 | 源码 + 预览」上的，换好后放回同一栏新工具条的这个按钮上（旧的工具条整个换掉了）。
 * body：放各个标签编辑区的元素（每个标签一个带 data-pane 的子元素，data-group 是在哪一栏，没切过来的 display: none）
 */
export function useMarkdownMode(
  body: React.RefObject<HTMLElement | null>,
  flush: () => void
): { modes: [MarkdownMode, MarkdownMode]; switchMode(group: Group, mode: MarkdownMode): void } {
  const left = usePaneMarkdown(0)
  const right = usePaneMarkdown(1)
  /** 换的时候焦点在「即时渲染 | 源码 + 预览」上：在哪个标签的编辑区里、换成了哪种 */
  const modeFocus = useRef<{ pane: Element; mode: MarkdownMode } | null>(null)
  useEffect(() => {
    const at = modeFocus.current
    if (!at) return
    modeFocus.current = null
    Array.from(at.pane.querySelectorAll<HTMLElement>(`[data-md-mode="${at.mode}"]`))
      .find((el) => el.checkVisibility())
      ?.focus({ preventScroll: true })
  }, [left.mode, right.mode])

  return {
    modes: [left.mode, right.mode],
    switchMode(group, mode) {
      const md = group ? right : left
      if (mode === md.mode) return
      flush()
      // 这一栏看得见的 Markdown 编辑器（不算上次换模式还没淡出完的那一层）
      Array.from(body.current?.children ?? [])
        .filter(
          (el): el is HTMLElement =>
            el instanceof HTMLElement && 'pane' in el.dataset && el.dataset.group === String(group) && el.style.display !== 'none' && !('fading' in el.dataset) && !!el.querySelector('[data-md-mode]')
        )
        .forEach(crossFade)
      const at = document.activeElement instanceof Element && document.activeElement.closest('[data-md-mode]')
      const pane = at && at.closest('[data-pane]')
      modeFocus.current = pane ? { pane, mode } : null
      md.set({ mode })
    }
  }
}
