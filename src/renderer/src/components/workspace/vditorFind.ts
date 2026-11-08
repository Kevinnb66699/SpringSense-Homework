// Markdown 编辑器（Vditor 即时渲染）里查找、替换的编辑器操作：收集能查找的字（规则见 findReplace.ts）、高亮、滚动、经过 Vditor 替换和撤销。
// 高亮用 CSS Custom Highlight API（CSS.highlights + ::highlight，样式在 FindBar.module.css）：不改编辑区的 DOM，也就不进 Vditor 的撤销记录
import type Vditor from 'vditor'
import { motionEase, motionMs } from '../../hooks/useOpenMotion'
import { caretLine, dropTrailingBreak } from './editorKeys'
import { applyReplace, collectBlocks, findMatches, piecesOf, replacementFor, textOf, type Match, type Pos, type Segment } from './findReplace'

type Seg = Segment<Text, HTMLElement>

/** 高亮的名字（FindBar.module.css 里的 ::highlight(...) 要一样）：所有匹配、当前匹配 */
const HIGHLIGHT_ALL = 'ss-md-find'
const HIGHLIGHT_CURRENT = 'ss-md-find-current'
/** Vditor 展开一个节点（显示 ** 等标记、公式的源码）用的 class */
const EXPAND = 'vditor-ir__node--expand'
/** 替换时要重画的块多于这么多：整篇重画一次（一块一块重画时每次都要排版整篇，块多了全部替换要卡好几秒） */
const WHOLE_DOC = 20

/** 高亮是整个窗口共用的：最后画的那个编辑器才能清掉它（切走的标签不会清掉现在这个的） */
let owner: object | null = null

/** 编辑器这一边：useFindReplace 只通过它碰编辑器 */
export interface FindEngine {
  /** 重新收集编辑区里的字，找 re（不画） */
  search(re: RegExp): Match[]
  /** 画高亮，current 是当前匹配（-1 没有）；reveal：把当前匹配滚进来（平滑地滚，藏着的公式源码先展开） */
  paint(matches: readonly Match[], current: number, reveal: boolean): void
  /** 当前匹配闪一下（换到了另一处）：正在平滑地滚过去时滚完再闪 */
  pulse(): void
  /** 去掉高亮和展开 */
  clear(): void
  /** 编辑区上面多留出 px 高（查找栏开着时它挡住的高度；0 是不留），内容不跟着动 */
  space(px: number): void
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
  /** 正在平滑地滚到当前匹配的：编辑区、宽表格（scrollTo 开始的，还没有 scrollend） */
  const gliding = new Set<Element>()
  /** 编辑区平滑地滚到哪（没在滚是 null） */
  let glideTo: number | null = null
  /** 平滑地滚着时切到了别的标签（滚动停在半路，也没有 scrollend）：切回来再滚过去 */
  let cutShort = false
  /** 滚完再闪一下 */
  let pulseLater = false
  let pulsing: Animation | null = null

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
  /** 匹配开头所在的片段，和在它的文本节点里的位置 */
  const startOf = (m: Match): { seg: Seg; offset: number } | null => {
    const { pieces, segs } = segsOf(m)
    const p = pieces[0]
    return p ? { seg: segs[p.seg], offset: segs[p.seg].offset + p.from } : null
  }
  const firstSeg = (m: Match): Seg | undefined => startOf(m)?.seg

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

  /** space() 留出的高度 */
  let spaced = 0
  const space = (px: number): void => {
    if (px === spaced) return
    if (px) host.style.setProperty('--ss-find-space', `${px}px`)
    else host.style.removeProperty('--ss-find-space')
    // 内容不跟着动（在最上面时也是：第一行里的当前匹配由 scrollTo 滚到查找栏下面）。
    // 正在平滑地滚过去时改滚到的地方：直接改 scrollTop 会让滚动停在半路，当前匹配（Esc 后选中的）就看不见了
    if (glideTo === null) root().scrollTop += px - spaced
    else {
      glideTo = Math.max(0, glideTo + px - spaced)
      root().scrollTo({ top: glideTo, behavior: 'smooth' })
    }
    spaced = px
  }

  const removeHighlights = (): void => {
    if (owner !== me) return
    CSS.highlights.delete(HIGHLIGHT_ALL)
    CSS.highlights.delete(HIGHLIGHT_CURRENT)
    owner = null
  }

  /**
   * 当前匹配滚进编辑区里看得见的地方（上面躲开查找栏）：在外面时滚到中间；宽表格在自己里面横着滚。
   * 平滑地滚（系统设置了「减少动态效果」时直接到），滚完之前记在 gliding 里。正在平滑地滚时按滚完的位置算看不看得见：
   * 那里看得见就接着滚；那里看不见、现在看得见（刚往回换了一处）就停在这里；都看不见时从现在的位置重新算
   */
  const scrollTo = (r: Range): void => {
    const smooth = motionMs() > 0
    const behavior: ScrollBehavior = smooth ? 'smooth' : 'instant'
    const scroller = root()
    const box = scroller.getBoundingClientRect()
    let rect = r.getBoundingClientRect()
    const table = (r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement)?.closest('table')
    if (table && table.scrollWidth > table.clientWidth) {
      const t = table.getBoundingClientRect()
      const left = Math.max(0, Math.min(table.scrollWidth - table.clientWidth, table.scrollLeft + rect.left - t.left - t.width / 2))
      // 滚不动时（已经到头了）不滚：不然等不到 scrollend
      if ((rect.left < t.left || rect.right > t.right) && Math.abs(left - table.scrollLeft) >= 1) {
        table.scrollTo({ left, behavior })
        if (smooth) {
          gliding.add(table)
          table.addEventListener('scrollend', onScrollEnd, { once: true })
        }
        rect = r.getBoundingClientRect()
      }
    }
    const top = box.top + inset()
    const seen = (ahead: number): boolean => rect.top - ahead >= top && rect.bottom - ahead <= box.bottom
    if (seen(glideTo === null ? 0 : glideTo - scroller.scrollTop)) return
    const max = scroller.scrollHeight - scroller.clientHeight
    const to = Math.max(0, Math.min(max, scroller.scrollTop + rect.top - top - (box.bottom - top) / 2 + rect.height / 2))
    if (seen(0) || Math.abs(to - scroller.scrollTop) < 1) {
      // 停在现在的位置（instant 的滚动打断平滑的那个，不会再有 scrollend）
      if (glideTo !== null) scroller.scrollTo({ top: scroller.scrollTop, behavior: 'instant' })
      glideTo = null
      gliding.delete(scroller)
      return
    }
    scroller.scrollTo({ top: to, behavior })
    if (!smooth) return
    glideTo = to
    gliding.add(scroller)
  }

  /** 当前匹配亮一下再落回平常的颜色：编辑区的 --ss-find-pulse 从 1 回到 0（样子在 FindBar.module.css 的 ::highlight(ss-md-find-current)） */
  const pulseNow = (): void => {
    const ms = motionMs()
    if (ms <= 0 || !painted?.matches[painted.current] || !host.checkVisibility()) return
    pulsing?.cancel()
    pulsing = root().animate([{ '--ss-find-pulse': 1 }, { '--ss-find-pulse': 1, offset: 0.3, easing: motionEase() }, { '--ss-find-pulse': 0 }], { duration: ms })
  }
  /** 编辑区、宽表格平滑地滚完了：都滚完时闪一下 */
  const onScrollEnd = (e: Event): void => {
    const el = e.currentTarget as Element
    gliding.delete(el)
    if (el === root()) glideTo = null
    if (gliding.size || !pulseLater) return
    pulseLater = false
    pulseNow()
  }
  root().addEventListener('scrollend', onScrollEnd)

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
  // 切到别的标签（display: none）时去掉高亮，切回来再画上。平滑地滚着时切走：浏览器把滚动停在半路（没有 scrollend），切回来再滚过去
  const resize = new ResizeObserver(() => {
    if (!host.checkVisibility()) {
      if (gliding.size) cutShort = true
      gliding.clear()
      glideTo = null
      pulseLater = false
      removeHighlights()
    } else if (painted && owner !== me) {
      paint(painted.matches, painted.current, cutShort)
      cutShort = false
    }
  })
  resize.observe(host)
  // 编辑区分成两栏、两边都开着查找栏时：高亮是整个窗口共用的，只有最后画的那个编辑器的看得见。点回这个编辑器（或它的查找栏）时重画
  const area = host.parentElement ?? host
  const regain = (): void => {
    if (painted && owner !== me && host.checkVisibility()) paint(painted.matches, painted.current, false)
  }
  area.addEventListener('focusin', regain)
  area.addEventListener('pointerdown', regain)

  return {
    search(re) {
      collect()
      return findMatches(
        blocks.map((b) => textOf(b)),
        re
      )
    },
    paint,
    pulse() {
      if (gliding.size) pulseLater = true
      else pulseNow()
    },
    space,
    clear() {
      painted = null
      pulseLater = false
      cutShort = false
      pulsing?.cancel()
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
      if (match) {
        expand(match)
        // 跨过加粗、链接等的匹配：选区里有藏着的 ** 等标记。展开这些节点让标记看得见（Vditor 光标进去时也是这样），
        // 不然接着打字会连看不见的标记一起删掉，加粗就坏了
        const { pieces, segs } = segsOf(match)
        for (const p of pieces.length > 1 ? pieces : [])
          for (const node of segs[p.seg].inline) if (!node.contains(r.startContainer) || !node.contains(r.endContainer)) node.classList.add(EXPAND)
      }
      const sel = getSelection()
      sel?.removeAllRanges()
      sel?.addRange(r)
      // 展开出来的节点交给 Vditor 管（光标离开时它自己收起来）
      expanded = null
    },
    replace(matches, template, regex) {
      const first = matches[0]
      const start = first && startOf(first)
      if (!start || !v.ir || !v.undo) return null
      const el = root()
      const back = document.activeElement instanceof HTMLElement ? document.activeElement : null
      unexpand()
      // 打开后 Vditor 还没记下打开时的样子：先记下（这时选区不在编辑区里，记下的没有光标），不然撤销不回去
      if (undoEmpty(v)) v.undo.addToUndoStack(v)
      // 每个要重画的块（编辑区最外面一层）记下一个位置：改字、去掉空了的行内元素之后 Range 还在这个块里
      const spots = new Map<HTMLElement | null, Range>()
      for (const m of matches) {
        const at = startOf(m)
        if (!at || spots.has(at.seg.top)) continue
        const r = document.createRange()
        r.setStart(at.seg.node, at.offset)
        spots.set(at.seg.top, r)
      }
      const emptied = applyReplace(blocks, matches, template, regex)
      // 第一处替换成的字后面（第一处是最后改的，改别处挪不动它）：重画前在这里放一个 <wbr>，Vditor 重画后把光标放在那里。
      // 重画完从光标算出接着往后找的位置：替换成的字里有 ** 等标记、行内公式整个去掉了时，重画后的字和段都和替换前算的不一样
      const len = replacementFor(first, template, regex).length
      const after = document.createRange()
      after.setStart(start.seg.node, start.offset + len)
      for (const node of emptied) node.remove()
      let marked = false
      const mark = (): void => {
        after.insertNode(document.createElement('wbr'))
        marked = true
      }
      const sel = getSelection()
      const select = (r: Range): void => {
        sel?.removeAllRanges()
        sel?.addRange(r)
      }
      // 重画后光标在 <wbr> 处（Vditor 放的）：替换掉了 ⇧↵ 后一整行的字时，markdownBreaks 的 keepEmptyLine 在这里放回了占位的 <br>（好接着在这一行打字）。
      // 替换完焦点回到查找栏，光标不在这一行上：和光标离开这一行一样去掉（dropTrailingBreak），不然屏幕上多一个空行、文件里没有。表格格子里的不动
      const render = (): void => {
        vditor.insertValue('', true)
        const line = caretLine(el)
        if (line && !line.matches('td, th')) dropTrailingBreak(line)
      }
      // 让 Vditor 重画改过的块（和打字之后一样：新写的 Markdown 标记、公式交给 Lute，硬换行由 markdownBreaks 保留）。
      // insertValue('') 不插入东西，只是让 Vditor 按光标所在的块重画（列表、引用、链接引用它自己会扩大范围）；光标在编辑区本身上时重画整篇
      if (spots.size > WHOLE_DOC) {
        mark()
        const r = document.createRange()
        r.setStart(el, 0)
        select(r)
        render()
      } else {
        // 一块一块从后往前；最后一个是第一处所在的块，这时才放 <wbr>（Vditor 重画后找的是编辑区里第一个 <wbr>）
        const list = [...spots.values()].reverse()
        list.forEach((r, i) => {
          // 和后面的列表合在一起重画过了
          if (!r.startContainer.isConnected || r.startContainer === el) return
          if (i === list.length - 1) mark()
          select(r)
          render()
        })
      }
      const caret = marked && sel?.rangeCount ? sel.getRangeAt(0) : null
      collect()
      const pos = caret && el.contains(caret.startContainer) ? posAt(caret.startContainer, caret.startOffset) : { block: first.block, offset: first.start + len }
      // 和 MarkdownEditor 的 edit 一样：preventInput 时 Vditor 只报告内容、记撤销，MarkdownEditor 据此马上标成未保存
      v.ir.preventInput = true
      el.dispatchEvent(new Event('input', { bubbles: true }))
      back?.focus({ preventScroll: true })
      // 现在就记一步撤销（不等 Vditor 停顿 800ms 后再记）：替换完马上 ⌘Z 也撤得回去，一次全部替换只占一步。
      // 这时选区已经回到查找栏，记下的没有光标，等一会儿 Vditor 那次也就不会多记一步只差光标的
      clearTimeout(v.ir.processTimeoutId)
      v.options.input?.(vditor.getValue())
      v.undo.addToUndoStack(v)
      return pos
    },
    undo(redo) {
      if (!v.undo) return
      const back = document.activeElement instanceof HTMLElement ? document.activeElement : null
      // Vditor 撤销后把光标放回记下的位置；没记下光标时它拿当前选区来放，选区得在编辑区里。
      // 放在编辑区失去焦点时的光标处（Vditor 记在 ir.range）：撤销前先把刚打的、还没记下的字记成一步时（markdownUndo.ts）光标记在这里，
      // ⇧⌘Z 重做回来时光标在刚打的字后面（放在编辑区本身的开头时，记下的光标在所有块外面，之后打的字到了最前面）
      const sel = getSelection()
      const r = document.createRange()
      const last = v.ir?.range
      if (last && last.startContainer !== root() && root().contains(last.startContainer)) r.setStart(last.startContainer, last.startOffset)
      else r.setStart(root(), 0)
      sel?.removeAllRanges()
      sel?.addRange(r)
      if (redo) v.undo.redo(v)
      else v.undo.undo(v)
      // Vditor 把光标放回了记下的位置（整篇重画过，caret() 记下的已经不在了）：Esc 回到编辑区、没有匹配时放回这里（focusEditor），不是编辑区开头
      const placed = editorRange()
      if (placed) saved = placed.cloneRange()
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
      area.removeEventListener('focusin', regain)
      area.removeEventListener('pointerdown', regain)
      root().removeEventListener('scrollend', onScrollEnd)
      pulsing?.cancel()
      listeners.clear()
      painted = null
      unexpand()
      removeHighlights()
      space(0)
    }
  }
}
