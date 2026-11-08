/**
 * 公式块（$$…$$）前后打字（#39）。Vditor 即时渲染里公式块显示成一个居中的公式，点公式左右两边（上下的空白），浏览器把光标放进公式的预览，
 * Vditor 再把它挪进公式原文的开头：光标到不了公式块的前后。公式块是列表项、引用里最后（最前）的东西时，前后也没有别的行可以挪过去，
 * 只能切到源码模式去写。watchMathCaret：
 * - 点公式左边（或公式框上面）：光标放到公式块前面的一行；点右边（或下面）：放到后面的一行。点在公式上照旧是改公式（Vditor 把光标放进原文）；
 * - 光标在公式原文的第一行按 ↑（在最开头按 ←）：到前面的一行；在最后一行按 ↓（在最后按 →）：到后面的一行。公式里别的按键照旧；
 * - 「前面 / 后面的一行」：同一个容器（列表项、引用、最外层）里紧挨着的段落、标题、列表项开头的字。没有（公式块是这个容器里最前 / 最后的，
 *   挨着的是代码块、公式块、表格、子列表……）就在这个容器里、公式块前面 / 后面新开一个空行（空段落，标上 GAP），光标在上面：
 *   不是新的列表项，也不在引用外面；
 * - 新开的空行没打字、光标离开了就去掉；保存时也不算（markdownMathLines.ts 的 dropEmptyGaps）：文件里不多出空行、「>」行。
 *   打了字就是这个容器里普通的一段（Vditor 重画时去掉标记），撤销时和打的字一起撤掉。
 * 新开、去掉空行是一下子的，和 Vditor 自己新开的空行一样，没有过渡。代码块的原文一直看得见，点它就是改代码，不用这些。
 */

/** 公式块前后新开的空行（段落）的标记 */
export const GAP = 'data-math-gap'

const MATH = '.vditor-ir__node[data-type="math-block"]'
/** Vditor 展开一个节点（显示公式原文）用的 class */
const EXPAND = 'vditor-ir__node--expand'
const ZWSP = '​'
/** 「一行字」：段落、标题（光标放到它的开头 / 结尾接着打字） */
const LINE = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'])
/** 块级元素：挨着的是这些（段落、标题以外）时不算有一行 */
const BLOCK = new Set([...LINE, 'DIV', 'PRE', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'TABLE', 'HR', 'DETAILS', 'SUMMARY', 'FIGURE', 'SECTION', 'DL', 'DT', 'DD'])

/** 光标去公式块的前面还是后面 */
export type Side = 'before' | 'after'

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * 点在 (x, y)：公式（formula，渲染出来的式子）、公式框（box，带底色的那一块）在哪。在公式框上面、下面：前面、后面；
 * 公式框里：在公式左边、右边是前面、后面，在公式上面、下面（公式框的上下留白）是前面、后面，点在公式上是 null（改公式）。没有渲染出来的公式时是 null
 */
export function clickSide(x: number, y: number, formula: Box | null, box: Box | null): Side | null {
  if (!formula) return null
  if (box && y < box.top) return 'before'
  if (box && y > box.bottom) return 'after'
  if (x < formula.left) return 'before'
  if (x > formula.right) return 'after'
  if (y < formula.top) return 'before'
  if (y > formula.bottom) return 'after'
  return null
}

/** 光标在公式原文 text 的第 at 个字前按了 key：要不要挪出公式块，挪到哪边（第一行按 ↑、最开头按 ←；最后一行按 ↓、最后按 →；后面的空白不算） */
export function keySide(key: string, text: string, at: number): Side | null {
  const end = text.replace(/\s+$/, '')
  if (key === 'ArrowUp') return text.slice(0, at).includes('\n') ? null : 'before'
  if (key === 'ArrowLeft') return at === 0 ? 'before' : null
  if (key === 'ArrowDown') return end.slice(at).includes('\n') ? null : 'after'
  if (key === 'ArrowRight') return at >= end.length ? 'after' : null
  return null
}

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)

/** 几个框合起来的框；没有（都是空的）是 null */
function union(rects: DOMRect[]): Box | null {
  const list = rects.filter((r) => r.width || r.height)
  if (!list.length) return null
  return {
    left: Math.min(...list.map((r) => r.left)),
    top: Math.min(...list.map((r) => r.top)),
    right: Math.max(...list.map((r) => r.right)),
    bottom: Math.max(...list.map((r) => r.bottom))
  }
}

/** 公式块 node 里渲染出来的公式在哪：KaTeX 的式子（.base）、MathJax 的 SVG（mathFallback.ts），都没有时是预览里的字（报错、还没渲染） */
function formulaBox(node: Element): Box | null {
  const preview = node.querySelector(':scope > .vditor-ir__preview')
  if (!preview) return null
  const parts = Array.from(preview.querySelectorAll('.katex-html > .base, mjx-container > svg'), (el) => el.getBoundingClientRect())
  const found = union(parts)
  if (found) return found
  // 只量字（量整个预览量到的是整个公式框）
  const rects: DOMRect[] = []
  const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const r = document.createRange()
    r.selectNodeContents(n)
    rects.push(...Array.from(r.getClientRects()))
  }
  return union(rects)
}

/** 公式框（带底色的那一块） */
function boxOf(node: Element): Box | null {
  const el = node.querySelector(':scope > .vditor-ir__preview > .language-math') ?? node.querySelector(':scope > .vditor-ir__preview')
  return el ? union([el.getBoundingClientRect()]) : null
}

const within = (b: DOMRect, x: number, y: number): boolean => !!(b.width && b.height) && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom

/** 不算东西的节点：只有空白、零宽空格的字，光标 <wbr> */
const blank = (n: Node): boolean => (n instanceof Text && !n.data.replace(/[\s​]/g, '')) || (n instanceof Element && n.tagName === 'WBR')

/** 新开的空行：只剩零宽空格、空白（没打字，或者打的空格） */
const emptyGap = (gap: Element): boolean => !(gap.textContent ?? '').replace(/[\s​]/g, '') && !gap.querySelector('img')

/** 公式块 node 前面 / 后面的一行上放光标的位置：同一个容器里紧挨着的一行字；没有是 null */
function lineBeside(node: Element, side: Side): Range | null {
  const r = document.createRange()
  const step = (n: Node): Node | null => (side === 'before' ? n.previousSibling : n.nextSibling)
  let sib = step(node)
  while (sib && blank(sib)) sib = step(sib)
  if (sib instanceof Text) r.setStart(sib, side === 'before' ? sib.data.replace(/\n+$/, '').length : 0)
  else if (sib instanceof Element && !BLOCK.has(sib.tagName)) {
    // 列表项开头的字里的加粗、链接……
    if (side === 'before') r.setStartAfter(sib)
    else r.setStartBefore(sib)
  } else if (sib instanceof Element && LINE.has(sib.tagName)) {
    if (side === 'before') r.setStart(sib, sib.childNodes.length)
    else {
      // 标题开头的「## 」后面
      const marker = sib.querySelector(':scope > .vditor-ir__marker--heading')
      if (marker) r.setStartAfter(marker)
      else r.setStart(sib, 0)
    }
  } else return null
  r.collapse(true)
  return r
}

/** 在公式块 node 前面 / 后面新开一个空行（和 Vditor 自己新开的一样：零宽空格，光标在它后面） */
function openGap(node: Element, side: Side): Range {
  const p = document.createElement('p')
  p.setAttribute('data-block', '0')
  p.setAttribute(GAP, '')
  p.textContent = ZWSP
  node.insertAdjacentElement(side === 'before' ? 'beforebegin' : 'afterend', p)
  const r = document.createRange()
  r.setStart(p.firstChild as Text, ZWSP.length)
  r.collapse(true)
  return r
}

/** watchMathCaret 要用的编辑器的几样 */
export interface CaretEditor {
  /** 编辑区（.vditor-reset） */
  root: HTMLElement
  /**
   * 要新开空行了（编辑区的内容变了）：让 Vditor 记下打开后第一次修改前的光标（它在自己的 keydown 里记，那时内容和打开时对不上了就不记），
   * 在空行上打了字再撤销回打开时的样子时，光标回到公式原文里，不在编辑区外面（不然接着 ⇧⌘Z 重做不了）
   */
  beforeGap(): void
}

/** 光标挪到公式块 node 前面 / 后面的一行（见 lineBeside、openGap），公式块收起来（不再显示原文） */
function moveBeside(node: Element, side: Side, ed: CaretEditor): void {
  const sel = getSelection()
  let r = lineBeside(node, side)
  if (!r) {
    // 新开空行前记下的光标放在公式原文的开头 / 最后（点进来时光标还不在原文里）
    const code = node.querySelector('code[data-type="math-block"]')
    if (code && sel && !(sel.rangeCount && code.contains(sel.getRangeAt(0).startContainer))) {
      const at = document.createRange()
      at.selectNodeContents(code)
      at.collapse(side === 'before')
      sel.removeAllRanges()
      sel.addRange(at)
    }
    ed.beforeGap()
    r = openGap(node, side)
  }
  node.classList.remove(EXPAND)
  sel?.removeAllRanges()
  sel?.addRange(r)
}

/** 点在 e 处是点到了哪个公式块：点到的元素在公式块里，或者浏览器会把光标放进公式块（点在编辑区、引用的留白里） */
function mathAt(root: Element, e: MouseEvent): Element | null {
  const target = e.target instanceof Element ? e.target : null
  let node = target?.closest(MATH) ?? null
  if (!node && target && root.contains(target)) {
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY)
    node = r ? (elementOf(r.startContainer)?.closest(MATH) ?? null) : null
  }
  return node && root.contains(node) ? node : null
}

/**
 * 编辑器里公式块前后的光标（见文件开头）。el：Vditor 挂载的元素；editor()：编辑器准备好了时给出要用的几样。
 * 按下鼠标、按键在捕获阶段先于 Vditor 看。返回取消的函数
 */
export function watchMathCaret(el: HTMLElement, editor: () => CaretEditor | null): () => void {
  // 按下鼠标时挪了光标：接着的这次点击不交给 Vditor（它看点到的是公式预览，会把光标挪回公式原文里）
  let moved = false
  const onDown = (e: MouseEvent): void => {
    moved = false
    const ed = editor()
    const r = ed?.root
    if (!ed || !r || e.button !== 0 || e.detail > 1 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
    const node = mathAt(r, e)
    if (!node) return
    // 点在展开的公式原文上：照旧改原文
    const source = node.querySelector(':scope > .vditor-ir__marker--pre')
    if (source && within(source.getBoundingClientRect(), e.clientX, e.clientY)) return
    const side = clickSide(e.clientX, e.clientY, formulaBox(node), boxOf(node))
    if (!side) return
    // 不让浏览器把光标放进公式预览（之后再挪会闪一下，选区变化时还会去掉别处的空行、公式跟着上下动）
    e.preventDefault()
    if (document.activeElement !== r) r.focus({ preventScroll: true })
    moveBeside(node, side, ed)
    moved = true
  }
  const onClick = (e: MouseEvent): void => {
    if (!moved) return
    moved = false
    e.stopPropagation()
    // 和点在这一行上一样让 Vditor 收起别的展开的标记、更新工具条按钮的状态
    const sel = getSelection()
    const at = sel?.rangeCount ? elementOf(sel.getRangeAt(0).startContainer) : null
    at?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }
  const onKey = (e: KeyboardEvent): void => {
    const ed = editor()
    const r = ed?.root
    if (!ed || !r || e.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
    const sel = getSelection()
    if (!sel?.rangeCount || !sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    const code = elementOf(range.startContainer)?.closest('code[data-type="math-block"]')
    const node = code?.closest(MATH)
    if (!code || !node || !r.contains(node)) return
    const before = document.createRange()
    before.setStart(code, 0)
    before.setEnd(range.startContainer, range.startOffset)
    const side = keySide(e.key, code.textContent ?? '', before.toString().length)
    if (!side) return
    // Vditor 自己也会挪出去，但引用里的会挪到引用外面（列表项里的还会放到两个列表项中间）、点不进去的空行不去掉；松开键时它照样收起公式块、更新工具条
    e.preventDefault()
    e.stopPropagation()
    moveBeside(node, side, ed)
  }
  // 光标离开了新开的空行：没打字就去掉，打了字的去掉标记
  const onSelection = (): void => {
    const r = editor()?.root
    const gaps = r ? Array.from(r.querySelectorAll(`[${GAP}]`)) : []
    if (!gaps.length) return
    const sel = getSelection()
    const at = sel?.rangeCount ? sel.getRangeAt(0) : null
    for (const gap of gaps) {
      if (at && (gap.contains(at.startContainer) || gap.contains(at.endContainer))) continue
      if (emptyGap(gap)) gap.remove()
      else gap.removeAttribute(GAP)
    }
  }
  el.addEventListener('mousedown', onDown, true)
  el.addEventListener('click', onClick, true)
  el.addEventListener('keydown', onKey, true)
  document.addEventListener('selectionchange', onSelection)
  return () => {
    el.removeEventListener('mousedown', onDown, true)
    el.removeEventListener('click', onClick, true)
    el.removeEventListener('keydown', onKey, true)
    document.removeEventListener('selectionchange', onSelection)
  }
}
