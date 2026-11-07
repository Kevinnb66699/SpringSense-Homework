// 「源码 + 预览」两边一起滚：按块对齐——左边原文顶上是第几块的第几行，右边预览就滚到这一块的对应位置（块里按比例），反过来也一样。
// 每块是原文的哪几行用 markdownBlocks.ts 的 sourceChunks 找（和保存时只重写改了的块用的同一套）；找不到、预览里的块数对不上时按比例。
// a 是原文（CodeMirror）那边，b 是预览那边；位置都是 px，从滚动区内容的最上面算
import type { EditorView } from '@codemirror/view'
import { sourceChunks, topBlocks, type BlockLute } from './markdownBlocks'
import { mathOptions } from './markdownMath'

/**
 * 原文比这长（字数，不是字节：中文一个字算一个）时不找每块在哪几行，按比例同步：每次停下来不打字都要重新找，
 * 整篇交给 Lute 画一遍的这一步省不掉（5 万字约 100 毫秒，再长打字时就会顿一下）
 */
export const SYNC_MAX_CHARS = 50_000

/** 预览里每一块（顶层元素）是原文的哪几行 */
export interface BlockLines {
  /** 预览里应该有几块：Lute 读出的顶层块，不算引用式链接的地址、脚注（它们不画在原来的地方） */
  count: number
  /** 前几块各是原文的第几行到第几行（从 0 开始，含两头）；找不到的块和它后面的都不在里面 */
  lines: [number, number][]
  /** 前这么多块一定和预览里的一一对应：第一个 HTML 块之前（HTML 块画出来可能和后面几块合成一个元素，如 <details> 里面写 Markdown） */
  exact: number
}

const DEFS = /^<div data-block="0" data-type="(?:link-ref-defs|footnotes)-block"/
const HTML_BLOCK = /^<div data-block="0" data-type="html-block"/

/**
 * 记着上一次单独画过的东西（每块转回的 Markdown、一段原文画出来的样子）的 Lute：边打字边找每块在哪几行时大多数块没变，不用再画
 * （找一遍的大半时间花在一块一块地画上）。next()：开始新的一次，只留上一次用到的，不会越记越多
 */
export function memoLute(lute: BlockLute): BlockLute & { next(): void } {
  let last = new Map<string, string>()
  let now = new Map<string, string>()
  const memo =
    (tag: string, run: (s: string) => string) =>
    (s: string): string => {
      const key = tag + s
      const v = now.get(key) ?? last.get(key) ?? run(s)
      now.set(key, v)
      return v
    }
  return {
    Md2VditorIRDOM: memo('<', (s) => lute.Md2VditorIRDOM(s)),
    VditorIRDOM2Md: memo('>', (s) => lute.VditorIRDOM2Md(s)),
    next() {
      last = now
      now = new Map()
    }
  }
}

/**
 * source 的每一块是第几行到第几行（太长的返回 null，按比例）。lute：Vditor 的 Lute（画预览时加载的 window.Lute）；
 * chunks：一块一块画用的（边打字边找时传 memoLute 的，整篇还是用 lute 画）
 */
export function blockLines(lute: BlockLute, source: string, chunks: BlockLute = lute): BlockLines | null {
  if (source.length > SYNC_MAX_CHARS) return null
  // 和 keepSourceBlocks 一样：转不出东西的块（空段落）不算
  const all = topBlocks(lute.Md2VditorIRDOM(source))
  const mds = all.map((b) => chunks.VditorIRDOM2Md(b).replace(/^\n+|\n+$/g, ''))
  const blocks = all.filter((_, i) => mds[i])
  const spans = sourceChunks(
    chunks,
    source,
    blocks,
    mds.filter(Boolean).map((md) => md.split('\n').length)
  )
  const starts = [0]
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
  /** 第 offset 个字在第几行（二分查找） */
  const lineOf = (offset: number): number => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const lines: [number, number][] = []
  let count = 0
  let exact = -1
  blocks.forEach((b, i) => {
    if (DEFS.test(b)) return
    if (exact < 0 && HTML_BLOCK.test(b)) exact = count
    if (i < spans.length) lines.push([lineOf(spans[i].start), lineOf(spans[i].end)])
    count++
  })
  return { count, lines, exact: exact < 0 ? count : exact }
}

/** 预览里有 previewCount 块时，前几块能按 map 对齐：块数对得上时是找到了行的那些，对不上时只到第一个 HTML 块之前 */
export function alignedBlocks(map: BlockLines | null, previewCount: number): number {
  if (!map) return 0
  return previewCount === map.count ? map.lines.length : Math.min(map.lines.length, map.exact, previewCount)
}

/** 两边对应的一对位置 */
export interface SyncPoint {
  a: number
  b: number
}

/** 一块在两边的上沿、下沿 */
export interface BlockBox {
  a0: number
  a1: number
  b0: number
  b1: number
}

/**
 * 两边对应的位置，从上到下：(0, 0)、每块的上沿和下沿、两边都滚到底 (aMax, bMax)；往回走了的（量出来不对）不要。
 * blocks 为空时就是按比例
 */
export function syncPoints(blocks: BlockBox[], aMax: number, bMax: number): SyncPoint[] {
  const points: SyncPoint[] = [{ a: 0, b: 0 }]
  const add = (a: number, b: number): void => {
    const last = points[points.length - 1]
    if (a < last.a || b < last.b || (a === last.a && b === last.b)) return
    points.push({ a, b })
  }
  for (const k of blocks) {
    add(k.a0, k.b0)
    add(k.a1, k.b1)
  }
  add(aMax, bMax)
  return points
}

/** a 这边滚到 y 时 b 那边滚到哪：在两个对应位置之间按比例；最后一个之后一样多（滚不了那么多的由浏览器停在底上） */
export function mapScroll(points: SyncPoint[], y: number): number {
  if (!points.length) return y
  if (y <= points[0].a) return points[0].b
  let lo = 0
  let hi = points.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (points[mid].a <= y) lo = mid
    else hi = mid - 1
  }
  const p = points[lo]
  const q = points[lo + 1]
  if (!q) return p.b + (y - p.a)
  return q.a === p.a ? q.b : p.b + ((y - p.a) / (q.a - p.a)) * (q.b - p.b)
}

/** 反过来（b 这边滚到哪时 a 那边滚到哪） */
export const swapPoints = (points: SyncPoint[]): SyncPoint[] => points.map((p) => ({ a: p.b, b: p.a }))

interface LuteEngine extends BlockLute {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
}
let spanLute: LuteEngine | null = null

/** 找每块在哪几行用的 Lute（和编辑器、预览一样的设置）；预览画出来之前 Vditor 还没加载 Lute，返回 null */
export function luteForLines(): BlockLute | null {
  if (spanLute) return spanLute
  const Lute = (globalThis as { Lute?: { New(): LuteEngine } }).Lute
  if (!Lute) return null
  const lute = Lute.New()
  lute.SetInlineMathAllowDigitAfterOpenMarker(mathOptions().inlineDigit)
  lute.SetVditorCodeBlockPreview(false)
  lute.SetSanitize(true)
  spanLute = lute
  return lute
}

type Side = 'source' | 'preview'
/** 用户自己在动哪边（滚、点、按键、触摸）：从这边同步到另一边 */
const INPUTS = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const

export interface ScrollSync {
  /** 内容、大小变了（预览画好了、找好了每块在哪几行）：按最后动的那边再对一次 */
  resync(): void
  stop(): void
}

/**
 * 原文（CodeMirror 的滚动区）和预览（preview 滚动区；blocks() 是里面放顶层块的元素）一起滚。
 * 谁在动看用户最后在哪边滚、点、按键（一开始是原文）：只从那边同步到另一边，另一边被带着滚时不再反过来带（不会来回打架）。
 * 原文的位置用 CodeMirror 量的行高（没画出来的行是它估的，和它的滚动高度一致）；lines() 是预览当前内容的每块在哪几行
 */
export function syncScroll(opts: { view: EditorView; preview: HTMLElement; blocks(): HTMLElement | null; lines(): BlockLines | null }): ScrollSync {
  const { view, preview } = opts
  const source = view.scrollDOM
  let driver: Side = 'source'

  const points = (): SyncPoint[] => {
    const aMax = Math.max(0, source.scrollHeight - source.clientHeight)
    const bMax = Math.max(0, preview.scrollHeight - preview.clientHeight)
    const el = opts.blocks()
    const map = opts.lines()
    const boxes: BlockBox[] = []
    if (el && map) {
      // 脚注画在最后（Lute 的 footnotes-defs-div），不算一块
      const kids = Array.from(el.children).filter((k) => !k.classList.contains('footnotes-defs-div'))
      const n = alignedBlocks(map, kids.length)
      const doc = view.state.doc
      const sr = source.getBoundingClientRect()
      const pr = preview.getBoundingClientRect()
      // CodeMirror 量的行高从文档开头算：加上文档在滚动区内容里的位置
      const aOff = view.documentTop - sr.top + source.scrollTop
      const bOff = preview.scrollTop - pr.top
      for (let i = 0; i < n; i++) {
        const [s, e] = map.lines[i]
        // 行数是按预览那时的内容算的，之后又删了几行
        if (e >= doc.lines) break
        const r = kids[i].getBoundingClientRect()
        boxes.push({
          a0: view.lineBlockAt(doc.line(s + 1).from).top + aOff,
          a1: view.lineBlockAt(doc.line(e + 1).to).bottom + aOff,
          b0: r.top + bOff,
          b1: r.bottom + bOff
        })
      }
    }
    return syncPoints(boxes, aMax, bMax)
  }

  const sync = (from: Side): void => {
    // 藏起来时（标签没切过来、预览收起了）量不出来
    if (!source.clientHeight || !preview.clientHeight) return
    const p = points()
    if (from === 'source') preview.scrollTop = mapScroll(p, source.scrollTop)
    else source.scrollTop = mapScroll(swapPoints(p), preview.scrollTop)
  }

  const onSource = (): void => {
    if (driver === 'source') sync('source')
  }
  const onPreview = (): void => {
    if (driver === 'preview') sync('preview')
  }
  const bySource = (): void => {
    driver = 'source'
  }
  const byPreview = (): void => {
    driver = 'preview'
  }
  source.addEventListener('scroll', onSource, { passive: true })
  preview.addEventListener('scroll', onPreview, { passive: true })
  for (const t of INPUTS) {
    view.dom.addEventListener(t, bySource, { capture: true, passive: true })
    preview.addEventListener(t, byPreview, { capture: true, passive: true })
  }
  // 图片、公式晚一点才撑开，窗口、栏宽变了，原文换行变了：再对一次
  let frame = 0
  const resync = (): void => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => sync(driver))
  }
  const ro = new ResizeObserver(resync)
  ro.observe(preview)
  if (preview.firstElementChild) ro.observe(preview.firstElementChild)
  ro.observe(view.contentDOM)
  resync()

  return {
    resync,
    stop() {
      cancelAnimationFrame(frame)
      ro.disconnect()
      source.removeEventListener('scroll', onSource)
      preview.removeEventListener('scroll', onPreview)
      for (const t of INPUTS) {
        view.dom.removeEventListener(t, bySource, true)
        preview.removeEventListener(t, byPreview, true)
      }
    }
  }
}
