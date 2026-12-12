/**
 * 粘贴 ChatGPT 等 AI 的回答：公式用 \( … \)、\[ … \] 包着，Lute 不认（Markdown 里 \( 是转义的括号），HTML 转 Markdown 时公式里的 _ * \ $ 还被当成普通的字转义，
 * 粘贴进来成了乱码。粘贴时换成 $ … $、$$ … $$（Vditor、GitHub 认的写法）：
 * - 剪贴板里的 HTML（即时渲染粘贴的是它，mathElements）：ChatGPT 网页上复制的公式是
 *   <span data-math-source="公式原文" data-math-display="true|false">\[…\]</span>，换成 Lute 认的公式元素：<span class="language-math">（转成 $…$）、
 *   <div class="language-math">（转成 $$ / 公式 / $$）。没有这个标记的，一段字里成对的 \(…\)、\[…\] 也一样换。
 * - 纯文字（源码模式；即时渲染里剪贴板只有纯文字时、几行字粘贴到表格格子里时，mathText）：成对的 \(…\) 换成 $…$，\[…\] 换成单独几行的 $$ / 公式 / $$
 *   （列表、引用里的照这一行的缩进、「>」）。ChatGPT 网页放的纯文字又按 Markdown 转义了一遍（\\( F\_{x} \\)，公式里的 \, 成了 \\,）：
 *   同一次复制的 HTML 里有公式原文（htmlMathSources），纯文字里 \\( \\[ 包着的公式和它们一个个对得上时，换成原文。
 *   原样的 \( \)（没有对上 HTML 里的原文）：这段字的作者用 \( \) 写公式，别处的 $ 就是普通的字（$5），转义成 \$，不然和换进来的 $ 配成一对。
 * 代码块、行内代码里的不动；\\[ 这种（\ 是双数个：\\ 是换行或转义的 \）不算。表格格子里的公式都写成行内的 $…$，
 * 里面的 | 写成 \vert（不然这一格从那里断开），公式原文里的 \|（‖）写成 \Vert；Markdown 表格的一行里写的 \|（转义的 |）是 |，也写成 \vert。
 * 粘贴到公式里（公式块、行内公式的原文里）只放公式原文，不加 $。
 * 应用里自己的编辑器复制的（OWN_COPY）不换：那是文件里的 Markdown，里面的 \( \) 是转义的括号（老师的题目里有 x\(0\) 这样写的）
 */

import { tableRow } from './markdownSource'

/**
 * 应用里的 Markdown 编辑器（即时渲染、源码模式）复制、剪切时在剪贴板里加上的标记：粘贴时看到它就照原样粘贴，不换公式（见文件开头）。
 * Chromium 把自定义类型的数据放进系统剪贴板，同一个应用里粘贴时读得出来
 */
export const OWN_COPY = 'application/x-springsense-markdown'
export const ownCopy = (data: DataTransfer): boolean => data.types.includes(OWN_COPY)

/** 公式原文和是不是公式块（ChatGPT 复制的 HTML 里标着的） */
export interface MathSource {
  tex: string
  display: boolean
}

/** 原文里的一个公式：start、end 是连着分隔符的范围，body 是分隔符中间的字 */
interface Found {
  start: number
  end: number
  display: boolean
  body: string
}

/** 一行开头的容器标记：引用的 >，列表项的 -、*、+、1.、1)（后面要有空格），和它们前后的空格（同 markdownMathLines.ts） */
const PREFIX = /^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)[ \t]*))*[ \t]*/
/** 代码块的开头、结尾（``` 或 ~~~） */
const FENCE = /^(`{3,}|~{3,})/
/** 一段的结尾（空行，引用里只有「>」的行也算）：行内公式、公式块都不跨过它 */
const PARAGRAPH_END = /\n[ \t>]*\n/g

/** text 里第 i 个字起连着几个 \ */
function slashes(text: string, i: number): number {
  let n = 0
  while (text[i + n] === '\\') n++
  return n
}

/** 代码（代码块、行内代码）的范围，按先后排，不重叠 */
function codeRanges(text: string): [number, number][] {
  const fenced: [number, number][] = []
  let fence: { ch: string; len: number; from: number } | null = null
  let pos = 0
  for (const line of text.split('\n')) {
    const body = line.replace(PREFIX, '')
    const m = FENCE.exec(body)
    if (fence) {
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len && !body.slice(m[1].length).trim()) {
        fenced.push([fence.from, pos + line.length])
        fence = null
      }
    } else if (m && !(m[1][0] === '`' && body.slice(m[1].length).includes('`'))) fence = { ch: m[1][0], len: m[1].length, from: pos }
    pos += line.length + 1
  }
  if (fence) fenced.push([fence.from, text.length])
  // 代码块外面的行内代码：一串 ` 到下一串一样长的 `（不跨过空行）
  const ranges: [number, number][] = []
  let from = 0
  for (const block of [...fenced, [text.length, text.length] as [number, number]]) {
    const part = text.slice(from, block[0])
    for (let i = 0; i < part.length; ) {
      if (part[i] !== '`') {
        i++
        continue
      }
      let n = 0
      while (part[i + n] === '`') n++
      const close = new RegExp(`(?<!\`)\`{${n}}(?!\`)`, 'g')
      close.lastIndex = i + n
      const m = close.exec(part)
      const blank = part.slice(i + n, m ? m.index : part.length).search(/\n[ \t>]*\n/)
      if (m && blank < 0) {
        ranges.push([from + i, from + m.index + n])
        i = m.index + n
      } else i += n
    }
    if (block[0] < text.length) ranges.push(block)
    from = block[1]
  }
  return ranges
}

/**
 * text 里成对的公式分隔符（跳过 code 里的范围）。escaped：ChatGPT 纯文字里转义过的 \\( \\)、\\[ \\]（正好两个 \）；
 * 不然是 \( \)、\[ \]（单数个 \，前面的 \\ 是换行、转义的 \，留在外面）。行内公式、公式块都不跨过空行；只有开头没有结尾的不算
 */
function scan(text: string, code: [number, number][], escaped: boolean): Found[] {
  const width = escaped ? 2 : 1
  const ok = (n: number): boolean => (escaped ? n === 2 : n % 2 === 1)
  const found: Found[] = []
  let c = 0
  for (let i = 0; i < text.length; ) {
    while (c < code.length && code[c][1] <= i) c++
    if (c < code.length && code[c][0] <= i) {
      i = code[c][1]
      continue
    }
    if (text[i] !== '\\') {
      i++
      continue
    }
    const n = slashes(text, i)
    const open = text[i + n]
    if (!ok(n) || (open !== '(' && open !== '[')) {
      i += n
      continue
    }
    const close = open === '(' ? ')' : ']'
    // 结尾：在下一段代码、下一个空行之前
    PARAGRAPH_END.lastIndex = i
    const limit = Math.min(c < code.length ? code[c][0] : text.length, PARAGRAPH_END.exec(text)?.index ?? text.length)
    let end = -1
    for (let j = i + n + 1; j < limit; ) {
      if (text[j] !== '\\') {
        j++
        continue
      }
      const k = slashes(text, j)
      if (ok(k) && text[j + k] === close && j + k < limit) {
        end = j + k
        break
      }
      j += k
    }
    if (end < 0) {
      i += n + 1
      continue
    }
    const start = i + n - width
    found.push({ start, end: end + 1, display: open === '[', body: text.slice(i + n + 1, end + 1 - width - 1) })
    i = end + 1
  }
  return found
}

/** 行内公式：去掉两头的空白，换行写成空格（$ 后面紧跟空格、几行的行内公式有的地方不认） */
const inlineTex = (tex: string): string => tex.trim().replace(/\s*\n\s*/g, ' ')

/** \vert 后面紧跟字母时隔一个空格（不然成了 \vertx） */
const command = (name: string) => (_m: string, letter?: string) => (letter ? `\\${name} ${letter}` : `\\${name}`)

/** 表格格子里的公式：行内，| 写成 \vert。exact：公式原文（\| 是 ‖，写成 \Vert）；不然是 Markdown 表格里写的（\| 是转义的 |） */
export function cellTex(tex: string, exact: boolean): string {
  return inlineTex(tex)
    .replace(/\\\|([A-Za-z])?/g, command(exact ? 'Vert' : 'vert'))
    .replace(/\|([A-Za-z])?/g, command('vert'))
}

/** 这一行开头的容器标记在接着的行里写成什么：列表标记换成一样宽的空格，「>」照留 */
const continuation = (prefix: string): string => prefix.replace(/(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/g, (m) => ' '.repeat(m.length))

/** 公式块的几行，每行前面加上 cont。原文里（不是 exact）接着的行带着列表的缩进、引用的「>」：先去掉（最多 cont 那么长），公式自己的缩进留着 */
function blockLines(tex: string, cont: string, exact: boolean): string {
  const quote = cont.includes('>')
  const own = tex.split('\n').map((line, i) => {
    if (exact || i === 0) return line
    let k = 0
    while (k < cont.length && (line[k] === ' ' || line[k] === '\t' || (quote && line[k] === '>'))) k++
    return line.slice(k)
  })
  return own
    .join('\n')
    .trim()
    .split('\n')
    .map((line) => cont + line)
    .join('\n')
}

/** 粘贴的纯文字怎么换 */
export interface MathTextOptions {
  /** 同一次复制的 HTML 里按先后排的公式原文（htmlMathSources）：和纯文字里找到的一个个对得上（个数、是不是公式块都一样）时用原文 */
  sources?: MathSource[]
  /** 粘贴到表格格子里：公式都写成行内的 */
  cell?: boolean
  /** 粘贴到公式里（block：$$ 公式块，inline：$…$）：只放公式原文，不加 $ */
  math?: 'block' | 'inline'
  /** 源码模式里光标这一行在光标前面、后面的字：公式块要从新的一行开始，后面还有字时挪到下一行 */
  before?: string
  after?: string
}

/**
 * 原文里落单的 $（钱数 $5）的位置：skip（代码、要换的公式）以外、没有转义的 $，一段里（不跨空行）配不上对的。
 * $$ 照留（公式块的记号）；配对照 Lute：开头的 $ 后面不是空白，结尾的 $ 前面不是空白。原文里本来就有的 $x$ 配得上，不动
 */
function loneDollars(text: string, skip: [number, number][]): Set<number> {
  const lone = new Set<number>()
  const ranges = [...skip].sort((a, b) => a[0] - b[0])
  let r = 0
  let pending: number[] = []
  const end = (): void => {
    for (const i of pending) lone.add(i)
    pending = []
  }
  for (let i = 0; i < text.length; i++) {
    while (r < ranges.length && ranges[r][1] <= i) r++
    if (r < ranges.length && ranges[r][0] <= i) {
      i = ranges[r][1] - 1
      continue
    }
    if (text[i] === '\n' && /^\n[ \t>]*\n/.test(text.slice(i, i + 80))) end()
    if (text[i] !== '$') continue
    let n = 0
    while (text[i - 1 - n] === '\\') n++
    if (n % 2) continue
    if (text[i + 1] === '$') {
      while (text[i + 1] === '$') i++
      continue
    }
    if (!pending.length) {
      if (/\S/.test(text[i + 1] ?? '')) pending.push(i)
      else lone.add(i)
    } else if (/\S/.test(text[i - 1] ?? '')) pending = []
    else pending.push(i)
  }
  end()
  return lone
}

/** 纯文字（Markdown）里的公式换成 $…$、$$…$$（见文件开头和 MathTextOptions）。换行换成 \n。没有要换的返回 null */
export const mathText = (text: string, opts: MathTextOptions = {}): string | null => mathConvert(text, opts)?.text ?? null

/** 同 mathText，还给出换了几个公式（粘贴前弹窗问的时候说） */
export function mathConvert(text: string, opts: MathTextOptions = {}): { text: string; count: number } | null {
  if (!/\\[([]/.test(text)) return null
  const src = text.replace(/\r\n?/g, '\n')
  const code = codeRanges(src)
  const sources = opts.sources ?? []
  let found: Found[] = []
  let exact = false
  for (const escaped of sources.length ? [true, false] : []) {
    const f = scan(src, code, escaped)
    if (f.length === sources.length && f.every((x, i) => x.display === sources[i].display)) {
      found = f
      exact = true
      break
    }
  }
  if (!exact) found = scan(src, code, false)
  const lines = src.split('\n')
  // 公式中间的原文照抄；原样的 \( \) 时别处落单的 $ 转义（见文件开头），粘贴到公式里时不用
  const lone = !exact && !opts.math ? loneDollars(src, [...code, ...found.map((f): [number, number] => [f.start, f.end])]) : new Set<number>()
  let out = ''
  let last = 0
  let count = 0
  const copy = (to: number): string => {
    let s = ''
    for (let i = last; i < to; i++) s += lone.has(i) ? `\\${src[i]}` : src[i]
    return s
  }
  found.forEach((f, k) => {
    const tex = exact ? sources[k].tex : f.body
    if (!tex.trim()) return
    count++
    const head = copy(f.start)
    const row = tableRow(lines, src.slice(0, f.start).split('\n').length - 1) !== null
    // 表格里的：Markdown 表格这一行里写的 \| 是转义的 |；粘贴到格子里的公式里的 \| 是 ‖
    const cell = (): string => cellTex(tex, exact || !row)
    if (opts.math) {
      // 公式块里接着的几行照光标这一行的缩进、「>」（列表项、引用里的公式块）
      const cont = continuation(PREFIX.exec(opts.before ?? '')?.[0] ?? '')
      out += head + (opts.cell || row ? cell() : opts.math === 'block' ? blockLines(tex, cont, exact).slice(cont.length) : inlineTex(tex))
      last = f.end
    } else if (opts.cell || row) {
      out += `${head}$${cell()}$`
      last = f.end
    } else if (!f.display) {
      out += `${head}$${inlineTex(tex)}$`
      last = f.end
    } else {
      // 公式块：单独几行。前面、后面这一行还有字时断开，接着的行照这一行的缩进（粘贴的第一行接在光标前面的字后面，最后一行后面是光标后面的字）
      const lineStart = src.lastIndexOf('\n', f.start - 1) + 1
      const lineHead = (lineStart ? '' : (opts.before ?? '')) + src.slice(lineStart, f.start)
      const cont = continuation(PREFIX.exec(lineHead)?.[0] ?? '')
      const before = (opts.before ?? '') + out + head
      const line = before.slice(before.lastIndexOf('\n') + 1)
      const alone = (PREFIX.exec(line)?.[0] ?? '') === line
      let rest = f.end
      while (src[rest] === ' ' || src[rest] === '\t') rest++
      const after = rest < src.length ? src[rest] !== '\n' : /\S/.test(opts.after ?? '')
      out += (alone ? head : `${head.replace(/[ \t]+$/, '')}\n${cont}`) + `$$\n${blockLines(tex, cont, exact)}\n${cont}$$` + (after ? `\n${cont}` : '')
      last = after ? rest : f.end
    }
  })
  if (!count) return null
  return { text: out + copy(src.length), count }
}

/**
 * 光标在 $…$ 行内公式里：这一行光标前面（before）有单数个没转义的 $，后面（after）还有一个（结尾）。
 * 行内代码里的、$$ 不算；前面只有一个钱数 $5、后面没有 $ 时不算
 */
export function inInlineMath(before: string, after: string): boolean {
  const singles = (s: string): number => s.replace(/\\[\\$]/g, '').replace(/(`+)[\s\S]*?\1/g, '').replace(/\${2,}/g, '').match(/\$/g)?.length ?? 0
  return singles(before) % 2 === 1 && singles(after) > 0
}

/** 不在代码里、不在已经渲染好的公式（KaTeX、MathML）里 */
const plain = (n: Node): boolean => !(n instanceof Element ? n : n.parentElement)?.closest('pre, code, math, .katex, .language-math, script, style, textarea')

/** 剪贴板 HTML 里 ChatGPT 标着的公式原文，按先后排（代码里的不算） */
export function htmlMathSources(html: string): MathSource[] {
  if (!html.includes('data-math-source')) return []
  const body = new DOMParser().parseFromString(html, 'text/html').body
  if (!body) return []
  return Array.from(body.querySelectorAll('[data-math-source]'))
    .filter(plain)
    .map((el) => ({ tex: el.getAttribute('data-math-source') ?? '', display: el.getAttribute('data-math-display') === 'true' }))
}

/** 换成 Lute 认的公式元素：公式块是 <div>，行内的、表格格子里的是 <span>（格子里的写法见 cellTex） */
function mathElement(doc: Document, tex: string, display: boolean, at: Element | null, cell: boolean): HTMLElement {
  const inCell = cell || Boolean(at?.closest('td, th'))
  const el = doc.createElement(display && !inCell ? 'div' : 'span')
  el.className = 'language-math'
  el.textContent = inCell ? cellTex(tex, true) : display ? tex.trim() : inlineTex(tex)
  return el
}

/**
 * 剪贴板 HTML（body）里的公式换成 Lute 认的公式元素（见文件开头），直接改 body。cell：粘贴到表格格子里（公式都写成行内的）。返回换了几个公式
 */
export function mathElements(body: HTMLElement, cell = false): number {
  const doc = body.ownerDocument
  let count = 0
  for (const el of Array.from(body.querySelectorAll('[data-math-source]'))) {
    const tex = el.getAttribute('data-math-source') ?? ''
    if (!el.isConnected || !plain(el) || !tex.trim()) continue
    el.replaceWith(mathElement(doc, tex, el.getAttribute('data-math-display') === 'true', el.parentElement, cell))
    count++
  }
  // 没有标记的：一段里成对的 \(…\)、\[…\]（HTML 里的字就是原文，没有再转义）。一个公式可以跨好几个文字节点（飞书复制的每一行是一个 <span>，
  // \[、公式、\] 各在一行里），所以把同一块里连着的字（<br> 算换行）接起来找，再用 Range 把开头到结尾整个换掉。从后往前换，前面的位置不变
  for (const run of textRuns(body)) {
    const full = run.map((p) => p.text).join('')
    if (!/\\[([]/.test(full)) continue
    const found = scan(full, [], false).filter((f) => f.body.trim())
    const starts: number[] = []
    let at = 0
    for (const p of run) {
      starts.push(at)
      at += p.text.length
    }
    // 第 i 个字在哪个文字节点的第几个（end：算结尾，落在一段字的最后时取这一段，不取下一段的开头）
    const point = (i: number, end: boolean): { node: Text; offset: number } => {
      let k = run.length - 1
      while (k > 0 && (end ? starts[k] >= i : starts[k] > i)) k--
      const node = run[k].node as Text
      return { node, offset: i - starts[k] }
    }
    for (const f of [...found].reverse()) {
      const a = point(f.start, false)
      const b = point(f.end, true)
      const range = doc.createRange()
      range.setStart(a.node, a.offset)
      range.setEnd(b.node, b.offset)
      const el = mathElement(doc, f.body, f.display, a.node.parentElement, cell)
      range.deleteContents()
      range.insertNode(el)
      count++
    }
  }
  return count
}

/** 块（段落、列表项、表格的格子…）：公式不跨过它们的边界 */
const BLOCK =
  'address, article, aside, blockquote, dd, details, div, dl, dt, fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, section, summary, table, tbody, td, tfoot, th, thead, tr, ul'

/**
 * body 里按先后连着的几段字：同一块里、中间没有隔着别的块、代码、已经是公式的（plain），就算连着。node 是 null 的是 <br>（算一个换行），
 * 公式的开头 \、结尾的 ) ] 都是字，不会落在 <br> 上
 */
function textRuns(body: HTMLElement): { node: Text | null; text: string }[][] {
  const runs: { node: Text | null; text: string }[][] = []
  let run: { node: Text | null; text: string }[] = []
  let block: Element | null = null
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const isText = n instanceof Text
    if (!isText && !(n instanceof HTMLBRElement)) continue
    const here = (isText ? n.parentElement : (n as Element))?.closest(BLOCK) ?? null
    if (here !== block || (isText && !plain(n))) {
      if (run.length) runs.push(run)
      run = []
      block = here
    }
    if (isText && !plain(n)) continue
    run.push(isText ? { node: n as Text, text: (n as Text).data } : { node: null, text: '\n' })
  }
  if (run.length) runs.push(run)
  return runs
}
