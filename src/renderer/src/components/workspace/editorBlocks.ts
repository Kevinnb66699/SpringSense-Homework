/**
 * Markdown 编辑器（Vditor 即时渲染）里在块的开头按退格、回车（editorKeys.ts 的 handleEditorKey 在 Vditor 之前问这里）：
 * - 代码块（公式块、HTML 块也一样）原文的最开头按退格：Vditor 去掉 ``` 和语言，把代码变成一段普通的字（几行连成一行显示）。
 *   现在空的块照旧交给 Vditor（换成一个空行，就是把这个块删掉了）；有内容的什么都不做（keep），代码一个字都不动
 * - 标题最开头（「## 」的前后）按回车：浏览器把标题从光标处分成两半，留下一个空标题「## 」，标题的字成了正文。
 *   现在在标题前面加一个空行，标题不变、光标还在标题开头（above；和 Word、Google 文档、Typora 一样，标题往下挪一行）
 * - 子列表里空的一项按回车：Vditor 把它变成上一级那一项里的一段（「- a\n\n  - b\n\n  X」，整个列表变成松散的）。
 *   现在减少一级缩进（outdent，和 ⇧Tab 一样），成为上一级列表里的一项，列表还是紧凑的；最外层的空项照旧（退出列表）
 */

const ZWSP = '​'
const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)

/** el 开头到光标的字（零宽空格不算） */
function textBefore(el: Node, r: Range): string {
  const before = document.createRange()
  before.setStart(el, 0)
  before.setEnd(r.startContainer, r.startOffset)
  return before.toString().replaceAll(ZWSP, '')
}

/** 空的列表项：只有空白、零宽空格、任务的勾选框（和 Vditor 的 isEmptyListItem 一样） */
function emptyItem(li: Element): boolean {
  if ((li.textContent ?? '').replaceAll(ZWSP, '').trim()) return false
  return !li.querySelector('audio, canvas, embed, hr, iframe, img, object, ol, pre, svg, table, ul, video, input:not([type="checkbox"])')
}

/** 光标在标题最开头（「## 」前后）、标题里有字：返回这个标题。只管最外层、引用里的标题（列表项里的照旧） */
function headingStart(r: Range): Element | null {
  const h = elementOf(r.startContainer)?.closest('h1, h2, h3, h4, h5, h6')
  if (!h || !h.parentElement?.matches('.vditor-reset, blockquote')) return null
  const marker = h.firstElementChild?.matches('.vditor-ir__marker--heading') ? h.firstElementChild : null
  const lead = (marker?.textContent ?? '').replaceAll(ZWSP, '').length
  if (!(h.textContent ?? '').replaceAll(ZWSP, '').slice(lead).trim()) return null
  return textBefore(h, r).length <= lead ? h : null
}

/** 代码块、公式块、HTML 块的原文里光标在最开头时：块里有没有内容（empty / filled）；光标不在开头是 null */
function codeStart(r: Range): 'empty' | 'filled' | null {
  const pre = elementOf(r.startContainer)?.closest('pre.vditor-ir__marker--pre')
  if (!pre?.parentElement?.matches('[data-type="code-block"], [data-type="math-block"], [data-type="html-block"]')) return null
  if (textBefore(pre, r)) return null
  return (pre.textContent ?? '').replaceAll(ZWSP, '').trim() ? 'filled' : 'empty'
}

/** 这个键要怎么处理：keep 什么都不做（不交给 Vditor）；above 在 heading 前面加一个空行；outdent 减少一级缩进；null 照旧 */
export type BlockKey = { kind: 'keep' } | { kind: 'above'; heading: Element } | { kind: 'outdent' } | null

/** 退格、回车（没选中文字时）在块的开头要不要换个做法（见上面） */
export function blockKey(e: KeyboardEvent, r: Range): BlockKey {
  if (!r.collapsed || e.ctrlKey) return null
  // ⌥⌫、⌘⌫ 在开头也会删到 ``` 和语言里
  if (e.key === 'Backspace') return codeStart(r) === 'filled' ? { kind: 'keep' } : null
  // 输入法正在输入时（keyCode 229）的回车不管
  if (e.key !== 'Enter' || e.keyCode === 229 || e.shiftKey || e.altKey || e.metaKey) return null
  const heading = headingStart(r)
  if (heading) return { kind: 'above', heading }
  const li = elementOf(r.startContainer)?.closest('li')
  return li && li.parentElement?.parentElement?.tagName === 'LI' && emptyItem(li) ? { kind: 'outdent' } : null
}

/**
 * 标题前面加一个空行（空段落，和 Vditor 自己新开的空行一样放一个零宽空格），光标放在标题的字前面（原来在「## 」前面时接着打的字会跑到 # 前面，标题就没了）。
 * 空行没打字时不存（Lute 不写空段落）。是一下子加上的，和 Vditor 自己新开的空行一样，没有过渡
 */
export function lineAbove(heading: Element): void {
  const p = document.createElement('p')
  p.setAttribute('data-block', '0')
  p.textContent = ZWSP
  heading.before(p)
  const marker = heading.firstElementChild?.matches('.vditor-ir__marker--heading') ? heading.firstElementChild : null
  const sel = getSelection()
  if (!marker || !sel) return
  const r = document.createRange()
  const next = marker.nextSibling
  if (next instanceof Text) r.setStart(next, 0)
  else r.setStartAfter(marker)
  sel.removeAllRanges()
  sel.addRange(r)
}
