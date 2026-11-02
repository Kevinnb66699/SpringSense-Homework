// Markdown 编辑器（Vditor 即时渲染）里查找、替换的编辑器操作：收集能查找的字（规则见 findReplace.ts）、高亮、滚动、经过 Vditor 替换和撤销。
// 高亮用 CSS Custom Highlight API（CSS.highlights + ::highlight，样式在 FindBar.module.css）：不改编辑区的 DOM，也就不进 Vditor 的撤销记录
import type Vditor from 'vditor'
import { collectBlocks, emptiedInline, findMatches, piecesOf, planReplace, replacementFor, textOf, type Match, type Pos, type Segment } from './findReplace'

type Seg = Segment<Text, HTMLElement>

/** 高亮的名字（FindBar.module.css 里的 ::highlight(...) 要一样）：所有匹配、当前匹配 */
const HIGHLIGHT_ALL = 'ss-md-find'
const HIGHLIGHT_CURRENT = 'ss-md-find-current'
/** Vditor 展开一个节点（显示 ** 等标记、公式的源码）用的 class */
const EXPAND = 'vditor-ir__node--expand'

/** 高亮是整个窗口共用的：最后画的那个编辑器才能清掉它（切走的标签不会清掉现在这个的） */
let owner: object | null = null

/** 编辑器这一边：useFindReplace 只通过它碰编辑器 */
export interface FindEngine {
  /** 重新收集编辑区里的字，找 re（不画） */
  search(re: RegExp): Match[]
  /** 画高亮，current 是当前匹配（-1 没有）；reveal：把当前匹配滚进来（藏着的公式源码先展开） */
  paint(matches: readonly Match[], current: number, reveal: boolean): void
  /** 去掉高亮和展开 */
  clear(): void
  /** 光标（选区开头）在第几段第几个字；记下这个光标，focusEditor 没有匹配时放回去。光标不在编辑区里时是 null */
  caret(): Pos | null
  /** 选中的字（同一段里、没有换行时），给查找框预填；没选中是 null */
  selectedText(): string | null
  /** 焦点回到编辑区：选中 match，没有时放回 caret() 记下的光标 */
  focusEditor(match: Match | null): void
  /** 经过 Vditor 替换这些匹配（一次撤销能撤回全部），返回第一处替换后的字后面的位置 */
  replace(matches: readonly Match[], template: string, regex: boolean): Pos | null
  /** Vditor 的撤销 / 重做（焦点在查找栏里时用） */
  undo(redo: boolean): void
  /** 编辑区里的字变了（打字、Vditor 重画、撤销…） */
  onChange(cb: () => void): () => void
  /** 编辑器看得见（没切到别的标签） */
  visible(): boolean
  destroy(): void
}

/** Vditor 的撤销栈还是空的（打开后约 800ms 才记下打开时的样子）。私有字段，Vditor 版本固定（安装包指纹里有它） */
const undoEmpty = (v: Vditor['vditor']): boolean => !(v.undo as unknown as { ir?: { undoStack?: unknown[] } } | undefined)?.ir?.undoStack?.length

/**
 * host：Vditor 挂在里面的元素；inset：编辑区上面被查找栏挡住多高（当前匹配滚进来时躲开它）
 */
export function createVditorFind(host: HTMLElement, vditor: Vditor, inset: () => number): FindEngine {
  const v = vditor.vditor
  const root = (): HTMLPreElement => v.ir!.element
  const me = {}
  let blocks: Seg[][] = []
  /** 上一次画的：切回这个标签时重画 */
  let painted: { matches: readonly Match[]; current: number } | null = null
  /** 为了显示当前匹配展开的节点 */
  let expanded: HTMLElement | null = null
  /** caret() 记下的光标 */
  let saved: Range | null = null

  const segsOf = (m: Match): { pieces: ReturnType<typeof piecesOf>; segs: Seg[] } => {
    const segs = blocks[m.block] ?? []
    return {
      pieces: piecesOf(
        segs.map((s) => s.text.length),
        m.start,
        m.end
      ),
      segs
    }
  }
  const rangeOf = (m: Match): Range | null => {
    const { pieces, segs } = segsOf(m)
    if (!pieces.length) return null
    const a = segs[pieces[0].seg]
    const b = segs[pieces[pieces.length - 1].seg]
    const r = document.createRange()
    r.setStart(a.node, a.offset + pieces[0].from)
    r.setEnd(b.node, b.offset + pieces[pieces.length - 1].to)
    return r
  }
  const firstSeg = (m: Match): Seg | undefined => {
    const { pieces, segs } = segsOf(m)
    return pieces.length ? segs[pieces[0].seg] : undefined
  }

  const unexpand = (): void => {
    expanded?.classList.remove(EXPAND)
    expanded = null
  }
  /** 当前匹配在藏着的源码（公式块、HTML 块、行内公式）里：展开这个节点（和光标进去时 Vditor 自己做的一样） */
  const expand = (m: Match): void => {
    const node = firstSeg(m)?.hidden
    if (node && !node.classList.contains(EXPAND)) {
      node.classList.add(EXPAND)
      expanded = node
    }
  }

  const removeHighlights = (): void => {
    if (owner !== me) return
    CSS.highlights.delete(HIGHLIGHT_ALL)
    CSS.highlights.delete(HIGHLIGHT_CURRENT)
    owner = null
  }

  /** 当前匹配滚进编辑区里看得见的地方（上面躲开查找栏）：在外面时滚到中间；宽表格在自己里面横着滚 */
  const scrollTo = (r: Range): void => {
    const scroller = root()
    const box = scroller.getBoundingClientRect()
    let rect = r.getBoundingClientRect()
    const table = (r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement)?.closest('table')
    if (table && table.scrollWidth > table.clientWidth) {
      const t = table.getBoundingClientRect()
      if (rect.left < t.left || rect.right > t.right) {
        table.scrollLeft += rect.left - t.left - t.width / 2
        rect = r.getBoundingClientRect()
      }
    }
    const top = box.top + inset()
    if (rect.top < top || rect.bottom > box.bottom) scroller.scrollTop += rect.top - top - (box.bottom - top) / 2 + rect.height / 2
  }

  const paint = (matches: readonly Match[], current: number, reveal: boolean): void => {
    painted = { matches, current }
    unexpand()
    if (!host.checkVisibility()) return removeHighlights()
    const cur = matches[current]
    if (cur && reveal) expand(cur)
    const ranges = matches.map(rangeOf).filter((r): r is Range => !!r)
    const all = new Highlight(...ranges)
    const now = new Highlight()
    const r = cur ? rangeOf(cur) : null
    if (r) now.add(r)
    now.priority = 1
    CSS.highlights.set(HIGHLIGHT_ALL, all)
    CSS.highlights.set(HIGHLIGHT_CURRENT, now)
    owner = me
    if (r && reveal) scrollTo(r)
  }

  /** (node, offset) 在第几段第几个字；end：按选区结尾算（落在两个片段中间时算前一个的结尾） */
  const posAt = (node: Node, offset: number, end = false): Pos => {
    const point = document.createRange()
    point.setStart(node, offset)
    let last: Pos | null = null
    for (let b = 0; b < blocks.length; b++) {
      let at = 0
      for (const s of blocks[b]) {
        const len = s.text.length
        if (s.node === node && offset >= s.offset && offset <= s.offset + len) return { block: b, offset: at + offset - s.offset }
        if (point.comparePoint(s.node, s.offset) >= 0) return end && last ? last : { block: b, offset: at }
        at += len
        last = { block: b, offset: at }
      }
    }
    return last && end ? last : { block: blocks.length, offset: 0 }
  }

  /** 选区在编辑区里时的 Range */
  const editorRange = (): Range | null => {
    const sel = getSelection()
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null
    return r && root().contains(r.startContainer) && root().contains(r.endContainer) ? r : null
  }

  const collect = (): void => {
    blocks = collectBlocks<Text, HTMLElement>(root())
  }

  const observer = new MutationObserver(() => listeners.forEach((cb) => cb()))
  const listeners = new Set<() => void>()
  observer.observe(root(), { childList: true, subtree: true, characterData: true })
  // 切到别的标签（display: none）时去掉高亮，切回来再画上
  const resize = new ResizeObserver(() => {
    if (!host.checkVisibility()) removeHighlights()
    else if (painted && owner !== me) paint(painted.matches, painted.current, false)
  })
  resize.observe(host)

  return {
    search(re) {
      collect()
      return findMatches(
        blocks.map((b) => textOf(b)),
        re
      )
    },
    paint,
    clear() {
      painted = null
      unexpand()
      removeHighlights()
    },
    caret() {
      const r = editorRange() ?? (v.ir?.range && root().contains(v.ir.range.startContainer) ? v.ir.range : null)
      if (!r) return null
      saved = r.cloneRange()
      collect()
      return posAt(r.startContainer, r.startOffset)
    },
    selectedText() {
      const r = editorRange()
      if (!r || r.collapsed) return null
      collect()
      const a = posAt(r.startContainer, r.startOffset)
      const b = posAt(r.endContainer, r.endOffset, true)
      if (a.block !== b.block || b.offset <= a.offset) return null
      const text = textOf(blocks[a.block] ?? []).slice(a.offset, b.offset)
      return text && !text.includes('\n') ? text : null
    },
    focusEditor(match) {
      const el = root()
      el.focus({ preventScroll: true })
      const r = match ? rangeOf(match) : saved?.startContainer.isConnected && el.contains(saved.startContainer) ? saved : null
      if (!r) return
      if (match) expand(match)
      const sel = getSelection()
      sel?.removeAllRanges()
      sel?.addRange(r)
      // 展开出来的节点交给 Vditor 管（光标离开时它自己收起来）
      expanded = null
    },
    replace(matches, template, regex) {
      if (!matches.length || !v.ir || !v.undo) return null
      const el = root()
      const back = document.activeElement instanceof HTMLElement ? document.activeElement : null
      unexpand()
      // 打开后 Vditor 还没记下打开时的样子：先记下（这时选区不在编辑区里，记下的没有光标），不然撤销不回去
      if (undoEmpty(v)) v.undo.addToUndoStack(v)
      // 每个要重画的块（编辑区最外面一层）记下一个位置：改字、去掉空了的行内元素之后 Range 还在这个块里
      const spots = new Map<HTMLElement | null, Range>()
      const touched: Seg[] = []
      for (const m of matches) {
        const { pieces, segs } = segsOf(m)
        pieces.forEach((p) => touched.push(segs[p.seg]))
        const p = pieces[0]
        const s = p && segs[p.seg]
        if (!s || spots.has(s.top)) continue
        const r = document.createRange()
        r.setStart(s.node, s.offset + p.from)
        spots.set(s.top, r)
      }
      for (const e of planReplace(blocks, matches, template, regex)) {
        const s = blocks[e.block][e.seg]
        s.node.replaceData(s.offset + e.from, e.to - e.from, e.text)
      }
      for (const node of emptiedInline(touched)) node.remove()
      // 一块一块让 Vditor 重画，从后往前（和打字之后一样：新写的 Markdown 标记、公式交给 Lute，硬换行由 markdownBreaks 保留）。
      // insertValue('') 不插入东西，只是让 Vditor 按光标所在的块重画（列表、引用、链接引用它自己会扩大范围）
      const sel = getSelection()
      for (const r of [...spots.values()].reverse()) {
        // 和后面的列表合在一起重画过了
        if (!r.startContainer.isConnected || r.startContainer === el) continue
        sel?.removeAllRanges()
        sel?.addRange(r)
        vditor.insertValue('', true)
      }
      // 和 MarkdownEditor 的 edit 一样：preventInput 时 Vditor 只报告内容、记撤销，MarkdownEditor 据此马上标成未保存
      v.ir.preventInput = true
      el.dispatchEvent(new Event('input', { bubbles: true }))
      back?.focus({ preventScroll: true })
      // 现在就记一步撤销（不等 Vditor 停顿 800ms 后再记）：替换完马上 ⌘Z 也撤得回去，一次全部替换只占一步。
      // 这时选区已经回到查找栏，记下的没有光标，等一会儿 Vditor 那次也就不会多记一步只差光标的
      clearTimeout(v.ir.processTimeoutId)
      v.options.input?.(vditor.getValue())
      v.undo.addToUndoStack(v)
      const first = matches[0]
      return { block: first.block, offset: first.start + replacementFor(first, template, regex).length }
    },
    undo(redo) {
      if (!v.undo) return
      const back = document.activeElement instanceof HTMLElement ? document.activeElement : null
      // Vditor 撤销后把光标放回记下的位置；没记下光标时它拿当前选区来放，选区得在编辑区里
      const sel = getSelection()
      const r = document.createRange()
      r.setStart(root(), 0)
      sel?.removeAllRanges()
      sel?.addRange(r)
      if (redo) v.undo.redo(v)
      else v.undo.undo(v)
      back?.focus({ preventScroll: true })
    },
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    visible: () => host.checkVisibility(),
    destroy() {
      observer.disconnect()
      resize.disconnect()
      listeners.clear()
      painted = null
      unexpand()
      removeHighlights()
    }
  }
}
