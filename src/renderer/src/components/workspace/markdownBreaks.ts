/**
 * 段落里的硬换行（换行但不分段，⇧↵ 插入的就是它，见 editorKeys.ts 的 insertLineBreak）：存成行尾两个空格（CommonMark 的硬换行，GitHub 上也显示成换行）。
 * Vditor 即时渲染里的 Lute 把硬换行画成 <br>，转回 Markdown 时却把 <br> 写成普通的换行（软换行）：
 * 行尾的两个空格 / 反斜杠没了，GitHub 上两行连成一行。改一个字也一样：Vditor 每次输入都把这一段转成 Markdown 再画一遍，这一段的硬换行全变成软换行；
 * 改了别的段落时整个文件转回 Markdown，所有段落的硬换行都没了。
 * keepHardBreaks 给编辑器的 Lute 换上两个函数：
 * - 重画（SpinVditorIRDOM）前把 <br> 写成「两个空格 + 换行」，Lute 认出是硬换行，画回 <br>；光标在一行最后的空的新一行上时（⇧↵ 后删光了字）把占位的 <br> 放回去（keepEmptyLine）；
 * - 转回 Markdown（VditorIRDOM2Md，取内容、保存都用它）时 <br> 写成行尾两个空格。打开时就有的硬换行（这一行和下一行的字都没变）照原样写回：
 *   三个空格、反斜杠的也不变，只改了别的段落时这些行一个字节都不变。
 * 表格格子里的 <br>（Vditor 在格子里按回车插入的，存成 <br />）、代码里的不动。
 * 加粗、斜体、删除线、链接文字最前面 / 最后面的 <br>（⇧↵ 后删掉了一边的字剩下的）先挪到这个行内元素的前面 / 后面（hoistBreaks）。
 */

/** 转 Markdown 时临时标在 <br> 的位置（私用区的字，文档里本来就有这个字时不标，退回原来的做法） */
const MARK = ''

/** 编辑器 Lute 里换掉的两个函数 */
export interface BreakLute {
  SpinVditorIRDOM(html: string): string
  VditorIRDOM2Md(html: string): string
}

// 开始 / 结束标签（属性值里可以有 >），或一段文字
const TOKEN = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+/g
/** 没有结束标签的元素 */
const VOID = new Set(['br', 'wbr', 'img', 'input', 'hr', 'area', 'base', 'col', 'embed', 'link', 'meta', 'source', 'track'])
/** 块级元素：<br> 后面先遇到它们（开始或结束）说明这一行后面没有字了 */
const BLOCK = new Set(['p', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'div', 'pre', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'hr', 'details', 'summary'])
/** 这些元素里的 <br> 不动：表格的格子、代码、渲染出来的公式 / HTML 预览 */
const KEEP = new Set(['td', 'th', 'pre', 'code'])
/** Vditor 的加粗、斜体、删除线、链接（data-type、class 的先后不一定） */
const isInlineNode = (attrs: string): boolean => /\bclass="[^"]*\bvditor-ir__node\b/.test(attrs) && /\bdata-type="(?:strong|em|s|a)"/.test(attrs)
/** 这些元素里的字不是内容：** 等标记、公式 / HTML 的预览 */
const NOT_CONTENT = /\bclass="[^"]*\bvditor-ir__(?:marker|preview)\b/

/** <br> 后面（到这一行结束）还有没有字：只有换行、零宽空格、<wbr>、别的 <br> 的不算；brs：别的 <br> 也算（后面还有一行） */
function trailing(html: string, from: number, brs = false): boolean {
  const re = new RegExp(TOKEN.source, 'g')
  re.lastIndex = from
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (!m[2]) {
      if (m[0].replace(/[\s​]/g, '')) return false
      continue
    }
    const name = m[2].toLowerCase()
    if (name === 'wbr' || (name === 'br' && !brs)) continue
    if (BLOCK.has(name)) return true
    // 加粗等的结束标签后面可能还有字；开始标签（行内元素、图片）就是字
    if (!m[1]) return false
  }
  return true
}

/** hoistBreaks 走一遍：每个行内元素只往外挪一层 */
function hoistOnce(html: string): string {
  interface Open {
    name: string
    at: number
    node: boolean
    keep: boolean
    mute: boolean
    /** 里面第一个、最后一个内容（字、图片、<br>）的位置 */
    first?: number
    last?: number
    /** 结束标签后面的位置 */
    end?: number
  }
  const re = new RegExp(TOKEN.source, 'g')
  const open: Open[] = []
  const brs: { at: number; end: number; up: Open[] }[] = []
  const wbrs: { at: number; end: number }[] = []
  const content = (at: number): void =>
    open.forEach((o) => {
      o.first ??= at
      o.last = at
    })
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const top = open[open.length - 1]
    if (!m[2]) {
      if (!top?.mute && m[0].replace(/[\s​]/g, '')) content(m.index)
      continue
    }
    const name = m[2].toLowerCase()
    if (m[1]) {
      const i = open.map((o) => o.name).lastIndexOf(name)
      if (i >= 0) {
        open.slice(i).forEach((o) => (o.end = re.lastIndex))
        open.length = i
      }
    } else if (name === 'wbr') wbrs.push({ at: m.index, end: re.lastIndex })
    else if (VOID.has(name) || m[3].trimEnd().endsWith('/')) {
      if (top?.mute || (name !== 'br' && name !== 'img')) continue
      content(m.index)
      if (name === 'br' && !top?.keep) brs.push({ at: m.index, end: re.lastIndex, up: [...open] })
    } else
      open.push({
        name,
        at: m.index,
        node: isInlineNode(m[3]),
        keep: Boolean(top?.keep) || KEEP.has(name) || /\bvditor-ir__preview\b/.test(m[3]),
        mute: Boolean(top?.mute) || NOT_CONTENT.test(m[3])
      })
  }
  // 要删掉的（<br>、跟着挪的光标 <wbr>）和要插入的，按位置排好再拼
  const edits: { at: number; del: number; ins: string }[] = []
  const moved = new Set<number>()
  const take = (from: number, to: number): string => {
    const w = wbrs.filter((x) => x.at >= from && x.end <= to && !moved.has(x.at))
    w.forEach((x) => {
      moved.add(x.at)
      edits.push({ at: x.at, del: x.end - x.at, ins: '' })
    })
    return w.length ? '<wbr>' : ''
  }
  for (const b of brs) {
    const up = b.up.slice(b.up.findLastIndex((o) => BLOCK.has(o.name)) + 1)
    const node = up.findLast((o) => o.node)
    if (!node || node.end === undefined) continue
    if (node.last === b.at) {
      // 在最后面：挪到后面，光标（<br> 后面的 <wbr>）跟着；新的一行开头的空格去掉（和 ⇧↵ 时一样，见 editorKeys.ts 的 trimLineStart）
      edits.push({ at: b.at, del: b.end - b.at, ins: '' })
      edits.push({ at: node.end, del: 0, ins: '<br>' + take(b.end, node.end) })
      edits.push({ at: node.end, del: /^[ \t]*/.exec(html.slice(node.end))?.[0].length ?? 0, ins: '' })
    } else if (node.first === b.at) {
      // 在最前面：挪到前面；前面这一行没有字了（段落不能以换行开头）时去掉
      edits.push({ at: b.at, del: b.end - b.at, ins: '' })
      const block = b.up.findLast((o) => BLOCK.has(o.name))
      if (!block || block.first !== b.at) edits.push({ at: node.at, del: 0, ins: take(node.at, b.at) + '<br>' })
    }
  }
  if (!edits.length) return html
  // 同一个位置先插入再删
  edits.sort((x, y) => x.at - y.at || x.del - y.del)
  let out = ''
  let last = 0
  for (const e of edits) {
    out += html.slice(last, e.at) + e.ins
    last = e.at + e.del
  }
  return out + html.slice(last)
}

/** 加粗、斜体、删除线、链接文字最前面 / 最后面的 <br> 挪到这个行内元素的前面 / 后面（套着的一层一层往外挪）：不然转出来是「**字  \n**」，结尾的 ** 在行首不算，GitHub 上显示成星号 */
function hoistBreaks(html: string): string {
  if (!/<br\b/i.test(html)) return html
  for (let next = hoistOnce(html); next !== html; next = hoistOnce(html)) html = next
  return html
}

/** 把 Vditor 编辑区 HTML 里的每个 <br>（不在 KEEP 里的）换成 replace 的结果；trailing：它后面这一行没有字了 */
function eachBreak(html: string, replace: (trailing: boolean) => string): string {
  if (!/<br\b/i.test(html)) return html
  html = hoistBreaks(html)
  const re = new RegExp(TOKEN.source, 'g')
  const open: { name: string; keep: boolean }[] = []
  let out = ''
  let last = 0
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (!m[2]) continue
    const name = m[2].toLowerCase()
    if (name === 'br') {
      if (open.some((o) => o.keep)) continue
      out += html.slice(last, m.index) + replace(trailing(html, re.lastIndex))
      last = re.lastIndex
    } else if (m[1]) {
      const i = open.map((o) => o.name).lastIndexOf(name)
      if (i >= 0) open.length = i
    } else if (!VOID.has(name) && !m[3].trimEnd().endsWith('/')) {
      open.push({ name, keep: KEEP.has(name) || /\bvditor-ir__preview\b/.test(m[3]) })
    }
  }
  return out + html.slice(last)
}

/** 重画前：<br> 写成「两个空格 + 换行」，Lute 才认得出是硬换行（<br> 它当成软换行；列表项里有子列表时还会把两行的字连在一起） */
export function spinBreaks(html: string): string {
  return eachBreak(html, () => '  \n')
}

/**
 * 重画后（Lute 画出来的）：光标（<wbr>）紧跟在一行最后的 <br> 后面、这一行后面什么都没有时，再放一个占位的 <br>，光标在两个 <br> 中间。
 * ⇧↵ 换出来的新的一行删光了字（退格、⌦、⌥⌫、⌘⌫、选中了删掉、剪切）时浏览器放了占位的 <br>，重画时被 Lute 去掉了（spinBreaks 写成的行尾空格它不要）：
 * 只剩一个 <br> 浏览器不显示成新的一行，这一行就没了，光标回到上一行最后，接着打的字也跑到上一行。放回去以后和在一行最后按 ⇧↵ 时一样
 * （editorKeys.ts 的 insertLineBreak；Lute 在表格格子里自己也这样放）：空的新一行还在，光标在那一行上，离开、保存时照样不留（dropTrailingBreak、markBreaks）。
 * 在这一行上再按退格删的是换行（光标在占位的 <br> 前面，不是这种情况），照常连回上一行。表格格子、代码里的不动
 */
export function keepEmptyLine(html: string): string {
  if (!/<br\b[^>]*>[\s​]*<wbr>/i.test(html)) return html
  const re = new RegExp(TOKEN.source, 'g')
  const open: { name: string; keep: boolean }[] = []
  let afterBreak = false
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (!m[2]) {
      if (m[0].replace(/[\s​]/g, '')) afterBreak = false
      continue
    }
    const name = m[2].toLowerCase()
    if (name === 'wbr') {
      if (!afterBreak || open.some((o) => o.keep) || !trailing(html, re.lastIndex, true)) return html
      return `${html.slice(0, re.lastIndex)}<br>${html.slice(re.lastIndex)}`
    }
    afterBreak = name === 'br'
    if (m[1]) {
      const i = open.map((o) => o.name).lastIndexOf(name)
      if (i >= 0) open.length = i
    } else if (!VOID.has(name) && !m[3].trimEnd().endsWith('/')) {
      open.push({ name, keep: KEEP.has(name) || /\bvditor-ir__preview\b/.test(m[3]) })
    }
  }
  return html
}

/** 转 Markdown 前：<br> 换成「记号 + 换行」（restoreBreaks 再换成行尾两个空格）；后面没有字的 <br>（⇧↵ 后占位的、删光了字剩下的）去掉 */
export function markBreaks(html: string): string {
  return eachBreak(html, (end) => (end ? '' : `${MARK}\n`))
}

/** 行尾的空格、Tab（全角空格、不换行空格是字，不去掉） */
const trimEnd = (s: string): string => s.replace(/[ \t]+$/, '')

/** 原文里这一行行尾的硬换行：两个以上的空格，或一个反斜杠（行尾是偶数个反斜杠的是转义的「\」，不算）。text：前面的字（去掉行尾空格），marker：后面的原样 */
function hardBreak(line: string): { text: string; marker: string } | null {
  const slashes = /\\+$/.exec(line)?.[0].length ?? 0
  if (!/ {2}$/.test(line) && slashes % 2 === 0) return null
  const text = trimEnd(slashes ? line.slice(0, -1) : line)
  return { text, marker: line.slice(text.length) }
}

/** 硬换行的下一行，比较用：去掉标记和行尾的硬换行记号 */
function nextLine(line: string | undefined): string {
  const s = (line ?? '').split(MARK).join('')
  return trimEnd(hardBreak(s)?.text ?? s)
}

/** 空行（引用里只有 > 的也算） */
const blank = (line: string | undefined): boolean => line === undefined || /^[\s>]*$/.test(line.split(MARK).join(''))

/** 打开时原文里的硬换行：这一行的字 → 下一行、行尾的记号（同样的有几处时按先后）。代码块里的不算 */
function sourceBreaks(source: string): Map<string, { next: string; marker: string }[]> {
  const breaks = new Map<string, { next: string; marker: string }[]>()
  const lines = source.split('\n').map((l) => l.replace(/\r$/, ''))
  let fence = ''
  lines.forEach((line, i) => {
    const f = /^[\s>]*(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})/.exec(line)?.[1]
    if (f && (!fence || (f[0] === fence[0] && f.length >= fence.length))) {
      fence = fence ? '' : f
      return
    }
    // 后面是空行的不是硬换行（段落结尾多出来的空格、反斜杠）
    const hb = fence || blank(lines[i + 1]) ? null : hardBreak(line)
    if (hb) breaks.set(hb.text, [...(breaks.get(hb.text) ?? []), { next: nextLine(lines[i + 1]), marker: hb.marker }])
  })
  return breaks
}

/**
 * markBreaks 后转出来的 Markdown：标记换成行尾的硬换行记号——原文里这一行、下一行的字都一样的那一处用的（没改过的照原样），
 * 新的、改过的写两个空格（前面多打的空格去掉）。只看这一行的字的话，几段里都有「答：」时记号会跑到别的段落、新的换行上
 */
export function restoreBreaks(md: string, source: string): string {
  if (!md.includes(MARK)) return md
  const breaks = sourceBreaks(source)
  const lines = md.split('\n')
  return lines
    .map((line, i) => {
      if (!line.endsWith(MARK)) return line
      const text = line.slice(0, -MARK.length)
      // 只有换行的一行（连按了两次 ⇧↵）：Markdown 的段落里不能有空行，就是空行（分段）
      if (blank(text)) return text.trimEnd()
      // 后面是空行：段落结尾的换行不算
      if (blank(lines[i + 1])) return text
      const key = trimEnd(text)
      const list = breaks.get(key) ?? []
      const next = nextLine(lines[i + 1])
      const k = list.findIndex((b) => b.next === next)
      return key + (k < 0 ? '  ' : list.splice(k, 1)[0].marker)
    })
    .join('\n')
    .split(MARK)
    .join('')
}

/** 给编辑器的 Lute 换上保留硬换行的重画、转 Markdown（见文件开头）。source：打开时的原文 */
export function keepHardBreaks(lute: BreakLute, source: string): void {
  const spin = lute.SpinVditorIRDOM.bind(lute)
  const toMd = lute.VditorIRDOM2Md.bind(lute)
  lute.SpinVditorIRDOM = (html) => keepEmptyLine(spin(spinBreaks(html)))
  lute.VditorIRDOM2Md = (html) => (html.includes(MARK) ? toMd(html) : restoreBreaks(toMd(markBreaks(html)), source))
}
