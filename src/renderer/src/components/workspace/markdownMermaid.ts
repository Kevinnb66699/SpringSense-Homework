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
 */
import { mermaidRenderer, type MermaidImage, type MermaidResult, type MermaidTheme } from './mermaidRender'

/** 放图的元素的 class */
export const HOST = 'ss-mermaid'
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
const HOST_HTML = new RegExp(`<div\\s${ATTRS}\\bclass="${HOST}"${ATTRS}>(?:<img\\s${ATTRS}>)?</div>`, 'g')

/** 编辑区的 HTML 里去掉图（HOST）：保存、记撤销都不带它 */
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

/** 把 HOST 改成显示 next（fade：这次是第一次有图，淡入） */
function paint(host: HTMLElement, next: Shown, fade = false): void {
  shown.set(host, next)
  const state: State = next.failed ? 'failed' : next.image ? 'ok' : 'loading'
  if (host.getAttribute('data-state') !== state) host.setAttribute('data-state', state)
  // 原因留着（变回 ok 时这一行收起来的动画里还看得到字）
  if (next.error !== null && host.getAttribute('data-error') !== next.error) host.setAttribute('data-error', next.error)
  let img = host.querySelector('img')
  if (!next.image) {
    img?.remove()
    return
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
 * HOST 要显示 source（深浅色 theme）：缓存里有就马上换上；没有就先显示 carry（上一张图，还有它的报错），画好了再换。
 * 第一次（没有上一张）是 loading
 */
function show(host: HTMLElement, source: string, theme: MermaidTheme, carry: Shown | null): void {
  const r = mermaidRenderer()
  const hit = r.cached(source, theme)
  const prev = carry ?? shown.get(host) ?? null
  if (hit?.image) return paint(host, { source, theme, image: hit.image, error: prev?.error ?? null, failed: false })
  if (hit) return paint(host, { source, theme, image: prev?.image ?? null, error: hit.error, failed: true })
  paint(host, { source, theme, image: prev?.image ?? null, error: prev?.error ?? null, failed: prev?.failed ?? false })
  // 这块还在、还是这个原文和配色（Vditor 每打一个字换一个新的 HOST：看的是现在显示这个原文的那个）
  const wanted = (): boolean => host.isConnected && shown.get(host)?.source === source && shown.get(host)?.theme === theme
  const draw = (): void => void r.render(source, theme, wanted).then((result) => result && apply(host, source, theme, result))
  if (!prev?.image) return draw()
  setTimeout(() => wanted() && draw(), LIVE_DELAY)
}

/**
 * 这一批 DOM 变化里被换掉的元素里的图（按先后），和换上的 Mermaid 代码块（isNew）按先后一一对上：换上的那块先显示被换掉的那块的图。
 * 拿掉、放上可能是分开的几条记录（预览按块换时先拿掉旧的、再放上新的），所以整批一起对
 */
function carried(records: MutationRecord[], isNew: (el: Element) => Element[]): Map<Element, Shown> {
  const old: Shown[] = []
  const added: Element[] = []
  for (const rec of records) {
    if (rec.type !== 'childList') continue
    for (const n of rec.removedNodes) {
      if (!(n instanceof Element) || n.classList.contains(HOST)) continue
      for (const h of n.querySelectorAll(`.${HOST}`)) {
        const s = shown.get(h)
        if (s) old.push(s)
      }
    }
    for (const n of rec.addedNodes) if (n instanceof Element && n.isConnected) added.push(...isNew(n))
  }
  const out = new Map<Element, Shown>()
  added.forEach((el, i) => i < old.length && out.set(el, old[i]))
  return out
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

  const sync = (carry: (node: Element, i: number) => Shown | null): void => {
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
        host?.remove()
        continue
      }
      const now = host ? shown.get(host) : undefined
      if (host && now?.source === source && now.theme === t) continue
      if (!host) {
        host = newHost()
        pre.after(host)
      }
      show(host, source, t, now ? null : carry(node, index))
    }
    // 不在 Mermaid 代码块里的（语言改了、Vditor 挪动了）去掉
    for (const h of root.querySelectorAll(`.${HOST}`)) if (!h.parentElement?.querySelector(':scope > pre.vditor-ir__marker--pre > code.language-mermaid')) h.remove()
  }

  const observer = new MutationObserver((records) => {
    const map = carried(records, blocksIn)
    sync((node) => map.get(node) ?? null)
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
        const before = Array.from(root.querySelectorAll(CODE), (c) => {
          const h = nodeOf(c)?.querySelector(`:scope > .${HOST}`)
          return (h && shown.get(h)) ?? null
        })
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

/**
 * 只读预览（MarkdownPreview）里的 Mermaid 代码块（Lute 画的 div.language-mermaid）画成图（见文件开头）。
 * 内容换了（整篇、源码 + 预览里换掉的块）自己跟上：换上的那块先显示被换掉的那块的图（源码 + 预览里边打字边换，不会每个字都先变成空框）；
 * theme()：现在的深浅色
 */
export function watchMermaidPreview(root: HTMLElement, theme: () => MermaidTheme): MermaidWatch {
  let stopped = false
  const BLOCK = 'div.language-mermaid'
  const sources = new WeakMap<Element, string>()
  const sync = (carry: (el: Element) => Shown | null): void => {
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
      if (host && (!now || now.theme !== t)) show(host, source, t, first ? carry(el) : null)
    }
  }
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
    }
  }
}
