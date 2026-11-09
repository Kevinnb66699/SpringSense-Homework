/**
 * 只重写改了的块（段落、标题、列表、表格、代码块、公式……），别的块一个字节都不变。
 * Vditor 取内容（getValue，保存用它）时让 Lute 把整个编辑区转回 Markdown，格式全按 Lute 的来：改了一个字再保存，
 * 整个文件的表格重新对齐、指向中文文件名的链接被百分号编码、嵌套列表和列表里的代码丢缩进（结构都变了）、`- [ ]` 后面多一个空格……
 * keepSourceBlocks 返回的函数代替它：
 * - 记下打开时每个顶层块是原文的哪几行（sourceChunks：把原文一段一段交给 Lute 画，画出来和整篇里的那一块一样就是它）；
 * - 取内容时把编辑区的顶层块和打开时的按转出的 Markdown 对齐（align），没变的写原文，变了的写 Lute 在整篇里转出的那一段（和以前一样），
 *   块和块之间的空行照原文；
 * - 拼好后让 Lute 再读一遍，读出来的块和编辑区里的不一样（原文放到新的上下文里意思变了，如前面改成了列表）时，改了的块前后的空行换成 Lute 的再试；
 *   还不一样就整篇用 Lute 的（以前的做法），内容不会丢。
 * 段落里的硬换行照旧由 markdownBreaks.ts 处理：这里用的 VditorIRDOM2Md 是 keepHardBreaks 换过的。
 */

/** 编辑器的 Lute（keepHardBreaks 换过的） */
export interface BlockLute {
  Md2VditorIRDOM(md: string): string
  VditorIRDOM2Md(html: string): string
}

/** 原文里的一块：第一行的开头到最后一行的行尾（不含换行） */
export interface Span {
  start: number
  end: number
}

// 开始 / 结束标签（属性值里可以有 >），注释，一段文字，或单独的 <
const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g
/** 没有结束标签的元素 */
const VOID = new Set(['br', 'wbr', 'img', 'input', 'hr', 'area', 'base', 'col', 'embed', 'link', 'meta', 'source', 'track'])

const unescape = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/** Lute 画预览前过滤 HTML 用的（去掉 onclick、<script>，open 写成 open=""）：Vditor 加载 lute.min.js 后挂在全局 */
const sanitize = (html: string): string | null => (globalThis as { Lute?: { Sanitize?(html: string): string } }).Lute?.Sanitize?.(html) ?? null

/**
 * 编辑区 HTML 的顶层块：每个顶层元素一块；元素之间不是空白的字也算一块。
 * Lute 画的 HTML 块的预览是过滤过的原样 HTML，标签不一定配对（几块拼起来的 <details>、<template>，多出来的 </div>）：
 * 预览正好是前面的代码（去掉转义，或再过滤一遍）时整个跳过；别的结束标签只结束同名的元素（浏览器里的编辑区本来就是配好对的）
 */
export function topBlocks(html: string): string[] {
  const blocks: string[] = []
  const re = new RegExp(TOKEN.source, 'g')
  const open: string[] = []
  let from = 0
  let code = -1 // HTML 块的代码从这里开始
  let raw: string | null = null // 刚结束的 HTML 块代码（去掉转义）
  const text = (to: number): void => {
    if (html.slice(from, to).trim()) blocks.push(html.slice(from, to))
    from = to
  }
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (!m[2]) continue
    const name = m[2].toLowerCase()
    const empty = VOID.has(name) || m[3].trimEnd().endsWith('/')
    if (name === 'code' && !m[1]) code = /\bdata-type="html-block"/.test(m[3]) ? re.lastIndex : -1
    else if (name === 'code' && code >= 0) {
      raw = unescape(html.slice(code, m.index))
      code = -1
    } else if (name === 'pre' && !m[1] && raw !== null && /\bvditor-ir__preview\b/.test(m[3])) {
      const code = raw
      const preview = [code, sanitize(code)].find((p) => p !== null && html.startsWith(p + '</pre>', re.lastIndex))
      if (preview) re.lastIndex += preview.length
      raw = null
    } else if (name !== 'pre') raw = null
    if (m[1]) {
      const i = open.lastIndexOf(name)
      if (i < 0) continue
      open.length = i
      if (!i) {
        blocks.push(html.slice(from, re.lastIndex))
        from = re.lastIndex
      }
    } else if (!open.length) {
      text(m.index)
      if (!empty) open.push(name)
      else {
        blocks.push(m[0])
        from = re.lastIndex
      }
    } else if (!empty) open.push(name)
  }
  text(html.length)
  return blocks
}

/** 空行（只有空格、Tab） */
const blankLine = (s: string): boolean => /^[ \t\r]*$/.test(s)
/** 两块之间的空白里有没有空行 */
const hasBlankLine = (s: string): boolean => /\n[ \t\r]*\n/.test(s)
/** 块和块之间只能是这些字 */
const gapOnly = (s: string): boolean => /^[ \t\r\n]*$/.test(s)

/**
 * 打开时的每个顶层块（Md2VditorIRDOM(source) 的 topBlocks）是原文的哪几行：从上一块后面第一个不是空行的行开始，
 * 往下取几行交给 Lute 画，画出来正好是这一块就是它。先试 Lute 转出来的这一块的行数（lines，大多一样）和附近的，再往下一行一行试。
 * 找不到（单独画出来总和整篇里的不一样）就停下：返回的比 blocks 少，后面的块保存时都按 Lute 的写
 */
export function sourceChunks(lute: BlockLute, source: string, blocks: string[], lines: number[]): Span[] {
  const starts = [0]
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
  const count = starts.length
  // 行尾（\r\n 的不含 \r）
  const lineEnd = (k: number): number => {
    const end = k + 1 < count ? starts[k + 1] - 1 : source.length
    return source[end - 1] === '\r' ? end - 1 : end
  }
  const line = (k: number): string => source.slice(starts[k], lineEnd(k))
  const spans: Span[] = []
  // 不在文件开头的块前面垫一段字再画：单独画时开头的 --- 会被当成 YAML 头
  const lead = 'a\n\n'
  const leadHtml = lute.Md2VditorIRDOM(lead)
  // 标题的 id 不比：整篇里同样的标题会编上号
  const noId = (html: string): string => html.replace(/ id="[^"]*"/g, '')
  const want = blocks.map(noId)
  // 引用式链接 [文字][标签] 的地址（[标签]: 地址）、脚注 [^1] 的内容（[^1]: 内容）写在别处：垫在后面一起画，
  // 不然单独画不出链接、脚注（脚注的编号、提示也跟着它们的先后、内容）
  const kind = (block: string): string => /^<div data-block="0" data-type="(link-ref-defs|footnotes)-block"/.exec(block)?.[1] ?? ''
  const defs = (type: string, sep: string): string =>
    blocks
      .filter((b) => kind(b) === type)
      .map((b) => lute.VditorIRDOM2Md(b).trim())
      .join(sep)
  const links = defs('link-ref-defs', '\n')
  const notes = defs('footnotes', '\n\n')
  const tails = new Map<string, { md: string; html: string }>()
  /** 这一块后面垫的（它自己是这种定义的不垫这种） */
  const tail = (block: string): { md: string; html: string } => {
    const k = kind(block)
    let t = tails.get(k)
    if (!t) {
      const md = [k === 'link-ref-defs' ? '' : links, k === 'footnotes' ? '' : notes].filter(Boolean).join('\n\n')
      t = { md: md && `\n\n${md}`, html: md && noId(lute.Md2VditorIRDOM(lead + md)).slice(leadHtml.length) }
      tails.set(k, t)
    }
    return t
  }
  // 最多画这么多次（一块一般一次），太乱的文件不再找下去
  let budget = blocks.length * 4 + 200
  let pos = 0
  for (let i = 0; i < blocks.length; i++) {
    while (pos < count && blankLine(line(pos))) pos++
    if (pos >= count) break
    const guess = pos + Math.max(1, lines[i])
    const tried = new Set<number>()
    const fits = (k: number): boolean => {
      if (k <= pos || k > count || tried.has(k) || blankLine(line(k - 1)) || budget <= 0) return false
      tried.add(k)
      budget--
      const chunk = source.slice(starts[pos], lineEnd(k - 1))
      const after = tail(blocks[i])
      return noId(lute.Md2VditorIRDOM((pos ? lead : '') + chunk + after.md)) === (pos ? leadHtml : '') + want[i] + after.html
    }
    let end = [0, -1, 1, -2, 2, -3, 3].map((d) => guess + d).find(fits)
    for (let k = pos + 1; end === undefined && k <= Math.min(count, guess * 2 - pos + 20) && budget > 0; k++) if (fits(k)) end = k
    if (end === undefined) break
    spans.push({ start: starts[pos], end: lineEnd(end - 1) })
    pos = end
  }
  return spans
}

/**
 * 每一块（单独转出的 Markdown）在整篇转出的 Markdown 里的位置：按先后找，块和块之间只能是空白。
 * 有的块在整篇里转得和单独转不一样（如列表里代码块后面的空行）：前后两块都找到了的话，中间去掉空行就是它；连着两块找不到返回 null
 */
function locate(mds: string[], md: string): Span[] | null {
  const spans: Span[] = []
  let at = 0
  let lost = -1 // 上一块没找到：它从这里开始
  for (const m of mds) {
    let i = md.indexOf(m, at)
    // 前面有没找到的块时，这一块要从一行的开头开始、前面空一行
    if (lost >= 0) while (i >= 0 && !/\n[ \t\r]*\n$/.test(md.slice(at, i))) i = md.indexOf(m, i + 1)
    if (i >= 0 && (lost >= 0 || gapOnly(md.slice(at, i)))) {
      if (lost >= 0) {
        const text = md.slice(at, i).replace(/(?:\n[ \t\r]*)+$/, '')
        const lead = /^(?:[ \t\r]*\n)*/.exec(text)?.[0].length ?? 0
        if (lead >= text.length) return null
        spans.push({ start: at + lead, end: at + text.length })
        lost = -1
      }
      spans.push({ start: i, end: i + m.length })
      at = i + m.length
    } else if (lost >= 0) return null
    else lost = at
  }
  if (lost < 0) return gapOnly(md.slice(at)) ? spans : null
  const text = md.slice(at).replace(/\s+$/, '')
  const lead = /^(?:[ \t\r]*\n)*/.exec(text)?.[0].length ?? 0
  if (lead >= text.length) return null
  spans.push({ start: at + lead, end: at + text.length })
  return spans
}

/**
 * 打开时的块（前 mapped 块记下了原文的位置，只有它们能保留原文）和现在的块按转出的 Markdown 对齐，
 * 返回没变的 [打开时的第几块, 现在的第几块]。先去掉前后一样的，中间的找最长公共子序列（太长就当成都改了）
 */
function align(base: string[], mapped: number, cur: string[]): [number, number][] {
  const n = base.length
  const m = cur.length
  const same = (i: number, j: number): boolean => i < mapped && base[i] === cur[j]
  let p = 0
  while (p < n && p < m && same(p, p)) p++
  let s = 0
  while (s < n - p && s < m - p && same(n - 1 - s, m - 1 - s)) s++
  const pairs: [number, number][] = []
  for (let k = 0; k < p; k++) pairs.push([k, k])
  const a = n - p - s
  const b = m - p - s
  if (a && b && a * b <= 250_000) {
    // lcs[x * w + y]：base[p + x..] 和 cur[p + y..] 的最长公共子序列有多长
    const w = b + 1
    const lcs = new Uint32Array((a + 1) * w)
    for (let x = a - 1; x >= 0; x--)
      for (let y = b - 1; y >= 0; y--) lcs[x * w + y] = same(p + x, p + y) ? lcs[(x + 1) * w + y + 1] + 1 : Math.max(lcs[(x + 1) * w + y], lcs[x * w + y + 1])
    for (let x = 0, y = 0; x < a && y < b; ) {
      if (same(p + x, p + y) && lcs[x * w + y] === lcs[(x + 1) * w + y + 1] + 1) pairs.push([p + x++, p + y++])
      else if (lcs[(x + 1) * w + y] >= lcs[x * w + y + 1]) x++
      else y++
    }
  }
  for (let k = s; k > 0; k--) pairs.push([n - k, m - k])
  return pairs
}

/** 之前的样子最多记这么多个（见 SourceBlocks 的 rebase） */
const KNOWN_MAX = 50

/** keepSourceBlocks 返回的取内容函数 */
export interface SourceBlocks {
  /** html 是编辑区现在的 HTML，md 是 Lute 转出的整篇（已经有了就传进来，省一次转换） */
  (html: string, md?: string): string
  /**
   * 编辑区整个换成了 text（AI 订正「应用」：在原文里换掉一处，整篇重画），html 是重画后的编辑区：之后按 text 只重写改了的块——
   * 没再改就是 text 本身，换上去的那一段也不按 Lute 重写（表格不重新对齐，后面几处订正的原文还找得到）。
   * 换之前的样子（打开时、上一次取到的）记着：撤销回到那时照那时的原文
   */
  rebase(text: string, html: string): void
}

/**
 * 给编辑器换上「只重写改了的块」的取内容（见文件开头）。source：打开时的原文；html：打开后编辑区的 HTML
 */
export function keepSourceBlocks(lute: BlockLute, source: string, html: string): SourceBlocks {
  const toMd = (h: string): string => lute.VditorIRDOM2Md(h)
  const cache = new Map<string, string>()
  /** 一块转出的 Markdown（去掉前后的换行）；转不出东西的（空段落、光标占位）是空字符串 */
  const blockMd = (block: string): string => {
    let md = cache.get(block)
    if (md === undefined) {
      if (cache.size > 5000) cache.clear()
      md = toMd(block).replace(/^\n+|\n+$/g, '')
      cache.set(block, md)
    }
    return md
  }
  /** Lute 读 Markdown，转出每一块（去掉空的） */
  const parse = (md: string): string[] => topBlocks(lute.Md2VditorIRDOM(md)).map(blockMd).filter(Boolean)
  let baseline = toMd(html)
  /** 换掉 source 之前的样子（见 rebase）：Lute 转出的整篇 → 那时的原文 */
  const known = new Map<string, string>()

  // 原文的块和它们在原文里的位置：第一次改了内容时再找（只打开看看的文件不用找）
  let base: string[] = []
  let spans: Span[] = []
  let mapped = -1
  const map = (): void => {
    const blocks = topBlocks(lute.Md2VditorIRDOM(source)).filter((b) => blockMd(b))
    base = blocks.map(blockMd)
    spans = sourceChunks(lute, source, blocks, base.map((md) => md.split('\n').length))
    mapped = spans.length
  }

  const splice = (html: string, md: string): string => {
    if (mapped < 0) map()
    const cur = topBlocks(html).map(blockMd).filter(Boolean)
    const segs = locate(cur, md)
    if (!segs || !base.length || !cur.length || !mapped) return md
    const n = base.length
    const m = cur.length
    const pairs = align(base, mapped, cur)
    // 记下了位置的块之后（没对上的）当成一整块
    const restFrom = mapped ? spans[mapped - 1].end : 0
    const restStart = restFrom + (/^(?:[ \t\r]*\n)*/.exec(source.slice(restFrom))?.[0].length ?? 0)
    const restEnd = mapped < n ? restStart + source.slice(restStart).replace(/(?:\r?\n[ \t\r]*)+$/, '').length : restFrom
    const start = (i: number): number => (i < mapped ? spans[i].start : restStart)
    const end = (i: number): number => (i < mapped ? spans[i].end : restEnd)
    /** 原文里第 i 块前面的空白（i = n：文件结尾的） */
    const oGap = (i: number): string => source.slice(i ? end(i - 1) : 0, i < n ? start(i) : source.length)
    // Lute 转出的换行是 \n：原文大多是 \r\n 的（Windows 上写的）放进去的也用 \r\n，不然一个文件里两种换行
    const crlf = (source.match(/\r\n/g)?.length ?? 0) * 2 > (source.match(/\n/g)?.length ?? 0)
    const eol = (s: string): string => (crlf ? s.replace(/\n/g, '\r\n') : s)
    /** Lute 转出的整篇里现在第 j 块前面的空白（j = m：结尾的） */
    const vGap = (j: number): string => eol(md.slice(j ? segs[j - 1].end : 0, j < m ? segs[j].start : md.length))

    /** safe：改了的块前后的空行用 Lute 的 */
    const build = (safe: boolean): string => {
      let out = ''
      let pi = -1
      let pj = -1
      for (const [i, j] of [...pairs, [n, m] as [number, number]]) {
        const bi = pi + 1
        const bj = pj + 1
        if (bi === i && bj === j) out += oGap(i)
        else if (bj === j) out += safe ? vGap(j) : oGap(i === n ? n : bi) // 删掉了 bi..i-1
        else {
          const text = eol(md.slice(segs[bj].start, segs[j - 1].end))
          let gaps: [string, string]
          if (safe) gaps = [vGap(bj), vGap(j)]
          else if (bi < i) gaps = [oGap(bi), oGap(i)] // 改了 bi..i-1
          else {
            // 在 pi 和 i 中间加了块：原文那里有空行就照它，没有（如标题紧接着段落）用 Lute 的
            const g = oGap(i)
            if (pi < 0) gaps = [g, vGap(j)]
            else if (i === n) gaps = [vGap(bj), g]
            else gaps = hasBlankLine(g) ? [g, g] : [vGap(bj), vGap(j)]
          }
          out += gaps[0] + text + gaps[1]
        }
        if (i < n) out += source.slice(start(i), end(i))
        pi = i
        pj = j
      }
      return out
    }
    // 拼好的再读一遍，每一块和编辑区里的一样，或者和以前保存的（整篇用 Lute 的，再读一遍）一样：
    // Lute 转出的有的块再读一遍又不一样（如列表里代码块前面多一个空行），改的是这种块时以前保存的也是这样
    let reopened: string[] | null = null
    const matches = (got: string[], ...refs: string[][]): boolean => refs.every((r) => r.length === got.length) && got.every((b, k) => refs.some((r) => r[k] === b))
    const same = (out: string): boolean => {
      const got = parse(out)
      if (matches(got, cur)) return true
      reopened ??= parse(md)
      // 都不一样时也可能和以前保存的整篇一样（如删掉了两个列表中间的段落，两个列表连成一个）
      return matches(got, reopened) || matches(got, cur, reopened)
    }
    for (const safe of [false, true]) {
      const out = build(safe)
      if (same(out)) return out
    }
    return md
  }

  let last: { html: string; md: string; out: string } | null = null
  const save = ((html: string, md?: string): string => {
    if (last?.html === html) return last.out
    md ??= toMd(html)
    const out = md === baseline ? source : (known.get(md) ?? splice(html, md))
    last = { html, md, out }
    return out
  }) as SourceBlocks
  save.rebase = (text, html) => {
    const remember = (md: string, out: string): void => {
      known.delete(md)
      known.set(md, out)
      if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!)
    }
    remember(baseline, source)
    if (last) remember(last.md, last.out)
    // 以后按 text 对齐（原文的块和位置重新找）
    source = text
    baseline = toMd(html)
    base = []
    spans = []
    mapped = -1
    last = null
  }
  return save
}
