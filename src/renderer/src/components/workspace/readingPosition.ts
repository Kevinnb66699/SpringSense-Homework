// 编辑区里一个文件读到哪了：量出滚到哪、光标在哪，再打开时滚回去（记在哪见 hooks/useReadingPositions.ts）。
// 还原时直接设 scrollTop（不平滑滚动），内容还在变高（图片、公式晚一点才撑开）时每帧跟上，用户自己一动就停
import type { ReadingPosition } from '@shared/types'
import { HOST as MERMAID, LEAVING as MERMAID_LEAVING, mermaidPending } from './markdownMermaid'
import { mathFallbackPending } from './mathFallback'

export type ScrollView = 'edit' | 'read' | 'code'

/**
 * 内容高度这么多帧没变（图片也都载入了，也没有 KaTeX 渲染不了的公式在等 MathJax、没有 Mermaid 图在第一次画）就算稳定了。
 * MathJax 第一次要载入、解析 1.8MB 的脚本（快的电脑上也要几十毫秒，慢的更久），光等 10 帧（120Hz 的屏幕上只有 83ms）不一定等得到它换上
 */
const SETTLE_FRAMES = 10
/** 最多跟这么久（图片一直载不完时） */
const SETTLE_MAX_MS = 3000
/** 这些输入表示用户自己在动（滚、点、按键）：不再跟着还原 */
const USER_INPUTS = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const

const TEXT = 3
const ELEMENT = 1

/**
 * 还原到哪（scrollTop）：同一种视图里块数没变时按原来的位置——Markdown 按原来顶上那一块（blockTop 量出它现在在哪），
 * 代码按原来的 px；视图不一样（作业说明预览 ↔ 编辑器）、内容变了（块数不同）时按比例
 */
export function restoreTop(
  saved: ReadingPosition,
  now: { view: ScrollView; count: number; height: number; blockTop?(i: number): number | null }
): number {
  const top = saved.top ?? 0
  if (saved.view === now.view && saved.count === now.count) {
    if (saved.block === undefined || !now.blockTop) return top
    const y = now.blockTop(saved.block)
    if (y !== null) return y + (saved.offset ?? 0)
  }
  return saved.height ? (top / saved.height) * now.height : 0
}

/** el 在滚动区内容里的位置（px，从内容最上面算，和滚到哪无关） */
export function blockTop(scroller: Element, el: Element): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
}

/** 滚动区顶上是哪一块（第一块底边在顶上之下的；块从上到下排，二分查找），往下滚进去了多少 px */
export function anchorOf(scroller: Element, blocks: ArrayLike<Element>): { block: number; offset: number } | null {
  if (!blocks.length) return null
  const top = scroller.scrollTop
  const base = scroller.getBoundingClientRect().top - top
  let lo = 0
  let hi = blocks.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].getBoundingClientRect().bottom - base > top) hi = mid
    else lo = mid + 1
  }
  return { block: lo, offset: top - (blocks[lo].getBoundingClientRect().top - base) }
}

/** 从现在起用户自己动了没有（滚、点、按键）：返回的函数停止监听，给出动没动 */
export function watchInput(): () => boolean {
  let moved = false
  const mark = (): void => {
    moved = true
  }
  for (const t of USER_INPUTS) window.addEventListener(t, mark, true)
  return () => {
    for (const t of USER_INPUTS) window.removeEventListener(t, mark, true)
    return moved
  }
}

/** 等 el 看得见（切到它的标签，从 display: none 变成有大小）时调用 fn 一次；返回取消函数 */
export function whenShown(el: Element, fn: () => void): () => void {
  const ro = new ResizeObserver(() => {
    if (!el.clientHeight) return
    ro.disconnect()
    fn()
  })
  ro.observe(el)
  return () => ro.disconnect()
}

/**
 * 把 scroller 滚到 target()：马上滚一次，之后内容还在变高时每帧跟上，直到内容高度稳定（图片都载入了）或到了时限；
 * 这期间用户自己滚、点、按键了就停（不和用户抢）。藏着（标签没切过来）时先等着——等的时候点标签、按键不算，看得见了再开始。done：停下时调用
 */
export function settleScroll(scroller: HTMLElement, target: () => number, done?: () => void): () => void {
  let frame = 0
  let unwatch: (() => void) | null = null
  let start = 0
  let last = -1
  let stable = 0
  let over = false
  const listen = (on: boolean): void => {
    for (const t of USER_INPUTS) {
      if (on) window.addEventListener(t, stop, true)
      else window.removeEventListener(t, stop, true)
    }
  }
  const stop = (): void => {
    if (over) return
    over = true
    cancelAnimationFrame(frame)
    unwatch?.()
    listen(false)
    done?.()
  }
  const step = (): void => {
    if (!scroller.isConnected) return stop()
    if (!scroller.clientHeight) {
      listen(false)
      unwatch = whenShown(scroller, () => {
        unwatch = null
        begin()
      })
      return
    }
    const t = Math.max(0, target())
    if (Math.abs(scroller.scrollTop - t) >= 1) scroller.scrollTop = t
    const h = scroller.scrollHeight
    stable = h === last && Array.from(scroller.querySelectorAll('img'), (i) => i.complete).every(Boolean) && !mathFallbackPending(scroller) && !mermaidPending(scroller) ? stable + 1 : 0
    last = h
    if (stable >= SETTLE_FRAMES || performance.now() - start > SETTLE_MAX_MS) return stop()
    frame = requestAnimationFrame(step)
  }
  const begin = (): void => {
    start = performance.now()
    stable = 0
    if (scroller.clientHeight) listen(true)
    step()
  }
  begin()
  return stop
}

/**
 * Markdown 编辑器、作业说明预览：内容画好之后调用。记着位置的话滚回去（见 settleScroll），之后每次滚动、内容变了都记下读到哪（还原期间不记）。
 * blocks：内容的块（段落、标题、公式…）所在的元素。返回停止函数
 */
export function followScroll(
  scroller: HTMLElement,
  blocks: HTMLElement,
  view: 'edit' | 'read',
  saved: ReadingPosition | null,
  save: (p: ReadingPosition) => void
): () => void {
  let restoring = false
  const onScroll = (): void => {
    // 藏起来时量不出来
    if (restoring || !scroller.clientHeight) return
    const a = anchorOf(scroller, blocks.children)
    save({ view, top: scroller.scrollTop, height: scroller.scrollHeight, count: blocks.children.length, ...a })
  }
  scroller.addEventListener('scroll', onScroll, { passive: true })
  // 内容变了（打字、回车、粘贴、删掉几段）不一定会滚动：块数、顶上是哪一块也跟着记，一帧最多一次
  let frame = 0
  const changed = new MutationObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(onScroll)
  })
  changed.observe(blocks, { childList: true, subtree: true, characterData: true })
  let cancel = (): void => {}
  if (saved?.top) {
    restoring = true
    cancel = settleScroll(
      scroller,
      () =>
        restoreTop(saved, {
          view,
          count: blocks.children.length,
          height: scroller.scrollHeight,
          blockTop: (i) => {
            const b = blocks.children[i]
            return b ? blockTop(scroller, b) : null
          }
        }),
      () => (restoring = false)
    )
  }
  return () => {
    cancel()
    changed.disconnect()
    cancelAnimationFrame(frame)
    scroller.removeEventListener('scroll', onScroll)
  }
}

/** 块（段落、标题、列表项、表格的格子…）：每块开头多算一个字（像换行），上一段末尾和下一段开头数出来才不一样 */
const BLOCKS = new Set(['P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'DIV', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'HR'])
const isBlock = (n: Node): boolean => n.nodeType === ELEMENT && BLOCKS.has((n as Element).tagName)
/** <br>（⇧↵ 的换行）算一个字：这一行末尾和下一行开头数出来才不一样 */
const isBreak = (n: Node): boolean => n.nodeType === ELEMENT && (n as Element).tagName === 'BR'
/**
 * Vditor 画出来的预览（公式、代码高亮、HTML）不数：只是显示，光标放不进去；公式是打开之后才画好的（KaTeX），
 * 画好前后里面的字不一样多，数了的话记下时、放回去时数出来的位置会差好几段。Mermaid 的图（markdownMermaid.ts，没有字的 div）也不数：
 * 不然每张图多算一个字，有没有图（以前的版本记下的位置、还没画好）数出来不一样，还会把光标放进图里
 */
const isPreview = (n: Node): boolean => n.nodeType === ELEMENT && ['vditor-ir__preview', MERMAID, MERMAID_LEAVING].some((c) => (n as Element).classList.contains(c))

/** root 里 (node, offset) 这个位置前面一共有几个字（按文档顺序数文字节点里的字，每块开头、每个 <br> 多算一个；注释、预览里的不算） */
export function textOffset(root: Node, node: Node, offset: number): number {
  let count = 0
  const visit = (n: Node): boolean => {
    if (n.nodeType === TEXT) {
      count += n === node ? offset : (n as Text).data.length
      return n === node
    }
    // 位置在预览里（不该有）：算在它开头
    if (isPreview(n)) return n.contains(node)
    if (isBreak(n)) {
      if (n === node) return true
      count++
      return false
    }
    if (n !== root && isBlock(n)) count++
    let i = 0
    for (let c = n.firstChild; c; c = c.nextSibling, i++) {
      if (n === node && i === offset) return true
      if (visit(c)) return true
    }
    return n === node
  }
  visit(root)
  return count
}

/** root 里第 offset 个字在哪（和 textOffset 反过来）；超出了放到最后，一个字都没有时放到 root 开头 */
export function textPoint(root: Node, offset: number): { node: Node; offset: number } {
  let left = Math.max(0, Math.floor(offset))
  let last: { node: Node; offset: number } = { node: root, offset: 0 }
  const visit = (n: Node): { node: Node; offset: number } | null => {
    if (n.nodeType === TEXT) {
      const len = (n as Text).data.length
      if (left <= len) return { node: n, offset: left }
      left -= len
      last = { node: n, offset: len }
      return null
    }
    if (isPreview(n)) return null
    if (isBreak(n) && n.parentNode) {
      let i = 0
      for (let s = n.previousSibling; s; s = s.previousSibling) i++
      // 正好在 <br> 前面（这一行是从它开始的），不然放到它后面：下一行的开头，不是这一行的末尾（后面是字时放到字的开头，和浏览器自己放的一样）
      if (!left) return { node: n.parentNode, offset: i }
      left--
      last = { node: n.parentNode, offset: i + 1 }
      if (left) return null
      return n.nextSibling?.nodeType === TEXT ? { node: n.nextSibling, offset: 0 } : last
    }
    if (n !== root && isBlock(n)) {
      if (left > 0) left--
      // 没有字的块（空段落）：放到它里面
      if (!left && !n.textContent) return { node: n, offset: 0 }
    }
    for (let c = n.firstChild; c; c = c.nextSibling) {
      const p = visit(c)
      if (p) return p
    }
    return null
  }
  return visit(root) ?? last
}

/** caret（两头各第几个字）在 root 里对应的 Range（开头在前） */
export function caretRange(root: Node, caret: { anchor: number; head: number }): Range {
  const a = textPoint(root, Math.min(caret.anchor, caret.head))
  const b = textPoint(root, Math.max(caret.anchor, caret.head))
  const range = document.createRange()
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset)
  return range
}

/** 把选区放到 caret（方向照原来的）；root 是可编辑的元素时浏览器会把焦点给它 */
export function selectCaret(root: Node, caret: { anchor: number; head: number }): void {
  const a = textPoint(root, caret.anchor)
  const h = textPoint(root, caret.head)
  window.getSelection()?.setBaseAndExtent(a.node, a.offset, h.node, h.offset)
}

/** 选区在 root 里时，两头各是第几个字；不在 root 里是 null */
export function caretOf(root: Node, sel: Selection | null): { anchor: number; head: number } | null {
  if (!sel?.anchorNode || !sel.focusNode || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null
  return { anchor: textOffset(root, sel.anchorNode, sel.anchorOffset), head: textOffset(root, sel.focusNode, sel.focusOffset) }
}
