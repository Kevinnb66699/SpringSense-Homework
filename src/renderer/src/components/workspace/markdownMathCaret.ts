/**
 * 公式块（$$…$$）前后打字（#39）。Vditor 即时渲染里公式块显示成一个居中的公式，点公式左右两边（上下的空白），浏览器把光标放进公式的预览，
 * Vditor 再把它挪进公式原文的开头：光标到不了公式块的前后。公式块是列表项、引用里最后（最前）的东西时，前后也没有别的行可以挪过去，
 * 只能切到源码模式去写。watchMathCaret：
 * - 点公式左边（或公式框上面）：光标放到公式块前面的一行；点右边（或下面）：放到后面的一行。点在公式上（左右各宽出 SLOP、公式编号上）照旧是改公式
 *   （Vditor 把光标放进原文）；点在整篇最后一块的下面照旧交给 Vditor（在最后新开一段）；
 * - 光标在公式原文的第一行按 ↑（在最开头按 ←）：到前面的一行；在最后一行按 ↓（在最后按 →）：到后面的一行。公式里别的按键照旧；
 * - 「前面 / 后面的一行」：同一个容器（列表项、引用、最外层）里紧挨着的段落、列表项开头的字。没有（公式块是这个容器里最前 / 最后的，
 *   挨着的是标题、代码块、公式块、表格、子列表……）就在这个容器里、公式块前面 / 后面新开一个空行（空段落，标上 GAP），光标在上面：
 *   不是新的列表项，也不在引用外面；挨着标题时也新开（不然打的字成了标题里的字）；
 * - 新开的空行没打字、光标离开了就去掉；保存时也不算（markdownMathLines.ts 的 dropEmptyGaps）：文件里不多出空行、「>」行。
 *   打了字就是这个容器里普通的一段（Vditor 重画时去掉标记），撤销时和打的字一起撤掉。新开的空行上按回车、退格、方向键见 gapKey；
 * - 一行的最后（新开的空行上）按 Delete，后面紧挨着公式块：光标放进公式原文的开头。浏览器会把公式块并进这一行（公式原文、预览变成两段字）。
 * 新开、去掉空行是一下子的，和 Vditor 自己新开的空行一样，没有过渡。代码块的原文一直看得见，点它就是改代码，不用这些。
 *
 * 画成图的 Mermaid 代码块（#49，markdownMermaid.ts 的 DIAGRAM_NODE）也一样（用户定的：和公式块一样）：平时只有图，原文藏着。
 * 点图：光标放进原文的开头（Vditor 不管它，这里放）；点图的左右两边、框的上下：到前面 / 后面的一行。原文多一行 ```mermaid（语言，可以改）：
 * 在代码最后一行按 ↓（最后按 →）到后面的一行；在 ```mermaid 那一行按 ↑（最开头按 ←）到前面的一行；代码第一行按 ↑ 照旧到 ```mermaid 那一行。
 * 从别的行用方向键进来：浏览器只能把光标放在 ```mermaid 那一行上（原文藏着），往下（↓ →）进来的放到代码的开头，往上（↑ ←）进来的放到代码的最后
 * （diagramEntered）。新开的空行上按 ↑ ↓ ← → 和公式块一样进到原文里
 */
import { DIAGRAM_NODE } from './markdownMermaid'

/** 公式块前后新开的空行（段落）的标记 */
export const GAP = 'data-math-gap'

const MATH_ONLY = '.vditor-ir__node[data-type="math-block"]'
/** 公式块，和画成图的 Mermaid 代码块（下面说的「公式块」都包括它） */
const MATH = `${MATH_ONLY}, ${DIAGRAM_NODE}`
/** 是画成图的 Mermaid 代码块（不是公式块） */
const isDiagram = (node: Element): boolean => node.getAttribute('data-type') === 'code-block'
/** 公式块的原文（Mermaid：代码） */
const sourceOf = (node: Element): Element | null => node.querySelector(':scope > .vditor-ir__marker--pre > code')
/** Mermaid 代码块的语言（```mermaid 那一行） */
const INFO = '[data-type="code-block-info"]'
/** Vditor 展开一个节点（显示公式原文）用的 class */
const EXPAND = 'vditor-ir__node--expand'
const ZWSP = '​'
/** 块级元素：挨着的是这些（段落以外）时不算有一行 */
const BLOCK = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'DIV', 'PRE', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'TABLE', 'HR', 'DETAILS', 'SUMMARY', 'FIGURE', 'SECTION', 'DL', 'DT', 'DD'])
/** 点在公式左右这么远（px）以内也算点在公式上（$$x$$ 这样短的公式只有十来 px 宽） */
export const SLOP = 8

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
 * 公式框里：在公式左边、右边（宽出 SLOP 以外）是前面、后面，在公式上面、下面（公式框的上下留白）是前面、后面，点在公式上是 null（改公式）。
 * 没有渲染出来的公式时是 null
 */
export function clickSide(x: number, y: number, formula: Box | null, box: Box | null): Side | null {
  if (!formula) return null
  if (box && y < box.top) return 'before'
  if (box && y > box.bottom) return 'after'
  if (x < formula.left - SLOP) return 'before'
  if (x > formula.right + SLOP) return 'after'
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

/**
 * 光标在画成图的 Mermaid 代码块里按 key：要不要挪出去、挪到哪边。info：光标在 ```mermaid 那一行（text 是这一行的字，开头是 Vditor 放的零宽空格），
 * 不然在代码里（text 是代码）；at：光标在 text 的第几个字前。代码：最后一行按 ↓、最后按 →（同 keySide）到后面，↑ ← 照旧（浏览器挪到 ```mermaid 那一行）；
 * ```mermaid 那一行：按 ↑、最开头按 ← 到前面，↓ → 照旧（到代码里）
 */
export function diagramSide(key: string, info: boolean, text: string, at: number): Side | null {
  if (!info) return key === 'ArrowDown' || key === 'ArrowRight' ? keySide(key, text, at) : null
  if (key === 'ArrowUp') return 'before'
  if (key === 'ArrowLeft') return text.slice(0, at).replace(/\u200b/g, '') ? null : 'before'
  return null
}

/**
 * 方向键 key 把光标从别处挪进了藏着原文的 Mermaid 代码块（浏览器能放的只有 ```mermaid 那一行）：放到代码的开头（true：往下、往右进来的）
 * 还是最后（false：往上、往左进来的，从下面一行按 ↑ 到的是这一块最后一行）；不是方向键是 null
 */
export function diagramEntered(key: string): boolean | null {
  if (key === 'ArrowDown' || key === 'ArrowRight') return true
  if (key === 'ArrowUp' || key === 'ArrowLeft') return false
  return null
}

/** 新开的空行前面 / 后面紧挨着的块：公式块、代码块（Vditor 的块节点），别的（段落、表格……）、没有是 null */
export type Kind = 'math' | 'code' | null

/**
 * 光标在新开的空行上按了 key（empty：还没打字；prev、next：前面、后面紧挨着的块）：光标放进前面公式块原文的最后（'prev'）、
 * 后面公式块原文的开头（'next'），放到前面一行的最后（'back'，见 lineBefore），什么都不做（'stay'），照旧交给 Vditor（null）：
 * - ↑ / ↓：到挨着的公式里。引用里 Vditor 看整个引用的字里没有换行，当成第一行 / 最后一行，挪到引用外面去了；
 * - ← / →（没打字）：到挨着的公式里（和在公式最开头按 ←、最后按 → 出来的反过来）。浏览器会把光标放进公式的预览，接着打的字把列表项弄坏；
 * - 回车（没打字）：什么都不做（空行本来就存不下来）。Vditor 在列表项里插两个换行（列表项开头的公式被重画成空的、挪到列表外面），
 *   在引用里挪到整个引用的下面；
 * - 退格（没打字、后面是公式）：到前面一行的最后，空行去掉；前面没有一行时不动。Vditor 会去掉外面的引用、把列表项变成段落；
 *   前面是公式块、代码块时照旧：Vditor 自己挪到它的最后、去掉空行
 */
export function gapKey(key: string, empty: boolean, prev: Kind, next: Kind): 'prev' | 'next' | 'back' | 'stay' | null {
  if (key === 'ArrowUp') return prev === 'math' ? 'prev' : null
  if (key === 'ArrowDown') return next === 'math' ? 'next' : null
  if (key === 'ArrowLeft') return empty && prev === 'math' ? 'prev' : null
  if (key === 'ArrowRight') return empty && next === 'math' ? 'next' : null
  if (key === 'Enter') return empty ? 'stay' : null
  if (key === 'Backspace') return empty && next === 'math' && !prev ? 'back' : null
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

/**
 * 公式块 node 里渲染出来的公式在哪：KaTeX 的式子（.base）、MathJax 的 SVG（mathFallback.ts），都没有时是预览里的字（报错、还没渲染）；
 * Mermaid：图，画不出来时（变淡的上一张图 + 下面一行原因）是整个框里面（去掉留白）：点原因那一行也是改原文，和公式的报错一样
 */
function formulaBox(node: Element): Box | null {
  if (isDiagram(node)) {
    const host = node.querySelector<HTMLElement>(':scope > .ss-mermaid')
    if (host?.getAttribute('data-state') !== 'failed') return union(Array.from(node.querySelectorAll(':scope > .ss-mermaid > img'), (el) => el.getBoundingClientRect()))
    const r = host.getBoundingClientRect()
    const pad = getComputedStyle(host)
    return { left: r.left + parseFloat(pad.paddingLeft), top: r.top + parseFloat(pad.paddingTop), right: r.right - parseFloat(pad.paddingRight), bottom: r.bottom - parseFloat(pad.paddingBottom) }
  }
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

/** 公式框（带底色的那一块；Mermaid：放图的框） */
function boxOf(node: Element): Box | null {
  const el = isDiagram(node)
    ? node.querySelector(':scope > .ss-mermaid')
    : (node.querySelector(':scope > .vditor-ir__preview > .language-math') ?? node.querySelector(':scope > .vditor-ir__preview'))
  return el ? union([el.getBoundingClientRect()]) : null
}

const within = (b: DOMRect, x: number, y: number): boolean => !!(b.width && b.height) && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom

/** 按在 e.target 自己的滚动条上（宽的公式、图在框里横向滚动）：在它的内容区（clientWidth × clientHeight）外面、框里面 */
function onScrollbar(e: MouseEvent): boolean {
  const el = e.target instanceof HTMLElement ? e.target : null
  if (!el || (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)) return false
  const r = el.getBoundingClientRect()
  return e.clientY >= r.top + el.clientTop + el.clientHeight || e.clientX >= r.left + el.clientLeft + el.clientWidth
}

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
  } else if (sib instanceof Element && sib.tagName === 'P') r.setStart(sib, side === 'before' ? sib.childNodes.length : 0)
  else return null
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
    const code = sourceOf(node)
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

/** 光标放进公式块 node 的原文的开头 / 最后，展开公式块（和 Vditor 退格到公式里时一样） */
function moveInto(node: Element, start: boolean): void {
  const code = sourceOf(node)
  const sel = getSelection()
  if (!code || !sel) return
  const r = document.createRange()
  r.selectNodeContents(code)
  r.collapse(start)
  node.classList.add(EXPAND)
  node.classList.remove('vditor-ir__node--hidden')
  sel.removeAllRanges()
  sel.addRange(r)
}

/**
 * 新开的空行 gap 上退格：光标到前面一行的最后。往外找第一个前面有东西的（空行自己、外面的引用、列表项……），前面紧挨着的是字、段落、标题时是它的最后；
 * 是别的块（表格、别的列表项……）、什么都没有（整篇最前面）是 null
 */
function lineBefore(root: Element, gap: Element): Range | null {
  for (let c: Element | null = gap; c && c !== root; c = c.parentElement) {
    let sib = c.previousSibling
    while (sib && blank(sib)) sib = sib.previousSibling
    if (!sib) continue
    if (!(sib instanceof Element && /^H[1-6]$/.test(sib.tagName))) return lineBeside(c, 'before')
    const r = document.createRange()
    r.selectNodeContents(sib)
    r.collapse(false)
    return r
  }
  return null
}

const kindOf = (el: Element | null): Kind => (el?.matches(MATH) ? 'math' : el?.matches('.vditor-ir__node[data-type="code-block"]') ? 'code' : null)

/** 光标 range 后面紧挨着的公式块：光标在一行（段落、标题、列表项开头的字、新开的空行）的最后（后面只有空白），这一行后面就是公式块；不是是 null */
function mathAfter(root: Element, range: Range): Element | null {
  const start = range.startContainer
  if (elementOf(start)?.closest(`${MATH}, .vditor-ir__marker--pre`)) return null
  // 光标后面的节点；这一层里后面没有了（只有空白）就看外面一层的后面
  let n: Node = start
  let sib = n instanceof Text ? n.nextSibling : (n.childNodes[range.startOffset] ?? null)
  while (sib && blank(sib)) sib = sib.nextSibling
  while (!sib && n !== root && n.parentNode) {
    sib = n.nextSibling
    n = n.parentNode
    while (sib && blank(sib)) sib = sib.nextSibling
  }
  if (!(sib instanceof Element) || !sib.matches(MATH)) return null
  // 光标后面（这个字里、外面几层里）没有别的字
  const rest = document.createRange()
  rest.setStart(start, range.startOffset)
  rest.setEndBefore(sib)
  return rest.toString().replace(/[\s​]/g, '') || rest.cloneContents().querySelector('img') ? null : sib
}

/** 点在 e 处是点到了哪个公式块：点到的元素在公式块里，或者浏览器会把光标放进公式块（点在编辑区、引用的留白里；整篇最后一块下面的不算） */
function mathAt(root: Element, e: MouseEvent): Element | null {
  const target = e.target instanceof Element ? e.target : null
  let node = target?.closest(MATH) ?? null
  const last = root.lastElementChild
  if (!node && target && root.contains(target) && !(last && e.clientY > last.getBoundingClientRect().bottom)) {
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
  // 刚按的方向键、按之前光标在哪个 Mermaid 代码块里（见 onMoved）
  let entering: { key: string; from: Element | null } | null = null
  const onDown = (e: MouseEvent): void => {
    moved = false
    entering = null
    const ed = editor()
    const r = ed?.root
    if (!ed || !r || e.button !== 0 || e.detail > 1 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
    const node = mathAt(r, e)
    // 拖宽的公式、图的横向滚动条：照旧滚动，不是点在公式旁边
    if (!node || onScrollbar(e)) return
    // 点在展开的公式原文上：照旧改原文
    const source = node.querySelector(':scope > .vditor-ir__marker--pre')
    if (source && within(source.getBoundingClientRect(), e.clientX, e.clientY)) return
    // 点在公式编号（\tag{1} 的「(1)」，在公式框的最右边）上：也是改公式；Mermaid 的 ```mermaid 那一行：改语言
    if (e.target instanceof Element && e.target.closest(`.katex-html > .tag, ${INFO}`)) return
    const side = clickSide(e.clientX, e.clientY, formulaBox(node), boxOf(node))
    if (!side && isDiagram(node)) {
      // 点在 Mermaid 图上：改它的原文（光标放在开头，和点公式一样）。不让浏览器把光标放到图旁边；接着的点击照常交给 Vditor（它展开这一块）
      e.preventDefault()
      if (document.activeElement !== r) r.focus({ preventScroll: true })
      moveInto(node, true)
      return
    }
    if (!side) return
    // 不让浏览器把光标放进公式预览（之后再挪会闪一下，选区变化时还会去掉别处的空行、公式跟着上下动）
    e.preventDefault()
    if (document.activeElement !== r) r.focus({ preventScroll: true })
    moveBeside(node, side, ed)
    moved = true
  }
  const onClick = (e: MouseEvent): void => {
    // 只拦真的点击：按下后拖到编辑区外面松开时没有这次点击，moved 留到下一次按下；工具条按钮点的是 Vditor 隐藏的工具条（MarkdownEditor 的 native），不拦
    if (!moved || !e.isTrusted) return
    moved = false
    e.stopPropagation()
    // 和点在这一行上一样让 Vditor 收起别的展开的标记、更新工具条按钮的状态
    const sel = getSelection()
    const at = sel?.rangeCount ? elementOf(sel.getRangeAt(0).startContainer) : null
    at?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }
  // 光标不在公式原文里：一行的最后按 Delete（mathAfter）、新开的空行上按回车、退格、方向键（gapKey）。都不交给 Vditor，松开 ↑ ↓ 时它照样展开公式块
  const besideKey = (e: KeyboardEvent, r: HTMLElement, range: Range): void => {
    const gap = elementOf(range.startContainer)?.closest(`[${GAP}]`)
    const go = gap && r.contains(gap) && e.key !== 'Delete' ? gapKey(e.key, emptyGap(gap), kindOf(gap.previousElementSibling), kindOf(gap.nextElementSibling)) : null
    const to = e.key === 'Delete' ? mathAfter(r, range) : go === 'prev' ? (gap?.previousElementSibling ?? null) : go === 'next' ? (gap?.nextElementSibling ?? null) : null
    if (!to && !go) return
    e.preventDefault()
    e.stopPropagation()
    // 退格时前面没有一行（整篇最前面、前面是表格……）：不动
    const back = go === 'back' && gap ? lineBefore(r, gap) : null
    if (!to && !back) return
    // 没打字的空行马上去掉：选区变化的事件来得比接着打的字晚，Vditor 会把空行一起重画进列表项（列表项开头多一个空行，公式就坏了）
    if (gap && emptyGap(gap)) gap.remove()
    if (to) return moveInto(to, go !== 'prev')
    getSelection()?.removeAllRanges()
    if (back) getSelection()?.addRange(back)
  }
  const onKey = (e: KeyboardEvent): void => {
    // 光标已经离开的空行先去掉（选区变化的事件可能还没来）：Vditor 处理这个键、重画时不会把它一起画进列表项、引用里
    onSelection()
    entering = null
    const ed = editor()
    const r = ed?.root
    if (!ed || !r || e.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
    const sel = getSelection()
    if (!sel?.rangeCount || !sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    const at = elementOf(range.startContainer)
    entering = e.key.startsWith('Arrow') ? { key: e.key, from: at?.closest(DIAGRAM_NODE) ?? null } : null
    const code = at?.closest('.vditor-ir__marker--pre > code, ' + INFO)
    const node = code?.parentElement?.closest(MATH)
    if (!code || !node || !r.contains(node) || (code.matches(INFO) && !isDiagram(node))) return besideKey(e, r, range)
    const before = document.createRange()
    before.setStart(code, 0)
    before.setEnd(range.startContainer, range.startOffset)
    const side = isDiagram(node) ? diagramSide(e.key, code.matches(INFO), code.textContent ?? '', before.toString().length) : keySide(e.key, code.textContent ?? '', before.toString().length)
    if (!side) return
    // Vditor 自己也会挪出去，但引用里的会挪到引用外面（列表项里的还会放到两个列表项中间）、点不进去的空行不去掉；松开键时它照样收起公式块、更新工具条
    e.preventDefault()
    e.stopPropagation()
    moveBeside(node, side, ed)
  }
  // 方向键把光标从别处挪进了藏着原文的 Mermaid 代码块（落在 ```mermaid 那一行上）：放进代码里（见 diagramEntered）
  const onMoved = (): void => {
    const key = entering?.key
    const from = entering?.from
    entering = null
    const r = editor()?.root
    const sel = getSelection()
    if (!key || !r || !sel?.rangeCount || !sel.isCollapsed) return
    const node = elementOf(sel.getRangeAt(0).startContainer)?.closest(DIAGRAM_NODE)
    const start = node && node !== from && r.contains(node) ? diagramEntered(key) : null
    if (node && start !== null) moveInto(node, start)
  }
  const onKeyUp = (): void => {
    if (entering) onMoved()
  }
  // 光标离开了新开的空行：没打字就去掉，打了字的去掉标记
  const onSelection = (): void => {
    if (entering) onMoved()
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
  // 松开方向键时（在 Vditor 自己的 keyup 之前：它按光标展开这一块）；按住不放时由 selectionchange、下一次 keydown 接上
  el.addEventListener('keyup', onKeyUp, true)
  document.addEventListener('selectionchange', onSelection)
  return () => {
    el.removeEventListener('mousedown', onDown, true)
    el.removeEventListener('click', onClick, true)
    el.removeEventListener('keydown', onKey, true)
    el.removeEventListener('keyup', onKeyUp, true)
    document.removeEventListener('selectionchange', onSelection)
  }
}
