// Markdown 编辑器（Vditor 即时渲染）的查找、替换里不碰浏览器的部分：哪些字算、怎么匹配、替换时改哪几个文本节点。
// 编辑器里的操作（高亮、滚动、经过 Vditor 替换和撤销）在 vditorFind.ts，查找栏的状态和按键在 hooks/useFindReplace.ts。
//
// 找的是屏幕上看得到、能改的字：段落、标题、列表、引用、表格的格子，代码块、公式块的源码（公式块的源码平时藏着，当前匹配在里面时展开）；
// 不找光标不在时藏起来的 Vditor 标记（**、#、链接地址…）和渲染出来的东西（KaTeX 公式、HTML 预览、emoji）。
// 匹配可以跨过加粗、斜体、链接等行内格式（字分在几个文本节点里），不跨段：段落、列表项、标题、表格的一格、代码块，
// 还有段落里 ⇧↵ 的换行，都是一段的边界；图片、HTML 实体、emoji 这些看得见的东西也把字隔开（不然替换会删掉它另一边的字）。
// 脚注、链接引用的定义开头的 [^1]: / [r]: 不找：正文里引用它的地方是藏着的，只替换了定义这边，引用就断了。

/** 查找选项 */
export interface FindOptions {
  /** 区分大小写 */
  caseSensitive: boolean
  /** 正则表达式 */
  regex: boolean
}

/** 编译好的查找：没填是 null，正则写得不对是 { error } */
export type CompiledQuery = RegExp | { error: string } | null

/** 最多找这么多处（再多高亮、计数都没有意义了） */
export const MAX_MATCHES = 9999

/** 正则里的特殊字符按字面找 */
export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 查找框里的字 → 正则。先按 Unicode 模式编译（\p{Han} 这类能用），不行再按普通模式（\- 这类老写法也能用） */
export function compileQuery(query: string, opts: FindOptions): CompiledQuery {
  if (!query) return null
  const flags = opts.caseSensitive ? 'gm' : 'gim'
  const source = opts.regex ? query : escapeRe(query)
  for (const f of [flags + 'u', flags]) {
    try {
      return new RegExp(source, f)
    } catch {
      // 换一种模式再试
    }
  }
  return { error: '正则表达式有误' }
}

/** 一处匹配：第 block 段的字里 [start, end) */
export interface Match {
  block: number
  start: number
  end: number
  /** exec 的结果，替换时的 $1、$<名字> 用它 */
  exec: RegExpExecArray
}

/** 在每一段的字里找（不跨段）。只匹配到空字符串的（^、a* 之类）不算 */
export function findMatches(texts: readonly string[], re: RegExp, max = MAX_MATCHES): Match[] {
  const out: Match[] = []
  const g = re.global ? re : new RegExp(re.source, re.flags + 'g')
  for (let block = 0; block < texts.length && out.length < max; block++) {
    const text = texts[block]
    g.lastIndex = 0
    for (let m = g.exec(text); m && out.length < max; m = g.exec(text)) {
      if (m[0]) {
        out.push({ block, start: m.index, end: m.index + m[0].length, exec: m })
        continue
      }
      // 空匹配：往后挪一个字（Unicode 模式下不拆开代理对）
      const c = text.charCodeAt(g.lastIndex)
      g.lastIndex += g.unicode && c >= 0xd800 && c <= 0xdbff ? 2 : 1
    }
  }
  return out
}

/** 匹配落在一段里第 seg 个片段的 [from, to)（片段自己的字里的位置） */
export interface Piece {
  seg: number
  from: number
  to: number
}

/** 这一段各片段的长度 → 匹配 [start, end) 分在哪几个片段里 */
export function piecesOf(lengths: readonly number[], start: number, end: number): Piece[] {
  const out: Piece[] = []
  let at = 0
  lengths.forEach((len, seg) => {
    const from = Math.max(start, at)
    const to = Math.min(end, at + len)
    if (from < to) out.push({ seg, from: from - at, to: to - at })
    at += len
  })
  return out
}

/** 正则替换的 $$、$&、$`、$'、$1–$99、$<名字>（和 String.prototype.replace 一样） */
export function expandReplacement(template: string, m: RegExpExecArray): string {
  return template.replace(/\$([$&`']|<[^>]*>|\d{1,2})/g, (all, t: string) => {
    if (t === '$') return '$'
    if (t === '&') return m[0]
    if (t === '`') return m.input.slice(0, m.index)
    if (t === "'") return m.input.slice(m.index + m[0].length)
    if (t[0] === '<') return m.groups ? (m.groups[t.slice(1, -1)] ?? '') : all
    // 两位数的组不存在时按一位数算，后面那个数字原样留着
    const n = Number(t)
    if (t.length === 2 && n >= 1 && n < m.length) return m[n] ?? ''
    const one = Number(t[0])
    return one >= 1 && one < m.length ? (m[one] ?? '') + t.slice(1) : all
  })
}

/** 替换成什么：正则模式下展开 $1 等，不然原样 */
export const replacementFor = (m: Match, template: string, regex: boolean): string => (regex ? expandReplacement(template, m.exec) : template)

/** 替换时对一个片段的改动：第 block 段第 seg 个片段的 [from, to) 换成 text */
export interface Edit {
  block: number
  seg: number
  from: number
  to: number
  text: string
}

/**
 * 替换这些匹配：替换成的字放进匹配开头所在的片段（和开头的字一样的格式），后面几个片段里匹配到的字删掉，中间的标记（加粗的 ** 等）不动。
 * blocks：每一段各片段的字。返回的改动从后往前排，按顺序改的话前面的位置不会变
 */
export function planReplace(blocks: readonly (readonly { text: string }[])[], matches: readonly Match[], template: string, regex: boolean): Edit[] {
  const edits: Edit[] = []
  for (const m of matches) {
    const pieces = piecesOf(
      blocks[m.block].map((s) => s.text.length),
      m.start,
      m.end
    )
    const text = replacementFor(m, template, regex)
    pieces.forEach((p, i) => edits.push({ block: m.block, ...p, text: i ? '' : text }))
  }
  return edits.sort((a, b) => b.block - a.block || b.seg - a.seg || b.from - a.from)
}

/** 第 block 段的字里第 offset 个字的位置 */
export interface Pos {
  block: number
  offset: number
}

/** pos 处或后面的第一处匹配（后面没有了从头开始）；没有匹配是 -1 */
export function indexAtOrAfter(matches: readonly Match[], pos: Pos | null): number {
  if (!matches.length) return -1
  if (!pos) return 0
  const i = matches.findIndex((m) => m.block > pos.block || (m.block === pos.block && m.start >= pos.offset))
  return i < 0 ? 0 : i
}

/** 计数：「3/12」，没有匹配「无结果」；找到的太多时「3/9999+」 */
export function countLabel(current: number, total: number): string {
  if (!total) return '无结果'
  return `${current < 0 ? '?' : current + 1}/${total}${total >= MAX_MATCHES ? '+' : ''}`
}

// ---- 编辑区的 DOM 里哪些字算 ----

/** collectBlocks 用到的文本节点（浏览器的 Text；单元测试里是假的） */
export interface TextLike {
  readonly nodeType: number
  data: string
}

/** collectBlocks 用到的元素（浏览器的 Element；单元测试里是假的） */
export interface ElementLike {
  readonly nodeType: number
  readonly tagName: string
  readonly childNodes: ArrayLike<unknown>
  getAttribute(name: string): string | null
}

/** 一个片段：文本节点 node 里从 offset 开始的 text（零宽空格把一个节点分成几个片段，零宽空格本身不算） */
export interface Segment<T extends TextLike = TextLike, E extends ElementLike = ElementLike> {
  node: T
  offset: number
  text: string
  /** 编辑区最外面那一层的块（root 的子元素）：替换后让 Vditor 重画它 */
  top: E | null
  /** 外面套着的 Vditor 行内元素（加粗、斜体、链接、行内公式…，从外到里）：替换后里面没有字了就整个去掉 */
  inline: E[]
  /** 光标不在时藏起来的源码（公式、HTML 块）所在的 Vditor 节点：当前匹配在这里时展开它 */
  hidden: E | null
}

/** 不换段的元素（别的都是块：进出都算一段的边界） */
const INLINE = new Set(['SPAN', 'STRONG', 'EM', 'S', 'DEL', 'INS', 'CODE', 'A', 'B', 'I', 'U', 'SUP', 'SUB', 'MARK', 'SMALL', 'KBD', 'ABBR', 'Q', 'CITE', 'LABEL', 'WBR'])
/** 不算字、但把两边的字隔开的元素：换行、图片、勾选框 */
const SEPARATOR = new Set(['BR', 'IMG', 'INPUT'])
/** 定义开头是标签（[^1]: 、[r]: ）的块：脚注的定义、链接引用的定义 */
const DEFS = new Set(['footnotes-def', 'link-ref-defs-block'])
const DEF_LABEL = /^ {0,3}\[[^\]\n]*\]:[ \t]*/gm

const hasClass = (el: ElementLike, name: string): boolean => ` ${el.getAttribute('class') ?? ''} `.includes(` ${name} `)

const elementsOf = (el: ElementLike): ElementLike[] => (Array.from(el.childNodes) as ElementLike[]).filter((c) => c.nodeType === 1)

/**
 * 画成图的 Mermaid 代码块（markdownMermaid.ts：里面有放图的 .ss-mermaid，有图或者还在第一次画）：原文平时藏着，和公式块一样，
 * 当前匹配在它的原文里时展开它。图本身是一张图片，没有字，找不到
 */
const drawnDiagram = (node: ElementLike | null): boolean =>
  !!node &&
  elementsOf(node).some((c) => hasClass(c, 'ss-mermaid') && (c.getAttribute('data-state') === 'loading' || elementsOf(c).some((i) => i.tagName.toUpperCase() === 'IMG')))

/**
 * 编辑区 root（Vditor 的 pre.vditor-reset）里能查找的字，按段分好：每段是几个片段，连起来就是这一段的字。
 * 不算的：预览（.vditor-ir__preview、data-render 的渲染结果；Mermaid 的图是图片，也没有字）、藏起来的标记（.vditor-ir__marker，代码块等的开头结尾标记）、
 * HTML 实体的源码、脚注和链接引用定义开头的标签；算的：代码块、公式块、HTML 块、行内公式的源码（.vditor-ir__marker--pre，自己算一段）。
 * 看得见的预览（emoji、HTML 实体、脚注的角标）、图片和换行一样把两边的字分成两段
 */
export function collectBlocks<T extends TextLike, E extends ElementLike>(root: E): Segment<T, E>[][] {
  const blocks: Segment<T, E>[][] = []
  let run: Segment<T, E>[] | null = null
  const cut = (): void => {
    run = null
  }
  const walk = (el: E, top: E | null, inline: E[], owner: E | null, hidden: E | null): void => {
    for (const child of Array.from(el.childNodes) as (T | E)[]) {
      if (child.nodeType === 3) {
        const data = (child as T).data
        // 定义开头的标签换成 \0：和别的字断开、不算；零宽空格只是不算
        const masked = DEFS.has(el.getAttribute('data-type') ?? '') ? data.replace(DEF_LABEL, (label) => '\0'.repeat(label.length)) : data
        for (const m of masked.matchAll(/\0+|[^\0\u200b]+/g)) {
          if (m[0][0] === '\0') cut()
          else {
            if (!run) blocks.push((run = []))
            run.push({ node: child as T, offset: m.index, text: m[0], top, inline, hidden })
          }
        }
        continue
      }
      if (child.nodeType !== 1) continue
      const c = child as E
      const tag = c.tagName.toUpperCase()
      if (SEPARATOR.has(tag)) {
        cut()
        continue
      }
      const type = c.getAttribute('data-type') ?? ''
      if (type.endsWith('-marker')) continue
      if (hasClass(c, 'vditor-ir__preview') || c.getAttribute('data-render') !== null || type === 'html-entity') {
        cut()
        continue
      }
      const source = hasClass(c, 'vditor-ir__marker--pre')
      const marker = hasClass(c, 'vditor-ir__marker')
      if (marker && !source) continue
      const block = !INLINE.has(tag)
      const node = hasClass(c, 'vditor-ir__node')
      if (block || source) cut()
      walk(c, top ?? c, block ? [] : node ? [...inline, c] : inline, node ? c : owner, source && (marker || drawnDiagram(owner)) ? owner : hidden)
      if (block || source) cut()
    }
  }
  walk(root, null, [], null, null)
  return blocks
}

/** 这些片段连起来的字 */
export const textOf = (segs: readonly { text: string }[]): string => segs.map((s) => s.text).join('')

/** el 里面有没有图片、勾选框（没有字也不能整个去掉） */
function hasObject(el: ElementLike): boolean {
  return (Array.from(el.childNodes) as ElementLike[]).some((c) => c.nodeType === 1 && (/^(IMG|INPUT)$/i.test(c.tagName) || hasObject(c)))
}

/**
 * 替换改了这些片段之后，里面一个能查找的字都不剩了的 Vditor 行内元素（加粗、链接、行内公式…）：整个去掉，
 * 不然留下「****」「[](地址)」「$$」这样的空标记。外层也空了时只返回外层；里面有图片的不算
 */
export function emptiedInline<E extends ElementLike>(touched: readonly Segment<TextLike, E>[]): E[] {
  const out: E[] = []
  for (const s of touched)
    for (const el of s.inline) {
      if (out.includes(el)) break
      if (!textOf(collectBlocks(el).flat()) && !hasObject(el)) {
        out.push(el)
        break
      }
    }
  return out
}

/** applyReplace 改的文本节点（浏览器的 Text；单元测试里是假的） */
export interface EditableText extends TextLike {
  replaceData(offset: number, count: number, data: string): void
}

/** 片段在反斜杠转义（\*）里时，转义的 \ 那个文本节点 */
function escapeMarker(s: Segment): TextLike | undefined {
  const esc = s.inline.find((el) => el.getAttribute('data-type') === 'backslash')
  const marker = esc && (Array.from(esc.childNodes) as ElementLike[]).find((c) => c.nodeType === 1 && hasClass(c, 'vditor-ir__marker'))
  return marker ? (Array.from(marker.childNodes) as TextLike[]).find((c) => c.nodeType === 3) : undefined
}

/**
 * 替换这些匹配：按 planReplace 改文本节点。替换成的字放进了反斜杠转义（\*）里时，转义的 \ 也去掉：
 * 不然它转义的是替换成的第一个字，或者留下一个看得见的反斜杠（\* 换成 × 存成 \×）。
 * 返回改完后里面一个能查找的字都不剩的行内元素（emptiedInline），调用的去掉它们
 */
export function applyReplace<T extends EditableText, E extends ElementLike>(blocks: readonly (readonly Segment<T, E>[])[], matches: readonly Match[], template: string, regex: boolean): E[] {
  const touched: Segment<T, E>[] = []
  for (const m of matches) {
    const segs = blocks[m.block]
    piecesOf(
      segs.map((s) => s.text.length),
      m.start,
      m.end
    ).forEach((p) => touched.push(segs[p.seg]))
  }
  for (const e of planReplace(blocks, matches, template, regex)) {
    const s = blocks[e.block][e.seg]
    s.node.replaceData(s.offset + e.from, e.to - e.from, e.text)
    const marker = e.text ? escapeMarker(s) : undefined
    if (marker) marker.data = ''
  }
  return emptiedInline(touched)
}

// ---- ⌘F 由谁管 ----

/** 按键的目标、编辑器（浏览器的 Element；单元测试里是假的） */
export interface KeyTarget {
  readonly isContentEditable?: boolean
  readonly tagName?: string
  closest?(selectors: string): unknown
}

const dialogOf = (el: KeyTarget): unknown => el.closest?.('[role="dialog"], .ant-modal-wrap') ?? null

/**
 * 焦点不在编辑器里时按 ⌘F：焦点在文件树、标签、按钮上（或者 body）时看得见的编辑器管（刚从文件树、标签打开文件时焦点就在那里）；
 * 在能打字的地方（输入框、终端、别的编辑区）时交给那里。在弹窗里时只管同一个弹窗里的编辑器。
 * 编辑区分成两栏时两边的编辑器都看得见：只有焦点那一栏的管（另一栏的编辑区带 data-group-idle，见 EditorTabs）
 */
export const ownsFindKey = (target: KeyTarget, editor: KeyTarget): boolean =>
  !target.isContentEditable &&
  !/^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName ?? '') &&
  dialogOf(target) === dialogOf(editor) &&
  !editor.closest?.('[data-group-idle]')
