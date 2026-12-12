/**
 * 从飞书、Google 文档等复制的内容粘贴（或者拖）进即时渲染的编辑器：Vditor 把剪贴板里的 HTML 交给 Lute 转成 Markdown 之前，先把所有 style 属性删掉，
 * 而这些地方的加粗、斜体是写在样式里的（`<span style="font-weight:700">`），外面还包着一层 `<b style="font-weight:normal">`（Google 文档），
 * 结果整段都成了加粗、斜体没了，包着几段的 ** 被拆开，结尾的 ** 单独成了一段、显示成星号。所以在 Vditor 之前先把 HTML 理一遍（normalizePasteHtml）：
 * - font-weight 是 normal / 400 的 <b>、<strong>（font-style 是 normal 的 <i>、<em>）不算加粗（斜体），去掉这一层
 * - 样式里写的加粗（600 以上、bold）、斜体（italic）、删除线（line-through）换成 <strong>、<em>、<s>；标题、表头里本来就是粗的，不再加粗
 * - 包着几段（列表、表格）的加粗等拆进每一段里，紧挨着的两个加粗并成一个（不然是 `**a****b**`）
 * - 两头的空白挪到外面；中文标点照 ⌘B 的规则挪到外面（markdownEmphasis.ts 的 emphasisSpan）：`<strong>重点：</strong>说明` 存成 `**重点**：说明`，GitHub 上也是加粗
 * 代码（<pre>、<code>，VS Code 复制的等宽字体的一整块）不动，交给 Vditor 照原来的路子粘贴。
 * Vditor 看到「只有一个元素、里面只有一个 <pre>」就当成从 IDE 复制的代码，用纯文字整个放进一个代码块：ChatGPT 网页复制的回答外面整个包着一层 <div>，
 * 回答里正好有一个代码块时整个回答成了一个代码块。代码块外面还有字时在最后加一个空段落（notWholeCode），Lute 转出来没有它。
 * ChatGPT 等 AI 的回答里 \( … \)、\[ … \] 包着的公式换成 Lute 认的公式（$…$、$$…$$），不然粘贴进来是乱码（markdownPasteMath.ts）；剪贴板里只有纯文字时也换；
 * 飞书消息里复制的（每一行一个写着 white-space: pre 的 <span>）：换行换成 <br>（preLines），不然几行连成一行；
 * 粘贴到公式的原文里时只放公式原文。编辑器自己复制的（复制时加上 OWN_COPY 标记）照原样粘贴。
 * 另外：光标在空的一段里（回车后）粘贴好几段时，Vditor 把它们插在这一段后面，留下一个空行，存出来多一个空行；粘贴完这一段还空着就去掉（watchPaste）
 */
import { emphasisSpan, type LineCell } from './markdownEmphasis'
import { askPasteMath, pasteMathPref } from '../../hooks/usePasteMathPrompt'
import { htmlMathSources, mathConvert, mathElements, mathText, OWN_COPY, ownCopy } from './markdownPasteMath'

type Kind = 'bold' | 'italic' | 'strike'

/** 加粗、斜体、删除线的标签（Lute 转成 **、*、~~） */
const EMPHASIS: Record<string, Kind> = { B: 'bold', STRONG: 'bold', I: 'italic', EM: 'italic', S: 'strike', DEL: 'strike', STRIKE: 'strike' }
const EMPHASIS_SELECTOR = 'b, strong, i, em, s, del, strike'
const KIND_SELECTOR: Record<Kind, string> = { bold: 'b, strong', italic: 'i, em', strike: 's, del, strike' }
const TAG: Record<Kind, string> = { bold: 'strong', italic: 'em', strike: 's' }
/** 块：段落、标题、列表、引用、表格…（飞书的每一段是 <div>） */
const BLOCK = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
  'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL'
])
/** 本来就是粗体显示的：里面不再加 ** */
const BOLD_ALREADY = 'h1, h2, h3, h4, h5, h6, th'
/** 样式里写的格式只在这些「没有意思」的元素上直接换成标签，别的（段落、链接…）把里面的内容包起来 */
const PLAIN_INLINE = new Set(['SPAN', 'FONT'])
const ZWSP = '​'

const isBlock = (n: Node): boolean => n instanceof Element && BLOCK.has(n.tagName)
const inCode = (n: Node): boolean => Boolean((n instanceof Element ? n : n.parentElement)?.closest('pre, code'))

function weight(v: string): boolean | null {
  if (!v) return null
  if (v === 'bold' || v === 'bolder') return true
  if (v === 'normal' || v === 'lighter') return false
  const n = Number(v)
  return Number.isFinite(n) ? n >= 600 : null
}
function slant(v: string): boolean | null {
  if (!v) return null
  if (/^(italic|oblique)/.test(v)) return true
  return v === 'normal' ? false : null
}
/** 元素自己的样式说它是不是加粗 / 斜体 / 删除线（没写是 null） */
function styled(el: HTMLElement, kind: Kind): boolean | null {
  if (kind === 'bold') return weight(el.style.fontWeight)
  if (kind === 'italic') return slant(el.style.fontStyle)
  const line = el.style.textDecorationLine || el.style.textDecoration
  return line ? /line-through/.test(line) : null
}

/** 去掉这一层，里面的东西留在原处 */
function unwrap(el: Element): void {
  el.replaceWith(...Array.from(el.childNodes))
}

/** 里面有块（<b> 包着几段时） */
const hasBlock = (el: Element): boolean => Array.from(el.querySelectorAll('*')).some((d) => BLOCK.has(d.tagName))
/** 有看得见的东西（字、图片） */
const visible = (nodes: readonly Node[]): boolean => nodes.some((n) => (n.textContent ?? '').replace(new RegExp(ZWSP, 'g'), '').trim() || (n instanceof Element && (n.tagName === 'IMG' || n.querySelector('img'))))

/** 包着块的加粗等（el）：拆进每一块里，每一块里连着的行内内容各包一层同样的标签，el 自己去掉 */
function distribute(el: Element): void {
  const doc = el.ownerDocument
  const kind = EMPHASIS[el.tagName]
  const wrapRuns = (parent: Element): void => {
    let run: ChildNode[] = []
    const flush = (): void => {
      if (visible(run)) {
        const w = doc.createElement(el.tagName)
        run[0].before(w)
        w.append(...run)
      }
      run = []
    }
    for (const c of Array.from(parent.childNodes)) {
      if (c instanceof Element && (isBlock(c) || hasBlock(c))) {
        flush()
        if (!(kind === 'bold' && c.matches(BOLD_ALREADY))) wrapRuns(c)
      } else run.push(c)
    }
    flush()
  }
  wrapRuns(el)
  unwrap(el)
}

/** 最近的块（算这个元素前后挨着什么字用） */
function blockOf(el: Element): Element {
  let b = el.parentElement
  while (b && !isBlock(b) && b.tagName !== 'BODY') b = b.parentElement
  return b ?? el.ownerDocument.body
}

/** 从 el 里开头（end 为 false）或结尾挪出 count 个字（码位）放到 el 外面；挪空了的行内元素一起去掉 */
function peel(el: Element, count: number, end: boolean): void {
  if (count <= 0) return
  const doc = el.ownerDocument
  const texts: Text[] = []
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text)
  if (end) texts.reverse()
  let moved = ''
  for (const t of texts) {
    if (count <= 0) break
    const chars = Array.from(t.data)
    const take = Math.min(count, chars.length)
    const part = end ? chars.slice(chars.length - take) : chars.slice(0, take)
    moved = end ? part.join('') + moved : moved + part.join('')
    t.data = (end ? chars.slice(0, chars.length - take) : chars.slice(take)).join('')
    count -= take
    // 挪空了：这个字和只包着它的行内元素（el 自己除外）去掉
    let gone: Node = t
    while (gone.parentNode && gone.parentNode !== el && !gone.parentNode.textContent && !(gone.parentNode as Element).querySelector?.('img, br')) gone = gone.parentNode
    if (!gone.textContent) gone.parentNode?.removeChild(gone)
  }
  if (moved) (end ? el.after.bind(el) : el.before.bind(el))(doc.createTextNode(moved))
}

/** 加粗等两头的空白挪到外面；里面挨着标点、外面挨着字（GitHub 上不算加粗）时把两头的标点也挪出去（emphasisSpan）；只剩标点、空白时整个去掉 */
function fitEdges(el: Element): void {
  if (!visible([el])) return unwrap(el)
  const doc = el.ownerDocument
  const inner: LineCell[] = []
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element) {
      if (n.tagName === 'BR') inner.push(null)
      else if (n.tagName === 'IMG') inner.push({ ch: '￼', fixed: true })
    } else if (n instanceof Text) {
      // 代码、公式里的字不挪
      const fixed = inCode(n) || Boolean(n.parentElement?.closest('.language-math'))
      for (const ch of n.data) inner.push({ ch, fixed })
    }
  }
  const block = blockOf(el)
  const range = doc.createRange()
  range.selectNodeContents(block)
  range.setEndBefore(el)
  const prev = Array.from(range.toString()).pop()
  range.selectNodeContents(block)
  range.setStartAfter(el)
  const next = Array.from(range.toString())[0]
  const cells: LineCell[] = [...(prev ? [{ ch: prev, fixed: false }] : []), ...inner, ...(next ? [{ ch: next, fixed: false }] : [])]
  const start = prev ? 1 : 0
  const span = emphasisSpan(cells, start, start + inner.length)
  if (!span) return unwrap(el)
  peel(el, start + inner.length - span.end, true)
  peel(el, span.start - start, false)
}

/** Vditor 认成代码粘贴的（它看 style，我们也别动）：VS Code 复制的是一整块等宽字体的 <div>，Xcode 的以 <p class="p1"> 开头 */
function looksLikeCode(body: HTMLElement, html: string): boolean {
  const only = body.childElementCount === 1 ? (body.firstElementChild as HTMLElement) : null
  return Boolean(only && (only.style.fontFamily.includes('monospace') || only.tagName === 'PRE')) || html.startsWith('\n<p class="p1">')
}

/**
 * body 下面只有一个元素、里面只有一个 <pre>，代码块外面还有字（不是只复制了一段代码）时：最后加一个空的 <p>，
 * Vditor 就不当成 IDE 复制的代码（它看 body 下面元素的个数、<pre> 的个数）。空的 <p> Lute 转出来什么都没有；外面那层（列表、表格）不动，编号还在
 */
function notWholeCode(body: HTMLElement): void {
  const pres = body.querySelectorAll('pre')
  if (body.childElementCount !== 1 || pres.length !== 1 || !(body.textContent ?? '').replace(pres[0].textContent ?? '', '').trim()) return
  body.append(body.ownerDocument.createElement('p'))
}

/**
 * 样式里写着保留换行（white-space: pre、pre-wrap、pre-line、break-spaces）的字里的换行换成 <br>：飞书消息复制出来的每一行是一个这样的 <span>，
 * 行和行之间是只有一个换行的 <span>。Vditor 先删掉 style，Lute 再把这些换行当成空格，整段话连成一行（「…总功：\[…\]证明：…」）。
 * 换成 <br> 后和原文一样：一个换行是同一段里换行，空一行是分段。代码、公式里的不动。
 * 一段字开头的 Tab 换成空格：Lute 把挨着前面元素的那段字开头的 Tab 去掉，「\(x\)	力	矢量」这样一行换完公式成了「$x$力	矢量」。
 * 只有 - 或 = 的一行紧接在有字的一行下面（通知里的分隔线「----------」、邮件签名「--」）：Lute 会把它当成上面那段的标题下划线，整段成了标题，
 * 前面多空一行（多一个 <br>）：分隔线还是分隔线，上面的字还是正文
 */
function preLines(body: HTMLElement): void {
  const doc = body.ownerDocument
  const texts: Text[] = []
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/\n|^\t/.test((n as Text).data)) texts.push(n as Text)
  const made: HTMLBRElement[] = []
  for (const t of texts) {
    const el = t.parentElement
    if (!el || el.closest('pre, code, textarea, script, style, math, .katex, .language-math')) continue
    // 最近一个写了 white-space 的（写着 normal 的就不算）
    let ws = ''
    for (let e: HTMLElement | null = el; e && e !== body && !ws; e = e.parentElement) ws = e.style.whiteSpace
    if (!/^(pre|pre-wrap|pre-line|break-spaces)$/.test(ws)) continue
    const nodes: Node[] = []
    t.data
      .replace(/^\t+/, ' ')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (i) {
          const br = doc.createElement('br')
          made.push(br)
          nodes.push(br)
        }
        if (line) nodes.push(doc.createTextNode(line))
      })
    t.replaceWith(...nodes)
  }
  // 分隔线紧接在字下面：前面多空一行（见上面）。一行可以跨好几个 <span>（飞书每一行一个），用 Range 取两个 <br> 之间的字
  const brs = Array.from(body.querySelectorAll('br'))
  const range = doc.createRange()
  const blockOf = (n: Node): Element => (n instanceof Element ? n : n.parentElement)?.closest(LINE_BLOCK) ?? body
  // 第 from 个、第 to 个 <br> 之间的字（不跨过 at 所在的块，块的开头、结尾也算边界）
  const line = (from: number, to: number, at: HTMLBRElement): string => {
    const a = brs[from]
    const b = brs[to]
    const block = blockOf(at)
    if (a && blockOf(a) === block) range.setStartAfter(a)
    else range.setStart(block, 0)
    if (b && blockOf(b) === block) range.setEndBefore(b)
    else range.setEnd(block, block.childNodes.length)
    return range.toString()
  }
  for (const br of made) {
    const i = brs.indexOf(br)
    if (!/^ {0,3}(?:-+|=+)[ \t]*$/.test(line(i, i + 1, br)) || !line(i - 1, i, br).trim()) continue
    // 只有换行的 <span>（飞书行和行之间的）里连着两个 <br>，Lute 只算一个换行：放到这个 <span> 外面
    const host = br.parentElement
    if (host && host !== blockOf(br) && !(host.textContent ?? '').trim()) host.after(doc.createElement('br'))
    else br.after(doc.createElement('br'))
  }
}

/** 算「一行」时的块：两个 <br> 之间的字不跨过它们 */
const LINE_BLOCK = 'address, article, aside, blockquote, dd, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, li, main, nav, p, section, td, th'

/** 剪贴板里的 HTML 理好给 Vditor（见文件开头）；cell：粘贴到表格格子里（公式都写成行内的）。不用改时返回 null */
export function normalizePasteHtml(html: string, cell = false, math = true): string | null {
  if (!html.trim()) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const body = doc.body
  if (!body || looksLikeCode(body, html)) return null
  const before = body.innerHTML
  // 0. AI 回答里的公式换成 Lute 认的公式元素（markdownPasteMath.ts；math 是 false：用户选了保留原样）
  if (math) mathElements(body, cell)
  // 0b. 写着保留换行的字（飞书消息）里的换行换成 <br>（见 preLines）
  preLines(body)
  const each = (selector: string, fn: (el: HTMLElement) => void, reverse = false): void => {
    const list = Array.from(body.querySelectorAll<HTMLElement>(selector))
    for (const el of reverse ? list.reverse() : list) if (el.isConnected && !inCode(el)) fn(el)
  }
  // 1. 写着不加粗的 <b>（Google 文档包在最外面的那层）、写着不斜体的 <i>：去掉这一层
  each('b, strong, i, em', (el) => {
    const kind = EMPHASIS[el.tagName]
    if (styled(el, kind) === false) unwrap(el)
  })
  // 2. 样式里写的格式换成标签（已经在同样的格式里的不再加）
  each('[style]', (el) => {
    const kinds = (['bold', 'italic', 'strike'] as const).filter(
      (k) => styled(el, k) && !el.closest(KIND_SELECTOR[k]) && !(k === 'bold' && el.closest(BOLD_ALREADY))
    )
    if (!kinds.length) return
    // 一层套一层：<strong><em>…</em></strong>，原来的内容放进最里面那层
    let inner: Element | null = null
    let outer: Element | null = null
    for (const k of kinds) {
      const t = doc.createElement(TAG[k])
      if (inner) inner.append(t)
      else outer = t
      inner = t
    }
    if (!inner || !outer) return
    inner.append(...Array.from(el.childNodes))
    if (PLAIN_INLINE.has(el.tagName) && !hasBlock(inner)) el.replaceWith(outer)
    else el.append(outer)
  })
  // 3. 包着几段的加粗等：拆进每一段（里面的先拆）
  each(EMPHASIS_SELECTOR, (el) => hasBlock(el) && distribute(el), true)
  // 4. 紧挨着的同一种并成一个：<strong>a</strong><strong>b</strong> → <strong>ab</strong>
  each(EMPHASIS_SELECTOR, (el) => {
    let prev = el.previousSibling
    while (prev instanceof Text && !prev.data) prev = prev.previousSibling
    if (prev instanceof Element && EMPHASIS[prev.tagName] === EMPHASIS[el.tagName]) {
      prev.append(...Array.from(el.childNodes))
      el.remove()
    }
  })
  // 5. 两头的空白、标点
  each(EMPHASIS_SELECTOR, fitEdges)
  // 6. 只有一个元素、里面只有一个代码块，代码块外面还有字（见文件开头）
  notWholeCode(body)
  const after = body.innerHTML
  return after === before ? null : after
}

/** 光标所在的那一段：是空的（只有换行、零宽空格）、在编辑区最上层的 <p> 时返回它 */
function emptyLine(root: HTMLElement): HTMLElement | null {
  const sel = getSelection()
  if (!sel?.rangeCount) return null
  const at = sel.getRangeAt(0).startContainer
  const el = at instanceof Element ? at : at.parentElement
  const p = el?.closest('p')
  if (!p || p.parentElement !== root || p.hasAttribute('data-math-gap')) return null
  return isEmpty(p) ? p : null
}
const isEmpty = (p: HTMLElement): boolean => !(p.textContent ?? '').replace(/[\s​]/g, '') && !p.querySelector(':not(br):not(wbr)')

/**
 * 粘贴前光标所在的空段 empty：Vditor 把内容插在它后面、光标到了后面时去掉它；内容放进了这一段（只粘贴了一段字）就不管。
 * Vditor 插入内容都在这次粘贴的任务里（同步，或者紧跟着的微任务里），所以编辑区里一有变化就看（赶在之后的按键、⌘S、Vditor 记撤销之前），
 * 只看到下一个任务、下一次按键为止（按键比定时器先处理，紧跟着的按键可能排在下一个任务前面）：粘贴什么也没插进去时（Word 里带图片的内容，Vditor 读图片时出错），
 * 之后自己按回车新起的一段不会被当成粘贴进来的、把空行去掉
 */
function dropWhenPasted(root: HTMLElement, empty: HTMLElement): () => void {
  // 插进来的块紧跟在它后面：后面换了东西才算
  const next = empty.nextElementSibling
  const check = (): void => {
    if (!empty.isConnected || !isEmpty(empty)) return stop()
    const sel = getSelection()
    const inside = sel?.rangeCount ? empty.contains(sel.getRangeAt(0).startContainer) : true
    if (inside || !empty.nextElementSibling || empty.nextElementSibling === next) return
    empty.remove()
    stop()
  }
  const observer = new MutationObserver(check)
  const timer = setTimeout(() => stop(), 0)
  const stop = (): void => {
    observer.disconnect()
    clearTimeout(timer)
    document.removeEventListener('keydown', stop, true)
  }
  observer.observe(root, { childList: true, subtree: true, characterData: true })
  document.addEventListener('keydown', stop, true)
  return stop
}

/** Vditor 在编辑器里开始拖动选中的字时记上的类型（Constants.DROP_EDITOR） */
const DROP_EDITOR = 'application/editor'
const elementOf = (t: EventTarget | null): Element | null => (t instanceof Element ? t : t instanceof Node ? t.parentElement : null)

/** 剪贴板里的东西抄一份：粘贴事件过去后 DataTransfer 就读不到了，要等弹窗问完再粘贴 */
interface Clip {
  items: [string, string][]
  files: File[]
}
const snapshot = (data: DataTransfer): Clip => ({
  items: data.types.filter((t) => t !== 'Files').map((t): [string, string] => [t, data.getData(t)]),
  files: Array.from(data.files)
})
const clipText = (clip: Clip, type: string): string => clip.items.find(([t]) => t === type)?.[1] ?? ''

/** 发一个同样的粘贴 / 拖放事件（e 是原来那次：取它的种类、位置）给 at：replace 里给了的类型换掉（null 的照原样），文件照原样 */
function dispatchClip(e: ClipboardEvent | DragEvent, clip: Clip, at: Element, ours: WeakSet<Event>, replace: Record<string, string | null>): void {
  const dt = new DataTransfer()
  for (const [type, value] of clip.items) dt.setData(type, replace[type] ?? value)
  for (const f of clip.files) dt.items.add(f)
  const init = { bubbles: true, cancelable: true }
  const again =
    e instanceof DragEvent ? new DragEvent('drop', { ...init, dataTransfer: dt, clientX: e.clientX, clientY: e.clientY }) : new ClipboardEvent('paste', { ...init, clipboardData: dt })
  ours.add(again)
  at.dispatchEvent(again)
}

/** 拦下这次粘贴 / 拖放，换好再发给 Vditor（dispatchClip） */
function resend(e: ClipboardEvent | DragEvent, clip: Clip, at: Element, ours: WeakSet<Event>, replace: Record<string, string | null>): void {
  e.preventDefault()
  e.stopPropagation()
  dispatchClip(e, clip, at, ours, replace)
}

/**
 * 粘贴的东西里有 count 个公式要换（markdownPasteMath.ts）：设置里记着选择（自动转换 / 保留原样）时马上 go(要不要换, false)；
 * 每次询问时先拦下这次粘贴、记下光标，弹窗问（usePasteMathPrompt.ts），问完把焦点、光标放回 root 里再 go(…, true)；
 * 取消（Esc）只放回焦点、光标，什么都不粘贴。inMath：光标在已有的公式里（转换 = 只放公式原文）
 */
export function decidePasteMath(e: Event, count: number, inMath: boolean, root: HTMLElement, go: (convert: boolean, later: boolean) => void): void {
  const pref = pasteMathPref()
  if (pref !== 'ask') return go(pref === 'convert', false)
  e.preventDefault()
  e.stopPropagation()
  const sel = getSelection()
  const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null
  void askPasteMath(count, inMath).then((choice) => {
    if (!root.isConnected) return
    root.focus({ preventScroll: true })
    if (range) {
      const now = getSelection()
      now?.removeAllRanges()
      now?.addRange(range)
    }
    if (choice) go(choice === 'convert', true)
  })
}

/** 剪贴板 HTML 里要换的公式有几个（Vditor 当成代码粘贴的不算） */
function htmlFormulaCount(html: string, cell: boolean): number {
  if (!/\\[([]|data-math-source/.test(html)) return 0
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return !body || looksLikeCode(body, html) ? 0 : mathElements(body, cell)
}

/**
 * 拦下这次粘贴 / 拖放，把 HTML 理好（normalizePasteHtml）再发一个同样的事件给 Vditor（别的内容、文件照原样）。
 * 没有 HTML 时 Vditor 粘贴的是纯文字：里面有公式（\( \)、\[ \]）时换成 $ $$ 的再发（编辑器自己复制的照原样；拖进来的只有纯文字时
 * Vditor 不管、浏览器自己放进去，也不换）。有公式要换时先看设置、问用户（decidePasteMath）；问完再粘贴前先 before()（看空行，见 watchPaste）
 */
function redispatch(e: ClipboardEvent | DragEvent, data: DataTransfer, at: Element, root: HTMLElement, ours: WeakSet<Event>, before: () => void): void {
  const clip = snapshot(data)
  const html = clipText(clip, 'text/html')
  const plain = clipText(clip, 'text/plain')
  const cell = Boolean(at.closest('td, th'))
  const plainMath = !html.trim() && !ownCopy(data) && e instanceof ClipboardEvent
  const count = html.trim() ? htmlFormulaCount(html, cell) : plainMath ? (mathConvert(plain, { cell })?.count ?? 0) : 0
  const go = (convert: boolean, later: boolean): void => {
    const replace = { 'text/html': normalizePasteHtml(html, cell, convert), 'text/plain': convert && plainMath ? mathText(plain, { cell }) : null }
    if (later) {
      before()
      dispatchClip(e, clip, at.isConnected ? at : root, ours, replace)
    } else if (replace['text/html'] !== null || replace['text/plain'] !== null) resend(e, clip, at, ours, replace)
  }
  if (count) decidePasteMath(e, count, false, root, go)
  else go(false, false)
}

/**
 * 粘贴在代码里（行内代码、代码块）：Vditor 只放纯文字。公式的原文（也是 <code>）里：AI 回答里的公式只放原文，不带 \( \)、$
 * （markdownPasteMath.ts，要不要换先看设置、问用户）。行内公式里 Vditor 自己粘贴会出错（找公式后面的预览，没有时报错：预览不更新、不记撤销），
 * 像打字一样插进去（换行写成空格）
 */
function pasteInCode(e: ClipboardEvent, data: DataTransfer, at: Element, code: Element, root: HTMLElement, ours: WeakSet<Event>): void {
  const kind = code.getAttribute('data-type')
  if (kind !== 'math-block' && kind !== 'math-inline') return
  const clip = snapshot(data)
  const plain = clipText(clip, 'text/plain')
  const opts = { sources: htmlMathSources(clipText(clip, 'text/html')), math: kind === 'math-block' ? 'block' : 'inline', cell: Boolean(code.closest('td, th')) } as const
  const converted = ownCopy(data) ? null : mathConvert(plain, opts)
  const go = (convert: boolean, later: boolean): void => {
    const text = convert && converted ? converted.text : null
    if (kind === 'math-inline') {
      if (!later) {
        e.preventDefault()
        e.stopPropagation()
      }
      document.execCommand('insertText', false, (text ?? plain).replace(/\s*\n\s*/g, ' '))
    } else if (later) dispatchClip(e, clip, at.isConnected ? at : root, ours, { 'text/plain': text })
    else if (text !== null) resend(e, clip, at, ours, { 'text/plain': text })
  }
  if (converted) decidePasteMath(e, converted.count, true, root, go)
  else go(false, false)
}

/**
 * 编辑器 el 上听粘贴、拖放（捕获阶段，在 Vditor 之前）：要理的 HTML 换成理好的（redispatch）。从网页、飞书、Google 文档拖进来的字 Vditor 也当粘贴处理（拖进来的文件、
 * 编辑器里拖动选中的字不管）。粘贴前光标在空的一段里、粘贴完它还空着（内容插在了它后面）就去掉它。ctx 返回编辑区，没准备好时返回 null。返回停止函数
 */
export function watchPaste(el: HTMLElement, ctx: () => { root: HTMLElement } | null): () => void {
  const ours = new WeakSet<Event>()
  let stopEmpty: (() => void) | null = null
  const onPaste = (e: ClipboardEvent): void => {
    const c = ctx()
    const data = e.clipboardData
    const at = elementOf(e.target)
    // 已经有人管了（表格格子里粘贴几行字、⌘K 选中的地址里粘贴，都在这之前听）：不再管，不然同一次粘贴问两遍
    if (!c || !data || e.defaultPrevented || ours.has(e) || !at || !c.root.contains(at)) return
    // 编辑区本身是 <pre>，所以只看 <code>
    const code = at.closest('code')
    if (code) return pasteInCode(e, data, at, code, c.root, ours)
    // 光标在空的一段里：粘贴完它还空着就去掉（要等弹窗问完再粘贴时，粘贴之前再看一次）
    const emptyCheck = (): void => {
      const empty = emptyLine(c.root)
      stopEmpty?.()
      stopEmpty = empty ? dropWhenPasted(c.root, empty) : null
    }
    emptyCheck()
    redispatch(e, data, at, c.root, ours, emptyCheck)
  }
  const onDrop = (e: DragEvent): void => {
    const c = ctx()
    const data = e.dataTransfer
    const at = elementOf(e.target)
    if (!c || !data || ours.has(e) || !at || !c.root.contains(at) || at.closest('code')) return
    if (data.types.includes('Files') || data.getData(DROP_EDITOR)) return
    redispatch(e, data, at, c.root, ours, () => {})
  }
  // 编辑器里复制、剪切：加上 OWN_COPY 标记（Vditor 接着放进纯文字的 Markdown，不清掉别的类型；它没拦下时浏览器照常复制，标记不进剪贴板）
  const onCopy = (e: ClipboardEvent): void => {
    const c = ctx()
    const at = elementOf(e.target)
    if (c && at && c.root.contains(at)) e.clipboardData?.setData(OWN_COPY, '1')
  }
  el.addEventListener('paste', onPaste, true)
  el.addEventListener('drop', onDrop, true)
  el.addEventListener('copy', onCopy, true)
  el.addEventListener('cut', onCopy, true)
  return () => {
    stopEmpty?.()
    el.removeEventListener('paste', onPaste, true)
    el.removeEventListener('drop', onDrop, true)
    el.removeEventListener('copy', onCopy, true)
    el.removeEventListener('cut', onCopy, true)
  }
}
