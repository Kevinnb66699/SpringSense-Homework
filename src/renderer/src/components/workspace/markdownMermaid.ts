/**
 * Mermaid 图（#49）放在哪、什么时候换（怎么画见 mermaidRender.ts）。只画 ```mermaid，别的语言照旧是代码块。
 *
 * 图放在一个自己的元素里（HOST：div.ss-mermaid，contenteditable=false，里面只有一张 <img src="blob:…">，没有字）：
 * - 编辑器（即时渲染）：放在 Mermaid 代码块（Vditor 的 .vditor-ir__node[data-type="code-block"]）里、原文的 <pre> 后面。用户定的：和公式块一样，
 *   平时只显示图；光标进了这一块（点图、方向键进来，见 markdownMathCaret.ts）时原文出来、图在下面跟着打的字变；光标离开又只有图。
 *   图不进保存的 Markdown、不进撤销：取内容（MarkdownEditor 的 irHtml）、Vditor 记撤销（keepMermaidOutOfUndo）前把它从 HTML 里去掉（stripMermaid）；
 *   Lute 转 Markdown、重画一块时本来也不认它（重画时它就没了）。没有字，查找替换、读到哪、字数这些按字走的都碰不到它。
 *   Vditor 每打一个字就把这一块整个重画（换成新元素），watchMermaidEditor 在同一轮里（MutationObserver，画到屏幕之前）把图放回去：
 *   同样的原文用缓存的图；原文变了先放上一张图（从被换掉的那块接过来），新的画好了再换；写错了上一张图变淡、下面一行写原因。
 *   整篇换掉（撤销 / 重做、AI 一键订正的 setValue、整篇重画）时编辑区的 innerHTML 是一下子换的：在换的同时就放回去，之后 Vditor 量光标、滚动时图已经在了（不跳）。
 * - 只读预览（源码 + 预览、作业说明、版本历史、老师的评语、同学的作业）：Lute 画出的 div.language-mermaid（原文是它的字）里，
 *   原文换成 <code> 放在前面（图画好了就藏起来），图放在后面。不受信任的内容也一样（untrustedNodes 之后；图是一张不能加载、不能运行任何东西的图片）。
 * 状态（data-state）：loading 第一次画、还没有图（原文先藏起来，画不出来再显示）；ok 有图；failed 画不出来（有上一张图就变淡留着，
 * 没有就显示原文），原因在 data-error 里，用 CSS 的 attr() 显示成图下面的一行（不是文字节点，也不当 HTML）。
 * 动画（--ss-motion、--ss-ease，减少动态效果时不放）：编辑器里新出现的图（打出一个新的 Mermaid 代码块、语言改回 mermaid）从 0 展开；
 * 图换了、第一次有图时框的高度从原来的过渡过去；离开（原文删光了、语言改了）时包一层 LEAVING 收起、淡出，放完再拿掉。
 * Vditor 每打一个字换一个新的 HOST：没放完的动画在新的上面接着放。
 */
import { motionEase, motionMs } from '../../hooks/useOpenMotion'
import { mermaidRenderer, type MermaidImage, type MermaidResult, type MermaidTheme } from './mermaidRender'

/** 放图的元素的 class */
export const HOST = 'ss-mermaid'
/** 正在离开的图（包在 HOST 外面，收起、淡出，放完拿掉）：不再算这一块的图 */
export const LEAVING = 'ss-mermaid-out'
/** 预览里原文的 class（图画好了就藏起来） */
export const SOURCE = 'ss-mermaid-source'
/** 第一次出现的图：淡入 */
export const FADE_IN = 'ss-mermaid-in'
/** 编辑器里的 Mermaid 代码块（有没有画好都算） */
const CODE = '.vditor-ir__node[data-type="code-block"] > pre.vditor-ir__marker--pre > code.language-mermaid'
/** 画好了图的 Mermaid 代码块：光标、点击和公式块一样（markdownMathCaret.ts） */
export const DIAGRAM_NODE = `.vditor-ir__node[data-type="code-block"]:has(> .${HOST} > img)`

type State = 'loading' | 'ok' | 'failed'

/** 一个 HOST 现在显示的是什么 */
interface Shown {
  source: string
  theme: MermaidTheme
  image: MermaidImage | null
  error: string | null
  failed: boolean
}

const shown = new WeakMap<Element, Shown>()

// 属性值里的 > 、引号都已经转义（"…" 整个跳过）
const ATTRS = '(?:[^>"]|"[^"]*")*'
const ONE_HOST = `<div\\s${ATTRS}\\bclass="${HOST}"${ATTRS}>(?:<img\\s${ATTRS}>)?</div>`
const HOST_HTML = new RegExp(`<div\\s${ATTRS}\\bclass="${LEAVING}"${ATTRS}>(?:${ONE_HOST})?</div>|${ONE_HOST}`, 'g')

/** 编辑区的 HTML 里去掉图（HOST，和正在离开的 LEAVING）：保存、记撤销都不带它 */
export const stripMermaid = (html: string): string => (html.includes(HOST) ? html.replace(HOST_HTML, '') : html)

/** root 里有图在第一次画（还没有图，画好了这一块的高度会变）：还原读到哪时等它（readingPosition.ts 的 settleScroll） */
export const mermaidPending = (root: ParentNode): boolean => !!root.querySelector(`.${HOST}[data-state="loading"]`)

/**
 * 边打字边画：已经有图显示着（上一张）时，原文停下这么久（毫秒）没再变才画新的。mermaid 在主线程上画，复杂的图一张要几十上百毫秒，
 * 每个字都画会拖慢打字；第一次画（还没有图）不等
 */
const LIVE_DELAY = 150

/** 代码块里的原文：Lute 在最后多放一个换行，打字时可能有零宽空格 */
const sourceOf = (text: string): string => text.replace(/​/g, '').replace(/\n$/, '')

/** 正在放的动画（Vditor 换上新的 HOST 时在新的上面接着放） */
const motions = new WeakMap<Element, { frames: Keyframe[]; anim: Animation }>()

/** el 上放 frames（时长 --ss-motion、缓动 --ss-ease），从第 at 毫秒放起；减少动态效果时不放（null）。el 上原来在放的停掉 */
function play(el: HTMLElement, frames: Keyframe[], at = 0): Animation | null {
  motions.get(el)?.anim.cancel()
  motions.delete(el)
  const duration = motionMs()
  if (duration <= 0 || at >= duration) return null
  const anim = el.animate(frames, { duration, easing: motionEase() })
  anim.currentTime = at
  motions.set(el, { frames, anim })
  return anim
}

/** 新出现的图：从 0 展开、淡入（结束的样子是它自己的高度，CSS 里的 interpolate-size） */
const ENTER: Keyframe[] = [{ height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0 }, {}]
/** 离开的图（LEAVING）：收起、淡出 */
const LEAVE: Keyframe[] = [{}, { height: '0px', marginTop: '0px', opacity: 0 }]

/** 画在屏幕上的高度（不在页面里、藏着是 0） */
const heightOf = (el: Element): number => (el.isConnected ? el.getBoundingClientRect().height : 0)

/** 图离开（原文删光了、语言改了）：包一层 LEAVING 收起、淡出，放完再拿掉；减少动态效果、看不见时马上拿掉 */
function leave(host: HTMLElement): void {
  if (motionMs() <= 0 || !heightOf(host)) return host.remove()
  const out = document.createElement('div')
  out.className = LEAVING
  out.contentEditable = 'false'
  host.replaceWith(out)
  out.append(host)
  const anim = play(out, LEAVE)
  if (anim) anim.onfinish = () => out.remove()
  else out.remove()
}

/** 正在离开的图 */
const leaving = (host: Element): boolean => !!host.parentElement?.classList.contains(LEAVING)

/** 把 HOST 改成显示 next（fade：这次是第一次有图，淡入）。已经显示着东西的框高度变了：从原来的高度过渡过去 */
function paint(host: HTMLElement, next: Shown, fade = false): void {
  const before = shown.has(host) ? heightOf(host) : 0
  shown.set(host, next)
  const state: State = next.failed ? 'failed' : next.image ? 'ok' : 'loading'
  if (host.getAttribute('data-state') !== state) host.setAttribute('data-state', state)
  // 原因留着（变回 ok 时这一行收起来的动画里还看得到字）
  if (next.error !== null && host.getAttribute('data-error') !== next.error) host.setAttribute('data-error', next.error)
  let img = host.querySelector('img')
  if (!next.image) {
    img?.remove()
    return grow(host, before)
  }
  if (!img) {
    img = document.createElement('img')
    img.alt = 'Mermaid 图'
    img.draggable = false
    if (fade) {
      img.className = FADE_IN
      // 只淡入一次：放完、被打断（标签切走了）就去掉
      const done = (): void => img?.classList.remove(FADE_IN)
      img.addEventListener('animationend', done, { once: true })
      img.addEventListener('animationcancel', done, { once: true })
    }
    host.append(img)
  }
  if (img.getAttribute('src') !== next.image.url) img.src = next.image.url
  img.width = next.image.width
  img.height = next.image.height
  grow(host, before)
}

/** 框的内容换了：高度从 before 过渡到现在的（before 是 0：第一次画、看不见，不动） */
function grow(host: HTMLElement, before: number): void {
  if (before && Math.abs(heightOf(host) - before) >= 1) play(host, [{ height: `${before}px` }, {}])
}

function newHost(): HTMLElement {
  const host = document.createElement('div')
  host.className = HOST
  host.contentEditable = 'false'
  return host
}

/** 画出来的结果放到 HOST 上（还是这一块、原文和深浅色没变时）：画不出来时有上一张图就留着（变淡） */
function apply(host: HTMLElement, source: string, theme: MermaidTheme, result: MermaidResult): void {
  const now = shown.get(host)
  if (!host.isConnected || !now || now.source !== source || now.theme !== theme) return
  if (result.image) paint(host, { source, theme, image: result.image, error: now.error, failed: false }, !now.image)
  else paint(host, { ...now, error: result.error, failed: true })
}

/**
 * HOST 要显示 source（深浅色 theme）：缓存里有就马上换上；没有就先显示 carry（被换掉的那个 HOST）的图（还有它的报错），画好了再换；
 * carry 上没放完的动画接着放。第一次（没有上一张）是 loading。untrusted：不受信任的内容，上限更严（mermaidRender.ts 的 UNTRUSTED）
 */
function show(host: HTMLElement, source: string, theme: MermaidTheme, carry: Element | null, untrusted = false): void {
  const r = mermaidRenderer()
  const hit = r.cached(source, theme, untrusted)
  const prev = (carry && shown.get(carry)) ?? shown.get(host) ?? null
  const moving = carry && motions.get(carry)
  if (moving?.anim.playState === 'running') {
    play(host, moving.frames, Number(moving.anim.currentTime ?? 0))
    moving.anim.cancel()
  }
  if (hit?.image) return paint(host, { source, theme, image: hit.image, error: prev?.error ?? null, failed: false })
  if (hit) return paint(host, { source, theme, image: prev?.image ?? null, error: hit.error, failed: true })
  paint(host, { source, theme, image: prev?.image ?? null, error: prev?.error ?? null, failed: prev?.failed ?? false })
  // 这块还在、还是这个原文和配色（Vditor 每打一个字换一个新的 HOST：看的是现在显示这个原文的那个）
  const wanted = (): boolean => host.isConnected && shown.get(host)?.source === source && shown.get(host)?.theme === theme
  const draw = (): void => void r.render(source, theme, wanted, untrusted).then((result) => result && apply(host, source, theme, result))
  if (!prev?.image) return draw()
  setTimeout(() => wanted() && draw(), LIVE_DELAY)
}

/**
 * 这一批 DOM 变化里被换掉的元素里的图（HOST，按先后；正在离开的不算），和换上的 Mermaid 代码块（isNew）按先后一一对上：换上的那块先显示被换掉的那块的图。
 * 拿掉、放上可能是分开的几条记录（预览按块换时先拿掉旧的、再放上新的），所以整批一起对
 */
function carried(records: MutationRecord[], isNew: (el: Element) => Element[]): Map<Element, Element> {
  const old: Element[] = []
  const added: Element[] = []
  for (const rec of records) {
    if (rec.type !== 'childList') continue
    for (const n of rec.removedNodes) {
      if (!(n instanceof Element) || n.classList.contains(HOST) || n.classList.contains(LEAVING)) continue
      for (const h of n.querySelectorAll(`.${HOST}`)) if (shown.has(h) && !leaving(h)) old.push(h)
    }
    for (const n of rec.addedNodes) if (n instanceof Element && n.isConnected) added.push(...isNew(n))
  }
  const out = new Map<Element, Element>()
  added.forEach((el, i) => i < old.length && out.set(el, old[i]))
  return out
}

/** 编辑器里的代码块（Vditor 的块节点） */
const CODE_NODE = '.vditor-ir__node[data-type="code-block"]'
/** el 自己和里面的代码块 */
const codeNodes = (el: Element): Element[] => [...(el.matches(CODE_NODE) ? [el] : []), ...el.querySelectorAll(CODE_NODE)]

/**
 * Vditor 把有图的代码块重画成了别的语言的代码块（```mermaid 删了一个字）：同一条记录里换掉的、换上的代码块按先后一一对上，
 * 原来的图放进换上的那块（之后 sync 让它离开：收起、淡出）。对不上（块数变了）就不管（图直接没了）
 */
function keepLeaving(records: MutationRecord[]): void {
  for (const rec of records) {
    if (rec.type !== 'childList' || !rec.removedNodes.length) continue
    const old = Array.from(rec.removedNodes).flatMap((n) => (n instanceof Element ? codeNodes(n) : []))
    const now = Array.from(rec.addedNodes).flatMap((n) => (n instanceof Element && n.isConnected ? codeNodes(n) : []))
    if (!old.length || old.length !== now.length) continue
    old.forEach((o, i) => {
      const host = o.querySelector(`:scope > .${HOST}`)
      const pre = now[i].querySelector(':scope > pre.vditor-ir__marker--pre')
      if (host && shown.has(host) && pre && !pre.querySelector(':scope > code.language-mermaid') && !now[i].querySelector(`:scope > .${HOST}`)) pre.after(host)
    })
  }
}

export interface MermaidWatch {
  /** 深浅色换了：按新的配色重画（画好之前还显示原来的） */
  refresh(): void
  stop(): void
}

/**
 * 编辑器（Vditor 即时渲染）里的 Mermaid 代码块画成图（见文件开头）。root：编辑区（.vditor-reset），在 Vditor 的 after 里调用；
 * theme()：现在的深浅色
 */
export function watchMermaidEditor(root: HTMLElement, theme: () => MermaidTheme): MermaidWatch {
  let stopped = false
  const nodeOf = (code: Element): HTMLElement | null => code.parentElement?.parentElement ?? null
  /** el 自己或者里面的 Mermaid 代码块（.vditor-ir__node） */
  const blocksIn = (el: Element): Element[] =>
    [...(el.matches(CODE) ? [el] : []), ...el.querySelectorAll(CODE)].map(nodeOf).filter((n): n is HTMLElement => !!n && !n.querySelector(`:scope > .${HOST}`))

  /** carry：新放的 HOST 接着谁（被换掉的那个 HOST）；edited：是打字、粘贴这些改动（不是打开、整篇换掉），新出现的图从 0 展开 */
  const sync = (carry: (node: Element, i: number) => Element | null, edited = false): void => {
    if (stopped) return
    const t = theme()
    let i = 0
    for (const code of root.querySelectorAll(CODE)) {
      const node = nodeOf(code)
      const pre = code.parentElement
      if (!node || !pre) continue
      const index = i++
      const source = sourceOf(code.textContent ?? '')
      let host = node.querySelector<HTMLElement>(`:scope > .${HOST}`)
      if (!source.trim()) {
        if (host) leave(host)
        continue
      }
      const now = host ? shown.get(host) : undefined
      if (host && now?.source === source && now.theme === t) continue
      let from: Element | null = null
      if (!host) {
        host = newHost()
        pre.after(host)
        from = carry(node, index)
        if (!from && edited) play(host, ENTER)
      }
      show(host, source, t, from)
    }
    // 不在 Mermaid 代码块里的（语言改了、Vditor 挪动了）离开
    for (const h of root.querySelectorAll<HTMLElement>(`.${HOST}`))
      if (!leaving(h) && !h.parentElement?.querySelector(':scope > pre.vditor-ir__marker--pre > code.language-mermaid')) leave(h)
  }

  // 输入法正在拼（拼音、候选还没选定）：Vditor 这时不重画，代码里是拼了一半的字（jie'shu），不拿它画；选定后再画（compositionend：
  // Vditor 这时重画这一块，观察者接着放回图；没重画时这里补一次）。捕获阶段：先于 Vditor 自己的 compositionend（它重画完、
  // 观察者在两个监听之间就跑了，那时还算在拼，重画的那一下就漏了，图闪成空框）
  let composing = false
  const onCompose = (e: Event): void => {
    composing = e.type === 'compositionstart'
    if (!composing) queueMicrotask(() => sync(() => null))
  }
  root.addEventListener('compositionstart', onCompose, true)
  root.addEventListener('compositionend', onCompose, true)
  // 双击图：不交给 Vditor（它会盖上一层看大图，那一层的关闭按钮是 HTML 里写的 onclick，被 CSP 挡住，关不掉）
  const noZoom = (e: MouseEvent): void => {
    if (!(e.target instanceof Element && e.target.closest(`.${HOST}, .${LEAVING}`))) return
    e.stopPropagation()
    e.preventDefault()
  }
  root.addEventListener('dblclick', noZoom, true)

  const observer = new MutationObserver((records) => {
    if (composing) return
    const map = carried(records, blocksIn)
    keepLeaving(records)
    sync((node) => map.get(node) ?? null, true)
  })
  observer.observe(root, { childList: true, subtree: true, characterData: true })

  // 整篇换掉（撤销 / 重做、setValue、整篇重画都是给编辑区的 innerHTML 赋值）：在同一个赋值里放回图，按先后接上原来的
  const proto = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')
  if (proto?.get && proto.set) {
    const { get, set } = proto
    Object.defineProperty(root, 'innerHTML', {
      configurable: true,
      get() {
        return get.call(this)
      },
      set(html: string) {
        const before = Array.from(root.querySelectorAll(CODE), (c) => nodeOf(c)?.querySelector(`:scope > .${HOST}`) ?? null)
        set.call(this, html)
        sync((_node, i) => before[i] ?? null)
      }
    })
  }
  sync(() => null)

  return {
    refresh: () => sync(() => null),
    stop() {
      stopped = true
      observer.disconnect()
      root.removeEventListener('compositionstart', onCompose, true)
      root.removeEventListener('compositionend', onCompose, true)
      root.removeEventListener('dblclick', noZoom, true)
      delete (root as { innerHTML?: string }).innerHTML
    }
  }
}

/**
 * Vditor 记撤销时（Undo 的 addCaret：把编辑区复制一份、取 innerHTML）去掉图：撤销记下的只有原文，图的地址变了不算一步改动；
 * 撤销 / 重做把编辑区换回去时 watchMermaidEditor 再放上图。用到 Vditor 的私有方法（vditor 固定在 3.11.3，升级时要重新核对）
 */
export function keepMermaidOutOfUndo(undo: unknown): void {
  const u = undo as { addCaret?: (...args: unknown[]) => string } | null
  const add = u?.addCaret?.bind(u)
  if (!u || !add) return
  u.addCaret = (...args) => stripMermaid(add(...args))
}

/** 预览里的这个 Mermaid 代码块显示的是图（或者在第一次画），原文藏着 */
const pictured = (block: Element): boolean => !!block.querySelector(`:scope > .${HOST} > img, :scope > .${HOST}[data-state="loading"]`)

/**
 * 只读预览（MarkdownPreview）里的 Mermaid 代码块（Lute 画的 div.language-mermaid）画成图（见文件开头）。
 * 内容换了（整篇、源码 + 预览里换掉的块）自己跟上：换上的那块先显示被换掉的那块的图（源码 + 预览里边打字边换，不会每个字都先变成空框）；
 * theme()：现在的深浅色；untrusted：不受信任的内容（同学的作业、老师的评语），上限更严。
 * 复制时选到的图换成它的原文（```mermaid 代码块）：不然复制到的只有图片（Chromium 不复制 display: none 的原文），
 * 粘贴进编辑器是一个空的 ```mermaid 代码块，或者一个只在这次打开时有效的 blob: 图片链接，原文没了
 */
export function watchMermaidPreview(root: HTMLElement, theme: () => MermaidTheme, untrusted = false): MermaidWatch {
  let stopped = false
  const BLOCK = 'div.language-mermaid'
  const sources = new WeakMap<Element, string>()
  const sync = (carry: (el: Element) => Element | null): void => {
    if (stopped) return
    const t = theme()
    for (const el of root.querySelectorAll<HTMLElement>(BLOCK)) {
      let source = sources.get(el)
      let first = false
      if (source === undefined) {
        source = sourceOf(el.textContent ?? '')
        sources.set(el, source)
        if (!source.trim()) continue
        const code = document.createElement('code')
        code.className = SOURCE
        code.textContent = source
        el.replaceChildren(code, newHost())
        first = true
      }
      const host = el.querySelector<HTMLElement>(`:scope > .${HOST}`)
      const now = host && shown.get(host)
      if (host && (!now || now.theme !== t)) show(host, source, t, first ? carry(el) : null, untrusted)
    }
  }
  const onCopy = (e: ClipboardEvent): void => {
    const sel = getSelection()
    if (!e.clipboardData || !sel?.rangeCount || sel.isCollapsed) return
    const range = sel.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return
    const picked = Array.from(root.querySelectorAll(BLOCK)).filter((el) => range.intersectsNode(el))
    if (!picked.some(pictured)) return
    // 选到的部分（整个选区在一块图里时是这一块）；里面的 Mermaid 代码块和 picked 按先后一一对应
    const start = range.commonAncestorContainer
    const inside = (start instanceof Element ? start : start.parentElement)?.closest(BLOCK)
    const box = document.createElement('div')
    box.append(inside ? inside.cloneNode(true) : range.cloneContents())
    box.querySelectorAll(BLOCK).forEach((copy, i) => {
      const source = picked[i] && pictured(picked[i]) ? sources.get(picked[i]) : undefined
      if (source === undefined) return
      const pre = document.createElement('pre')
      const code = pre.appendChild(document.createElement('code'))
      code.className = 'language-mermaid'
      code.textContent = source
      copy.replaceWith(pre)
    })
    // 纯文字按排版分行（innerText）：放到页面外面量一下
    const off = document.createElement('div')
    off.style.cssText = 'position:fixed;left:-100000px;top:0;width:1000px;pointer-events:none'
    off.append(box)
    document.body.append(off)
    const text = box.innerText
    off.remove()
    e.clipboardData.setData('text/html', box.innerHTML)
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
  }
  root.addEventListener('copy', onCopy)
  const observer = new MutationObserver((records) => {
    const map = carried(records, (n) => [...(n.matches(BLOCK) ? [n] : []), ...n.querySelectorAll(BLOCK)].filter((el) => !sources.has(el)))
    sync((el) => map.get(el) ?? null)
  })
  observer.observe(root, { childList: true, subtree: true })
  sync(() => null)
  return {
    refresh: () => sync(() => null),
    stop() {
      stopped = true
      observer.disconnect()
      root.removeEventListener('copy', onCopy)
    }
  }
}
