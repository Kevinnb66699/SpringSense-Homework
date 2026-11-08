/**
 * 公式块存成什么样（#39）。文件里写成一行的公式块（$$x+y$$）Lute 画成和三行的（$$ / x+y / $$）一样的公式块，转回 Markdown 时总写成三行：
 * 没改这个公式、只改了同一个列表（引用）里别的字，它也变成了三行。现在：
 * - 写成一行的公式块没改：照原样（$$ x+y $$ 里的空格也不变）；改了、内容还是一行：还写成一行（$$x+z$$）；改成了几行（公式里按了回车）的照 Lute 写成几行。
 *   新写的公式块照旧是三行（和以前一样）。
 *   做法：打开时找出原文里写成一行的公式块（mathSources，和编辑区里的公式块按先后、内容对上），编辑区里的这些公式块标上 ONE_LINE（值是原文那一行）；
 *   Vditor 每次输入都把改了的块交给 Lute 重画（SpinVditorIRDOM），重画出来的是新的元素：标记搬过去（carryOneLine）；
 *   保存时（oneLineMath）把标着的、Lute 写成三行的公式块换回一行。没标的、找不到对应的照 Lute 的，和以前一样。
 * - 列表项里的引用，Lute 转出来最后总多一行只有「>」的空行（改了这个列表就多一行）：去掉（dropStrayQuoteLines）；
 * - 公式块前后新开的、还没打字的空行（markdownMathCaret.ts）不存（dropEmptyGaps）：文件里不多出空行、「>」行。
 * 后两样换在编辑器 Lute 的 VditorIRDOM2Md 上（和 markdownBreaks.ts 一样），markdownBlocks.ts 比较块、整篇转出来时都一样用它；
 * 一行的公式块在 markdownBlocks.ts 拼好之后换（要用编辑区里的标记，比较块时不看它，没改的块照原文）。
 */
import { GAP } from './markdownMathCaret'

/** 编辑区里公式块（.vditor-ir__node）上的标记：原文里写成一行，值是原文那一行（容器标记后面的 $$…$$） */
export const ONE_LINE = 'data-math-line'

/** 一行开头的容器标记：引用的 >，列表项的 -、*、+、1.、1)（后面要有空格），和它们前后的空格 */
const PREFIX = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)[ \t]*))*[ \t]*/
/** 列表项开头的一行 */
const LIST_ITEM = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/
/** 代码块的开头、结尾（``` 或 ~~~） */
const FENCE = /^(`{3,}|~{3,})/

/** Markdown 原文里的一个公式块 */
export interface MathSource {
  /** 第一行、最后一行是第几行（从 0 数） */
  first: number
  last: number
  /** 第一行开头的容器标记 */
  prefix: string
  /** 写成一行的：容器标记后面的字（$$…$$ 和后面的空格）；几行的是 null */
  line: string | null
  /** 公式的内容（和 Lute 画出来的一样：一行的去掉两头的空格） */
  content: string
}

/** 写成一行的公式块（容器标记后面的 $$…$$）里的公式 */
const contentOf = (line: string): string => line.trimEnd().slice(2, -2).trim()

/**
 * md 里的公式块（按先后），和 Lute 的认法一样：容器标记后面以 $$ 开头的一行开始，这一行以 $$ 结尾的是一行的，
 * 不然到以 $$ 结尾的一行为止（容器先完了也算完）。代码块里的不算。HTML 块里的、缩进的代码块里的认不出来（会多出来），配对时（pair）按内容跳过
 */
export function mathSources(md: string): MathSource[] {
  const lines = md.split('\n').map((l) => l.replace(/\r$/, ''))
  const out: MathSource[] = []
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const prefix = PREFIX.exec(lines[i])?.[0] ?? ''
    const inner = lines[i].slice(prefix.length)
    const f = FENCE.exec(inner)?.[1]
    if (fence) {
      if (f && f[0] === fence[0] && f.length >= fence.length && !inner.slice(f.length).trim()) fence = ''
      continue
    }
    if (f) {
      fence = f
      continue
    }
    if (!inner.startsWith('$$')) continue
    const rest = inner.slice(2).trimEnd()
    if (rest.endsWith('$$')) {
      out.push({ first: i, last: i, prefix, line: inner, content: contentOf(inner) })
      continue
    }
    // 后面几行在同样的容器里：列表项的标记换成空格（引用里的空行只有「>」）
    const cont = prefix.replace(/[-+*]|\d{1,9}[.)]/g, (m) => ' '.repeat(m.length))
    const body = rest.trim() ? [rest] : []
    let last = lines.length - 1
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]
      const at = l.startsWith(cont) ? cont.length : l.startsWith(cont.trimEnd()) ? cont.trimEnd().length : -1
      if (at < 0) {
        last = j - 1
        break
      }
      const text = l.slice(at).trimEnd()
      if (text.endsWith('$$')) {
        if (text.slice(0, -2).trim()) body.push(text.slice(0, -2))
        last = j
        break
      }
      body.push(text)
    }
    out.push({ first: i, last, prefix, line: null, content: body.join('\n') })
    i = last
  }
  return out
}

/** 比较公式内容时不管空白 */
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** 公式块（按先后的内容）配上 sources 里的哪一个：按先后，内容一样的才配上（多出来的跳过）；配不上的是 null */
function pair(sources: MathSource[], contents: string[]): (MathSource | null)[] {
  let from = 0
  return contents.map((c) => {
    for (let k = from; k < sources.length; k++) {
      if (norm(sources[k].content) !== norm(c)) continue
      from = k + 1
      return sources[k]
    }
    return null
  })
}

/** 原文 source 里写成一行的公式块：contents 是编辑区里的公式块（按先后）的内容，返回每一个在原文里的那一行（不是一行的、对不上的是 null） */
export function oneLineSources(source: string, contents: string[]): (string | null)[] {
  return pair(mathSources(source), contents).map((s) => (s?.line && s.content ? s.line : null))
}

// 开始标签（属性值里可以有 >）
const DIV = /<div\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g
const CODE = /<code\b[^>]*\bdata-type="math-block"[^>]*>([\s\S]*?)<\/code>/g

const unescape = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&')
const escapeAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 编辑区 HTML 里的一个公式块 */
interface MathNode {
  /** 开始标签的 > 在哪 */
  tagEnd: number
  /** 标着的原文那一行（没标是 null） */
  line: string | null
  /** 公式的原文（光标 <wbr> 等去掉） */
  content: string
}

/** html 里的公式块（Lute 画的 div.vditor-ir__node[data-type="math-block"]，按先后） */
function mathNodes(html: string): MathNode[] {
  const nodes: MathNode[] = []
  const re = new RegExp(DIV.source, 'g')
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const attrs = m[1]
    if (!/\sdata-type="math-block"/.test(attrs) || !/\sclass="[^"]*\bvditor-ir__node\b/.test(attrs)) continue
    const code = new RegExp(CODE.source, 'g')
    code.lastIndex = re.lastIndex
    const c = code.exec(html)
    const line = new RegExp(`\\s${ONE_LINE}="([^"]*)"`).exec(attrs)?.[1]
    nodes.push({
      tagEnd: re.lastIndex - 1,
      line: line === undefined ? null : unescape(line),
      content: c ? unescape(c[1].replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')) : ''
    })
  }
  return nodes
}

/**
 * Lute 重画前（before）、重画后（after）的 HTML：before 里公式块上的 ONE_LINE 搬到 after 里对应的公式块上（重画出来的没有这个标记）。
 * 公式块一样多时按先后对应（改了内容的也是它）；不一样多（打字新写了、删掉了公式块）时按内容对应，对不上的不标
 */
export function carryOneLine(before: string, after: string): string {
  if (!before.includes(ONE_LINE)) return after
  const from = mathNodes(before)
  const to = mathNodes(after)
  if (!to.length || !from.some((n) => n.line !== null)) return after
  let lines: (string | null)[]
  if (from.length === to.length) lines = from.map((n) => n.line)
  else {
    let k = 0
    lines = to.map((n) => {
      const i = from.findIndex((f, j) => j >= k && norm(f.content) === norm(n.content))
      if (i < 0) return null
      k = i + 1
      return from[i].line
    })
  }
  let out = after
  for (let i = to.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (line === null || to[i].line !== null) continue
    out = `${out.slice(0, to[i].tagEnd)} ${ONE_LINE}="${escapeAttr(line)}"${out.slice(to[i].tagEnd)}`
  }
  return out
}

/** 公式块前后新开的、还没打字的空行（markdownMathCaret.ts 的 GAP）：只有零宽空格、空白、光标、占位的 <br> */
const EMPTY_GAP = new RegExp(`<p\\b(?:[^>"']|"[^"]*"|'[^']*')*\\s${GAP}\\b(?:[^>"']|"[^"]*"|'[^']*')*>(?:[\\s​]|<wbr\\s*/?>|<br\\s*/?>)*</p>`, 'g')

/** 转 Markdown 前：去掉公式块前后新开的、还没打字的空行（不然存成一个空行，引用里是一行「>」） */
export function dropEmptyGaps(html: string): string {
  return html.includes(GAP) ? html.replace(EMPTY_GAP, '') : html
}

/**
 * Lute 转出来的 Markdown：列表项里的引用最后多出来的只有「>」的一行去掉（「1. 字\n   > 引用\n   >\n2. 字」里的「   >」）。
 * 只去掉引用的最后一行（下一行不再是这个引用）、后面是空行、列表项或者结尾的：引用最后的空行本来就不算，Lute 读回来一样；代码块里的不动
 */
export function dropStrayQuoteLines(md: string): string {
  if (!/>[ \t]*\r?$/m.test(md)) return md
  const lines = md.split('\n')
  const plain = lines.map((l) => l.replace(/\r$/, ''))
  // 代码块里的行
  const code = new Set<number>()
  let fence = ''
  plain.forEach((line, i) => {
    const inner = line.slice(PREFIX.exec(line)?.[0].length ?? 0)
    const f = FENCE.exec(inner)?.[1]
    if (fence) {
      if (f && f[0] === fence[0] && f.length >= fence.length && !inner.slice(f.length).trim()) fence = ''
      else code.add(i)
    } else if (f) fence = f
  })
  const keep = plain.map(() => true)
  // 从后往前：几行连着的「>」都去掉
  let next: string | undefined
  for (let i = plain.length - 1; i >= 0; i--) {
    const m = /^([ \t>]*)>[ \t]*$/.exec(plain[i])
    const quote = m ? `${m[1]}>` : ''
    const prev = plain[i - 1]
    const stray =
      !!m &&
      !code.has(i) &&
      prev !== undefined &&
      prev.startsWith(quote) &&
      (next === undefined || (!next.startsWith(quote) && (/^[ \t>]*$/.test(next) || LIST_ITEM.test(next))))
    if (stray) keep[i] = false
    else next = plain[i]
  }
  return lines.filter((_, i) => keep[i]).join('\n')
}

/** 标着 ONE_LINE（原文那一行 line）的公式块，现在的内容是 content：写成一行的样子；内容不止一行、空的、一行里写不清的（有 $$、以 $ 开头）是 null */
function oneLineText(line: string, content: string): string | null {
  const c = content.trim()
  if (!c || c.includes('\n') || c.includes('$$') || c.startsWith('$')) return null
  return c === contentOf(line) ? line : `$$${c}$$`
}

/**
 * 保存的 Markdown（md，markdownBlocks.ts 拼好的）里，标着 ONE_LINE 的公式块（html 是编辑区的 HTML）被 Lute 写成了三行的（$$ / 内容 / $$），
 * 换回一行：没改的照原文那一行，改了的写成 $$内容$$。别的都不变（原文里就是一行的、没标的、配不上的）
 */
export function oneLineMath(md: string, html: string): string {
  if (!html.includes(ONE_LINE)) return md
  const nodes = mathNodes(html)
  if (!nodes.some((n) => n.line !== null)) return md
  const sources = mathSources(md)
  const paired = pair(sources, nodes.map((n) => n.content))
  const lines = md.split('\n')
  for (let k = nodes.length - 1; k >= 0; k--) {
    const n = nodes[k]
    const s = paired[k]
    if (n.line === null || !s || s.line !== null || s.last !== s.first + 2) continue
    const one = oneLineText(n.line, n.content)
    const open = lines[s.first].replace(/\r$/, '')
    const close = lines[s.last]
    if (!one || open.slice(s.prefix.length) !== '$$' || close.replace(/\r$/, '').trim().slice(-2) !== '$$') continue
    lines.splice(s.first, 3, s.prefix + one + (close.endsWith('\r') ? '\r' : ''))
  }
  return lines.join('\n')
}

/** 编辑器 Lute 里换掉的两个函数 */
export interface MathLute {
  SpinVditorIRDOM(html: string): string
  VditorIRDOM2Md(html: string): string
}

/**
 * 给编辑器换上（见文件开头）：编辑区 root 里原文 source 写成一行的公式块标上 ONE_LINE；Lute 的重画搬标记，转 Markdown 时去掉多出来的「>」行、新开的空行。
 * 在 keepHardBreaks 之后、keepSourceBlocks 之前调用；保存的内容再交给 oneLineMath
 */
export function keepMathLines(lute: MathLute, source: string, root: ParentNode | undefined): void {
  if (root) {
    const nodes = Array.from(root.querySelectorAll('.vditor-ir__node[data-type="math-block"]'))
    const lines = oneLineSources(source, nodes.map((n) => n.querySelector('code[data-type="math-block"]')?.textContent ?? ''))
    nodes.forEach((n, i) => {
      const line = lines[i]
      if (line !== null) n.setAttribute(ONE_LINE, line)
    })
  }
  const spin = lute.SpinVditorIRDOM.bind(lute)
  const toMd = lute.VditorIRDOM2Md.bind(lute)
  lute.SpinVditorIRDOM = (html) => carryOneLine(html, spin(html))
  lute.VditorIRDOM2Md = (html) => dropStrayQuoteLines(toMd(dropEmptyGaps(html)))
}
