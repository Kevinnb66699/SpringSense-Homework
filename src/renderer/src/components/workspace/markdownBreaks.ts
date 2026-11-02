/**
 * 段落里的硬换行（换行但不分段，⇧↵ 插入的就是它，见 editorKeys.ts 的 insertLineBreak）：存成行尾两个空格（CommonMark 的硬换行，GitHub 上也显示成换行）。
 * Vditor 即时渲染里的 Lute 把硬换行画成 <br>，转回 Markdown 时却把 <br> 写成普通的换行（软换行）：
 * 行尾的两个空格 / 反斜杠没了，GitHub 上两行连成一行。改一个字也一样：Vditor 每次输入都把这一段转成 Markdown 再画一遍，这一段的硬换行全变成软换行；
 * 改了别的段落时整个文件转回 Markdown，所有段落的硬换行都没了。
 * keepHardBreaks 给编辑器的 Lute 换上两个函数：
 * - 重画（SpinVditorIRDOM）前把 <br> 写成「两个空格 + 换行」，Lute 认出是硬换行，画回 <br>；
 * - 转回 Markdown（VditorIRDOM2Md，取内容、保存都用它）时 <br> 写成行尾两个空格。打开时就有的硬换行（这一行的字没变）照原样写回：
 *   三个空格、反斜杠的也不变，只改了别的段落时这些行一个字节都不变。
 * 表格格子里的 <br>（Vditor 在格子里按回车插入的，存成 <br />）、代码里的不动。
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

/** <br> 后面（到这一行结束）还有没有字：只有换行、零宽空格、<wbr>、别的 <br> 的不算 */
function trailing(html: string, from: number): boolean {
  const re = new RegExp(TOKEN.source, 'g')
  re.lastIndex = from
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (!m[2]) {
      if (m[0].replace(/[\s​]/g, '')) return false
      continue
    }
    const name = m[2].toLowerCase()
    if (name === 'br' || name === 'wbr') continue
    if (BLOCK.has(name)) return true
    // 加粗等的结束标签后面可能还有字；开始标签（行内元素、图片）就是字
    if (!m[1]) return false
  }
  return true
}

/** 把 Vditor 编辑区 HTML 里的每个 <br>（不在 KEEP 里的）换成 replace 的结果；trailing：它后面这一行没有字了 */
function eachBreak(html: string, replace: (trailing: boolean) => string): string {
  if (!/<br\b/i.test(html)) return html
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

/** 转 Markdown 前：<br> 换成「记号 + 换行」（restoreBreaks 再换成行尾两个空格）；后面没有字的 <br>（⇧↵ 后占位的、删光了字剩下的）去掉 */
export function markBreaks(html: string): string {
  return eachBreak(html, (end) => (end ? '' : `${MARK}\n`))
}

/** 原文里这一行行尾的硬换行：两个以上的空格，或一个反斜杠（行尾是偶数个反斜杠的是转义的「\」，不算）。text：前面的字（去掉行尾空白），marker：后面的原样 */
function hardBreak(line: string): { text: string; marker: string } | null {
  const slashes = /\\+$/.exec(line)?.[0].length ?? 0
  if (!/ {2}$/.test(line) && slashes % 2 === 0) return null
  const text = (slashes ? line.slice(0, -1) : line).trimEnd()
  return { text, marker: line.slice(text.length) }
}

/** 空行（引用里只有 > 的也算） */
const blank = (line: string | undefined): boolean => line === undefined || /^[\s>]*$/.test(line.split(MARK).join(''))

/** 打开时原文里的硬换行：这一行的字 → 行尾的记号（同样的字有几行时按先后）。代码块里的不算 */
function sourceBreaks(source: string): Map<string, string[]> {
  const breaks = new Map<string, string[]>()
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
    if (hb) breaks.set(hb.text, [...(breaks.get(hb.text) ?? []), hb.marker])
  })
  return breaks
}

/** markBreaks 后转出来的 Markdown：标记换成行尾的硬换行记号——原文里同样的字的那一行用的（没改过的照原样），新的写两个空格（前面多打的空格去掉） */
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
      const key = text.trimEnd()
      return key + (breaks.get(key)?.shift() ?? '  ')
    })
    .join('\n')
    .split(MARK)
    .join('')
}

/** 给编辑器的 Lute 换上保留硬换行的重画、转 Markdown（见文件开头）。source：打开时的原文 */
export function keepHardBreaks(lute: BreakLute, source: string): void {
  const spin = lute.SpinVditorIRDOM.bind(lute)
  const toMd = lute.VditorIRDOM2Md.bind(lute)
  lute.SpinVditorIRDOM = (html) => spin(spinBreaks(html))
  lute.VditorIRDOM2Md = (html) => (html.includes(MARK) ? toMd(html) : restoreBreaks(toMd(markBreaks(html)), source))
}
