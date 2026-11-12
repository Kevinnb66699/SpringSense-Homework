// Mermaid 图（#49）：```mermaid 代码块画成图。整个应用只有这一个渲染器（编辑器、源码 + 预览、作业说明、版本历史、老师的评语、同学的作业都用它），
// 画法见 markdownMermaid.ts。用 Vditor 安装包里带的 mermaid 11.16.1（vditor/dist/js/mermaid/mermaid.min.js，安装包、每个热更新目录里都有），
// 第一次遇到 Mermaid 代码块才用 <script src> 加载，不 eval、不用 worker。
//
// 不用 Vditor 自己的 mermaidRender：它写死 securityLevel: 'loose'（图里一句 `click A call bridge.invoke("…")` 就能调到主进程的任何接口），
// 报错时把 e.message 当 HTML 放进页面。这里：
// - 每次画之前都 mermaid.initialize({ securityLevel: 'strict', … })（initialize 是全局的，所以所有的图排成一队一个一个画），
//   图里的 %%{init: …}%% 改不了 securityLevel（mermaid 默认就不让改），也改不了 dompurifyConfig；
// - 在一个看不见的 about:blank 子 frame 里画，它自己的 CSP 不许加载任何图片、字体、样式表、子页面（default-src 'none'）：
//   画的时候 mermaid 要把图放进页面量大小，图里写的 <img src="https://…">、classDef 的样式都会去请求外部地址
//   （主页面的 CSP 为了 README 里的远程图片放开了 img-src https:，同学的作业能借此知道谁、什么时候看了他的作业），在这个 frame 里一律挡住；
// - 画好的 SVG 用 XMLSerializer 写成图片文件，以 <img src="blob:…"> 显示：图片里的 SVG 不会加载外部地址、不会运行脚本、点不了链接。
//   同样的原文 + 深浅色只画一次（缓存），缓存满了扔掉最久没用的（页面里还显示着的留着），扔掉时 revokeObjectURL；
// - mermaid 在主线程上画（frame 和主页面同一个进程），一张画完到下一张之间只有微任务：每张开画之前先让出一次主线程（setTimeout），
//   很多张图时点「关闭」、打字能在两张之间处理，不要了的（wanted）就不画；不受信任的内容（同学的作业、老师的评语）用更严的上限（UNTRUSTED），
//   原文太长的不交给 mermaid。一张图本身画得慢（布局复杂）时还是会卡一下，挡不住。
// 报错只当文字显示（errorLine，放进属性 / textContent，不进 innerHTML）。

/** Mermaid 的配色：跟着应用的深浅色（<html data-theme>） */
export type MermaidTheme = 'default' | 'dark'

/** 画好的图：blob: 地址的 SVG 图片，宽高（px，SVG 的 viewBox） */
export interface MermaidImage {
  url: string
  width: number
  height: number
}

/** 画的结果：图，或者画不出来的原因（一句话） */
export type MermaidResult = { image: MermaidImage; error?: undefined } | { image?: undefined; error: string }

/** 用到的 mermaid 的几样（vditor/dist/js/mermaid/mermaid.min.js 挂在 window.mermaid 上） */
export interface MermaidEngine {
  initialize(config: Record<string, unknown>): void
  render(id: string, text: string): Promise<{ svg: string }>
  mermaidAPI?: { getSiteConfig?(): { securityLevel?: string } }
}

/** mermaid 默认就不让图里的 %%{init: …}%% 改的设置（mermaid 11 的 secure），再加上 dompurifyConfig（过滤图里的 HTML 的规则） */
const SECURE = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'dompurifyConfig']

/**
 * 标签里写的 HTML 用 mermaid 自带的 DOMPurify 过滤时，再去掉会去加载东西的元素、属性（图片、视频、子页面、样式表……）：
 * 画图的 frame 的 CSP 反正会挡住，这样连请求都不发出去
 */
const PURIFY = {
  FORBID_TAGS: ['style', 'img', 'image', 'picture', 'source', 'video', 'audio', 'track', 'iframe', 'frame', 'object', 'embed', 'link', 'meta', 'base', 'form', 'input', 'svg', 'math'],
  FORBID_ATTR: ['src', 'srcset', 'background', 'poster', 'action', 'formaction']
}

/** 一张图的上限：原文最多几个字（maxTextSize）、流程图最多几条连线（maxEdges）。自己的内容是 mermaid 默认的 */
export const TRUSTED = { text: 50_000, edges: 500 }
/** 不受信任的内容（同学的作业、老师的评语）：更严，一个文件里写一张很大的图拖不住看的人的应用 */
export const UNTRUSTED = { text: 10_000, edges: 200 }

/**
 * 每次画之前的设置：strict（图里的 HTML 过滤、点击事件不绑定、链接只留安全的），不在页面上自己画，出错时不画报错图；
 * 上限每次都写上（initialize 是全局的，前一张不受信任的图的上限不留给下一张）
 */
export function mermaidConfig(theme: MermaidTheme, untrusted = false): Record<string, unknown> {
  const limit = untrusted ? UNTRUSTED : TRUSTED
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme,
    suppressErrorRendering: true,
    secure: SECURE,
    dompurifyConfig: PURIFY,
    maxTextSize: limit.text,
    maxEdges: limit.edges
  }
}

/** 报错信息最多这么长 */
const ERROR_MAX = 120

/** 原文去掉 re 匹配到的部分；at：每个字在最初的原文里是第几个字 */
function cut(s: { text: string; at: number[] }, re: RegExp): { text: string; at: number[] } {
  let text = ''
  const at: number[] = []
  let last = 0
  const keep = (to: number): void => {
    text += s.text.slice(last, to)
    at.push(...s.at.slice(last, to))
  }
  for (const m of s.text.matchAll(re)) {
    keep(m.index)
    last = m.index + m[0].length
  }
  keep(s.text.length)
  return { text, at }
}

/**
 * mermaid 报错说的第 line 行（它数的是自己先清理过的原文：去掉开头的 front matter、%%{init}%%、%% 注释行，再去掉开头的空白，
 * 见 mermaid.min.js 的 preprocessDiagram）是代码块里的第几行。正则和 mermaid 11.16.1 的一样（升级时要重新核对）。
 * 写到最后没写完时 mermaid 说的是最后一行的下一行：算最后一行有字的那一行
 */
export function sourceLine(source: string, line: number): number {
  const text = source.replace(/\r\n?/g, '\n')
  let s = { text, at: Array.from({ length: text.length }, (_, i) => i) }
  s = cut(s, /^([^\S\n\r]*)-{3}\s*[\n\r](.*?)[\n\r]\1-{3}\s*[\n\r]+/gs)
  s = cut(s, /%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi)
  s = cut(s, /^\s*%%(?!{)[^\n]+\n?/gm)
  s = cut(s, /^\s+/g)
  // 清理过的原文里第 line 行的第一个字
  let start = 0
  for (let n = 1; n < line && start >= 0; n++) start = s.text.indexOf('\n', start) + 1 || -1
  const at = start >= 0 && start < s.text.length ? s.at[start] : s.at[s.at.length - 1]
  if (at === undefined) return Math.max(1, line)
  return text.slice(0, at).split('\n').length
}

/**
 * 画不出来的原因，一句话（只当文字显示）。语法错误（Parse error / Lexical error on line N）写第几行（source：代码块里的原文，
 * 换成代码块里的第几行，见 sourceLine）；认不出图的类型时提示第一行写什么；别的取报错的第一行
 */
export function errorLine(err: unknown, source?: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'object' && err && 'message' in err ? String((err as { message: unknown }).message) : String(err)
  const line = /\b(?:Parse|Lexical) error on line (\d+)/i.exec(raw)?.[1]
  if (line) return `Mermaid 语法有误（第 ${Math.max(1, source === undefined ? Number(line) : sourceLine(source, Number(line)))} 行）`
  if (/No diagram type detected/i.test(raw)) return '认不出是哪种图：第一行要写图的类型，比如 graph TD、sequenceDiagram'
  const first = raw.split('\n').find((l) => l.trim())?.trim() ?? ''
  const text = first.length > ERROR_MAX ? `${first.slice(0, ERROR_MAX - 1)}…` : first
  return text ? `Mermaid 画不出来：${text}` : 'Mermaid 画不出来'
}

/** SVG 的 viewBox（"x y 宽 高"）里的宽高，向上取整；没有、不对是 null */
export function viewBoxSize(viewBox: string | null): { width: number; height: number } | null {
  const n = (viewBox ?? '').trim().split(/[\s,]+/).map(Number)
  if (n.length !== 4 || !n.every(Number.isFinite) || n[2] <= 0 || n[3] <= 0) return null
  return { width: Math.ceil(n[2]), height: Math.ceil(n[3]) }
}

/** createRenderer 要的几样（浏览器里见 browserDeps；单元测试里是假的） */
export interface RendererDeps {
  /** 加载 mermaid（只调一次，失败了之后的都算失败） */
  load(): Promise<MermaidEngine>
  /** mermaid 画出的 SVG 写成图片；写不成（不是合法的 XML、没有大小）时抛出 */
  toImage(svg: string): MermaidImage
  /** 每画完一次（成没成）：清掉 mermaid 留在画图的地方的东西 */
  cleanup(): void
  revoke(url: string): void
  /** 这个地址的图还在页面里显示着（不扔） */
  inUse(url: string): boolean
  /** 最多缓存这么多张（默认 150） */
  cacheSize?: number
}

export interface MermaidRenderer {
  /**
   * 画 source（深浅色 theme）。缓存里有就直接给；同一张图正在等着画的，一起等。轮到它时 wanted() 都是 false（编辑器里接着打了字、
   * 这块已经不在了、预览关了）就不画，给 null。untrusted：不受信任的内容，用更严的上限（UNTRUSTED），和自己的内容分开缓存
   */
  render(source: string, theme: MermaidTheme, wanted?: () => boolean, untrusted?: boolean): Promise<MermaidResult | null>
  /** 缓存里的结果（没画过是 undefined）：编辑器重画一块时同步地放回去，不闪 */
  cached(source: string, theme: MermaidTheme, untrusted?: boolean): MermaidResult | undefined
}

const keyOf = (source: string, theme: MermaidTheme, untrusted: boolean): string => `${theme}${untrusted ? ' untrusted' : ''}\n${source}`

/** 让出一次主线程（排着的输入、点击、关闭先处理） */
const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve))

/** 渲染队列和缓存（和 DOM 无关，见 RendererDeps） */
export function createRenderer(deps: RendererDeps): MermaidRenderer {
  const max = deps.cacheSize ?? 150
  const cache = new Map<string, MermaidResult>()
  const waiting = new Map<string, { wanted: (() => boolean)[]; promise: Promise<MermaidResult | null> }>()
  let queue: Promise<unknown> = Promise.resolve()
  let engine: Promise<MermaidEngine> | null = null
  let seq = 0

  const put = (key: string, result: MermaidResult): void => {
    cache.delete(key)
    cache.set(key, result)
    if (cache.size <= max) return
    // 扔掉最久没用的；页面里还显示着的（编辑器里正打着字时的上一张图）先留着
    for (const [k, r] of cache) {
      if (cache.size <= max) break
      if (k === key || (r.image && deps.inUse(r.image.url))) continue
      cache.delete(k)
      if (r.image) deps.revoke(r.image.url)
    }
  }

  const draw = async (source: string, theme: MermaidTheme, untrusted: boolean): Promise<MermaidResult> => {
    const key = keyOf(source, theme, untrusted)
    // 太长的不交给 mermaid（它自己超了上限会画一张写着「太大」的图）
    const limit = untrusted ? UNTRUSTED : TRUSTED
    if (source.length > limit.text) {
      const result = { error: `Mermaid 图太大了，不画（最多 ${limit.text} 个字）` }
      put(key, result)
      return result
    }
    let mermaid: MermaidEngine
    try {
      engine ??= deps.load()
      mermaid = await engine
    } catch (e) {
      console.error('[mermaid] load', e)
      // 加载不了：不进缓存（反正之后的也都画不了）
      return { error: 'Mermaid 没加载出来，图画不了' }
    }
    // initialize 是全局的：每次画之前都设回 strict，前一张图（或者别的什么）改过的都不算
    mermaid.initialize(mermaidConfig(theme, untrusted))
    if (mermaid.mermaidAPI?.getSiteConfig && mermaid.mermaidAPI.getSiteConfig().securityLevel !== 'strict') return { error: 'Mermaid 的安全设置不对，不画' }
    let result: MermaidResult
    try {
      const { svg } = await mermaid.render(`ss-mermaid-${++seq}`, source)
      result = { image: deps.toImage(svg) }
    } catch (e) {
      result = { error: errorLine(e, source) }
    } finally {
      deps.cleanup()
    }
    put(key, result)
    return result
  }

  const cached = (source: string, theme: MermaidTheme, untrusted = false): MermaidResult | undefined => {
    const key = keyOf(source, theme, untrusted)
    const hit = cache.get(key)
    if (hit) put(key, hit)
    return hit
  }

  return {
    cached,
    render(source, theme, wanted = () => true, untrusted = false) {
      const key = keyOf(source, theme, untrusted)
      const hit = cached(source, theme, untrusted)
      if (hit) return Promise.resolve(hit)
      const same = waiting.get(key)
      if (same) {
        same.wanted.push(wanted)
        return same.promise
      }
      const entry = { wanted: [wanted], promise: Promise.resolve<MermaidResult | null>(null) }
      // 轮到它时先让出一次主线程，再看还要不要
      entry.promise = queue.then(breathe).then(() => {
        waiting.delete(key)
        if (!entry.wanted.some((w) => w())) return null
        return cache.get(key) ?? draw(source, theme, untrusted)
      })
      waiting.set(key, entry)
      queue = entry.promise.catch(() => {})
      return entry.promise
    }
  }
}

/** 画图的 frame 的 CSP：只能加载同源的脚本（mermaid 本身），行内样式、写在图里的 data: 图片可以用，别的（外部图片、字体、样式表、子页面、联网）一律不行 */
export const SANDBOX_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 浏览器里画图用的：一个看不见的 about:blank 子 frame（主进程只放行 about:blank 的子 frame，不能用 srcdoc） */
function browserDeps(cdn: string): RendererDeps {
  let frame: HTMLIFrameElement | null = null
  return {
    load: () =>
      new Promise<MermaidEngine>((resolve, reject) => {
        const f = document.createElement('iframe')
        f.title = 'Mermaid'
        f.tabIndex = -1
        f.setAttribute('aria-hidden', 'true')
        // 要排版（mermaid 量字、量框的大小），所以不能 display: none
        f.style.cssText = 'position:fixed;left:-20000px;top:0;width:1600px;height:1200px;border:0;visibility:hidden;pointer-events:none;contain:strict'
        document.body.appendChild(f)
        const doc = f.contentDocument
        if (!doc?.head) return reject(new Error('画图的 frame 建不起来'))
        // 先放 CSP（之后才加载脚本、画图）；about:blank 本来就带着主页面的 CSP，两份都要满足
        const meta = doc.createElement('meta')
        meta.httpEquiv = 'Content-Security-Policy'
        meta.content = SANDBOX_CSP
        doc.head.appendChild(meta)
        const s = doc.createElement('script')
        // 同源的 <script src>（相对主页面的地址：开发时是 Vite 的服务器，打包后、热更新后是 file://…/renderer/）
        s.src = new URL(`${cdn}/dist/js/mermaid/mermaid.min.js`, document.baseURI).href
        s.onerror = () => reject(new Error(`加载 ${s.src} 失败`))
        s.onload = () => {
          const m = (f.contentWindow as unknown as { mermaid?: Partial<MermaidEngine> } | null)?.mermaid
          if (typeof m?.initialize === 'function' && typeof m.render === 'function') resolve(m as MermaidEngine)
          else reject(new Error('mermaid 没有加载出来'))
        }
        doc.head.appendChild(s)
        frame = f
      }),
    toImage(svg) {
      // 按 HTML 解析（mermaid 写出来的是 HTML 序列化的 SVG，<br> 这些不一定是合法的 XML），DOMParser 建的文档不加载任何东西
      const el = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg')
      const size = viewBoxSize(el?.getAttribute('viewBox') ?? null)
      if (!el || el.namespaceURI !== SVG_NS || !size) throw new Error('mermaid 画出来的不是 SVG')
      // 图片里的 SVG 本来就不加载外部地址（画成一个坏了的图标）：标签里写的 <img>、<image> 只留 data: 的
      for (const im of el.querySelectorAll('img, image')) {
        const src = im.getAttribute('src') ?? im.getAttribute('href') ?? im.getAttribute('xlink:href') ?? ''
        if (!/^data:image\//i.test(src.trim())) im.remove()
      }
      // 写死大小（mermaid 写的是 width="100%" + max-width：做成图片时就没有自己的大小了）；背景透明
      el.setAttribute('width', String(size.width))
      el.setAttribute('height', String(size.height))
      el.removeAttribute('style')
      const xml = new XMLSerializer().serializeToString(el)
      if (new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror')) throw new Error('mermaid 画出来的 SVG 写不成图片')
      return { url: URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' })), ...size }
    },
    cleanup() {
      // mermaid 画的时候放进 body 的临时元素（出错时它不拿掉）
      frame?.contentDocument?.body?.replaceChildren()
    },
    revoke: (url) => URL.revokeObjectURL(url),
    inUse: (url) => !!document.querySelector(`img[src="${CSS.escape(url)}"]`)
  }
}

let shared: MermaidRenderer | null = null

/** 整个应用共用的渲染器（第一次用时才建；第一次画图时才加载 mermaid） */
export function mermaidRenderer(): MermaidRenderer {
  shared ??= createRenderer(browserDeps('./vditor'))
  return shared
}
