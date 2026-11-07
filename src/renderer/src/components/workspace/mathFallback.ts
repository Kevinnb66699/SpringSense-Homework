// KaTeX 渲染不了的公式换成 MathJax 的结果（#37）。KaTeX 照常先把所有公式渲染出来（快，马上就有）；
// 渲染不了的（multline、eqnarray、\unicode……）Vditor 把公式元素标成 .language-math.vditor-reset--error，原文在 data-math
// （node_modules/vditor/src/ts/markdown/mathRender.ts）。出现第一个这样的公式时才加载 Vditor 自带的 MathJax 3.1.2，加载好后只把这些换成 MathJax 的结果。
// KaTeX 渲染好的从不重画：排版不跳，\R、\bm 这些 MathJax 3.1.2 没有的命令照常显示。
// 给自己的内容（编辑器、作业说明、版本历史）和老师的评语用（评语按不受信任的内容：MathJax 的结果里会去请求外部地址的属性去掉）；
// 同学的内容（untrustedMath.ts）只用 KaTeX、不加载 MathJax。
//
// 不用 Vditor 自己的 MathJax（engine: 'MathJax'）：它用同步 XHR 取回脚本、当内联脚本插入，被 CSP（index.html）挡住；
// 设置只在第一次生效，\newcommand 在整个窗口里一直有效；从不 texReset（带 \label 的公式渲染第二次就报错）；报错信息当 HTML 放进页面；每个公式挂右键菜单和 tabindex。
import { mathOptions } from './markdownMath'
import { styleLoads } from './untrustedHtml'

/** Vditor 的 KaTeX 渲染失败的公式 */
const FAILED = '.language-math.vditor-reset--error[data-math]'

/**
 * MathJax 3.1.2 的 TeX 扩展（tex-svg-full.js 里的 AllPackages），去掉了：
 * html（\href、\style、\class、\cssId：往公式里放网址、任意的样式和 id）；action（\toggle、\mathtip：点击、悬停时改公式）；
 * require（\require{…} 加载的扩展在整个窗口里一直有效：换成下面的忽略，和 KaTeX 的兼容宏一样）；
 * noundefined、noerrors（不认识的命令显示成红字、出错时显示原文：看不出 MathJax 也渲染不了，那样还是留着 KaTeX 的报错）
 */
const PACKAGES = ['base', 'ams', 'amscd', 'bbox', 'boldsymbol', 'braket', 'bussproofs', 'cancel', 'color', 'enclose', 'extpfeil', 'mhchem', 'newcommand', 'unicode', 'verb', 'configmacros', 'tagformat', 'textmacros']

/**
 * 公式里定义的东西（\newcommand、\def、\let、\newenvironment、\DeclareMathOperator、\definecolor）MathJax 存在这几处，之后一直有效。
 * 每个公式之前清空（和 KaTeX 一样只在这个公式里有效）：一个文档里的定义不会改掉别的文档、别的公式的显示，同样的原文总是同样的结果（所以能缓存）
 */
const DEFINITION_MAPS = ['new-Command', 'new-Environment', 'new-Delimiter', 'ams-declare-ops']

/** MathJax 3.1.2 解析 TeX 时的一个命令（Macro） */
interface TexMacro {
  symbol: string
  func(parser: { GetNext(): string }, name: string, ...args: unknown[]): unknown
  args: unknown[]
}

/** 用到的 MathJax 3.1.2 的几样 */
interface MathJaxApi {
  startup?: { promise?: Promise<unknown>; input?: { parseOptions?: { handlers?: { retrieve(name: string): unknown }; packageData?: Map<string, unknown> } }[] }
  tex2svg?(tex: string, opts: { display: boolean }): Element
  texReset?(): void
}

/**
 * MathJax 的 SVG 用 ex 定大小（跟着外面文字的 x 高度走，各个系统的字体不一样高）：换成 em（MathJax 字体的 x 高度是 0.442em），
 * 外面一层再放大到 1.21em（markdown.module.css），就和 KaTeX 的公式（正文的 1.21 倍）一样大
 */
const X_HEIGHT = 0.442
const exToEm = (v: string): string => v.replace(/(-?\d*\.?\d+)ex\b/g, (_, n: string) => `${+(Number(n) * X_HEIGHT).toFixed(3)}em`)
function sizeInEm(out: Element): void {
  for (const el of [out, ...out.querySelectorAll('svg')])
    for (const name of ['width', 'height', 'style']) {
      const v = el.getAttribute(name)
      if (v?.includes('ex')) el.setAttribute(name, exToEm(v))
    }
}

/** 渲染一个公式：MathJax 的结果（mjx-container），MathJax 也渲染不了时为 null */
type Render = (tex: string, display: boolean) => Element | null

// globalThis 就是 window（单元测试在 Node 里导入组件时没有 window）
const win = globalThis as unknown as { MathJax?: unknown; katex?: { renderToString(tex: string, opts: object): string } }

/** 加载好的 MathJax（没加载、加载失败时为 null） */
let ready: Render | null = null
let loading: Promise<Render | null> | null = null
/** 加载有结果了（加载好了，或者失败了） */
let settled = false

/** 同样的原文就是同样的结果（定义每次清空）：编辑器每次输入都重画这一块，用缓存的；最多记这么多个 */
const CACHE_SIZE = 200
const cache = new Map<string, Element | null>()

function loadMathJax(cdn: string): Promise<Render | null> {
  loading ??= new Promise<Render | null>((resolve, reject) => {
    // 已经有别的 MathJax（设置不是这里的）：不用
    if (win.MathJax) return resolve(null)
    const dir = `${cdn}/dist/js/mathjax`
    // 要在加载脚本之前设置。不排版整个页面；没有右键菜单（也就没有 tabindex）；SVG 里不共用字形（没有 id、<use>）
    win.MathJax = {
      loader: { paths: { mathjax: dir } },
      startup: { typeset: false },
      options: { enableMenu: false },
      tex: {
        packages: PACKAGES,
        macros: { require: ['', 1] },
        // multline 按内容宽（默认是容器宽度的 85%，不知道框多宽、宽过了框）
        multlineWidth: 'auto',
        // 出错时抛出来（默认是画一个报错的公式）：留着 KaTeX 的报错
        formatError: (_jax: unknown, err: unknown) => {
          throw err
        }
      },
      svg: { fontCache: 'none' }
    }
    // 同源的 <script src>：CSP 允许（'self'），不是内联脚本，也不用 eval
    const s = document.createElement('script')
    s.src = `${dir}/tex-svg-full.js`
    s.async = true
    s.onerror = () => reject(new Error(`加载 ${s.src} 失败`))
    s.onload = () => resolve(((win.MathJax as MathJaxApi).startup?.promise ?? Promise.reject(new Error('MathJax 没有启动'))).then(() => engine(win.MathJax as MathJaxApi)))
    document.head.appendChild(s)
  })
    .catch((err) => {
      console.error('[math] mathjax', err)
      return null
    })
    .then((render) => {
      settled = true
      return (ready = render)
    })
  return loading
}

/**
 * root 里有公式在等 MathJax（正在加载，加载好后才换上，换上时公式多半会变高）：还原读到哪时要等它（readingPosition.ts 的 settleScroll，和等图片载入一样）
 */
export function mathFallbackPending(root: ParentNode): boolean {
  return !!loading && !settled && !!root.querySelector(FAILED)
}

function engine(mj: MathJaxApi): Render | null {
  const options = mj.startup?.input?.[0]?.parseOptions
  // 解析时用的那几张表（MapHandler.getMap 按名字找到的不一定是这几张）
  const maps = DEFINITION_MAPS.map((name) => (options?.handlers?.retrieve(name) as { map?: unknown } | null)?.map)
  const colors = (options?.packageData?.get('color') as { model?: { userColors?: unknown } } | undefined)?.model?.userColors
  const unicode = (options?.handlers?.retrieve('unicode') as { map?: unknown } | null)?.map
  const macro = unicode instanceof Map ? (unicode.get('unicode') as TexMacro | undefined) : undefined
  // 找不到存定义的地方、\unicode（不是这个版本的 MathJax）：定义会串到别的公式、文档里，不用它
  if (!mj.tex2svg || !mj.texReset || !maps.every((m) => m instanceof Map) || !(colors instanceof Map) || !(unicode instanceof Map) || !macro?.func) {
    console.error('[math] mathjax: 找不到存定义的地方，不用 MathJax')
    return null
  }
  // \unicode[字体]{…}、\unicode[高,深]{…}：MathJax 按字符记下字体和高深（unicode 扩展里的 UnicodeCache，拿不到也清不掉），
  // 之后别的公式、文档里同一个字符的 \unicode{…} 也用它。不支持带 [] 的写法，留着 KaTeX 的报错（解析到这个命令时看，\let、\def 换了名字的也一样）
  const Macro = macro.constructor as new (symbol: string, func: TexMacro['func'], args: unknown[]) => TexMacro
  unicode.set(
    'unicode',
    new Macro(
      macro.symbol,
      (parser, name, ...args) => {
        if (parser.GetNext() === '[') throw new Error('不支持 \\unicode[…]')
        return macro.func(parser, name, ...args)
      },
      macro.args
    )
  )
  const api = mj as Required<Pick<MathJaxApi, 'tex2svg' | 'texReset'>>
  return (tex, display) => {
    try {
      for (const m of maps) (m as Map<unknown, unknown>).clear()
      colors.clear()
      // 编号、\label 从头算：同一个带 \label 的公式再渲染一次不报「Label multiply defined」
      api.texReset()
      const out = api.tex2svg(tex, { display })
      sizeInEm(out)
      return out
    } catch {
      return null
    }
  }
}

/** MathJax 的结果，有缓存（每次给一份新的）；MathJax 也渲染不了时为 null */
function rendered(render: Render, tex: string, display: boolean): Element | null {
  const key = (display ? '$$' : '$') + tex
  let out = cache.get(key)
  if (out === undefined) {
    out = render(tex, display)
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value as string)
  } else cache.delete(key)
  cache.set(key, out)
  return out && (out.cloneNode(true) as Element)
}

/**
 * KaTeX 的报错信息只当文字显示：Vditor 用 innerHTML 放进去，报错里带着公式原文，原文里的 <…> 会变成元素。
 * 重新让 KaTeX 报一次错拿到原来的文字（KaTeX 已经加载）
 */
function errorAsText(el: HTMLElement, tex: string): void {
  if (!el.childElementCount) return
  let message = el.textContent ?? ''
  try {
    win.katex?.renderToString(tex, { displayMode: el.tagName === 'DIV', output: 'html', macros: mathOptions().macros, throwOnError: true })
  } catch (e) {
    if (e instanceof Error) message = e.message
  }
  el.textContent = message
}

/**
 * 老师的评语（不受信任的内容）：去掉 MathJax 结果里放进页面就会去请求外部地址的属性（见 untrustedHtml.ts）。
 * \bbox[…]、\mmlToken 能写 style（background-image:url(…)、cursor:url(…)），\color{url(…)} 原样写进 fill、stroke，\mmlToken 还能写 href
 */
function dropLoads(out: Element): void {
  for (const el of [out, ...out.querySelectorAll('*')])
    for (const { name, value } of [...el.attributes]) if (/href$/i.test(name) || styleLoads(value)) el.removeAttribute(name)
}

export interface FallbackClasses {
  /** 包着 MathJax 结果的那一层（块级公式是 div，行内是 span） */
  box: string
  /** 等 MathJax 加载完才换上的：淡入（加载好以后再出现的公式直接换上，没有先显示报错，不用淡入） */
  fadeIn: string
}

/**
 * 盯着 root 里 KaTeX 渲染失败的公式，换成 MathJax 的结果；返回停止的函数。
 * 只改公式预览里的 DOM（公式元素的内容、去掉报错的 class，data-math 照旧）：编辑器保存的 Markdown、光标、撤销都不受影响
 * （Lute 转 Markdown 时不看预览；Vditor 记撤销时把预览换回 data-math 里的原文）。
 * 编辑器每次输入都把改了的块整个换成新的元素、重新用 KaTeX 渲染：新元素再换一次（有缓存，和 KaTeX 在同一轮里换掉，不闪），
 * 已经换掉、不在页面里了、原文变了的元素不再动它。untrusted：老师的评语，MathJax 的结果去掉会请求外部地址的属性再放进页面
 */
export function watchMathFallback(root: HTMLElement, cdn: string, classes: FallbackClasses, untrusted = false): () => void {
  let stopped = false
  /** 处理过的公式元素和当时的原文 */
  const seen = new WeakMap<Element, string>()
  /** 等 MathJax 加载时攒着的 */
  let waiting: HTMLElement[] = []

  const swap = (render: Render, el: HTMLElement, fade: boolean): void => {
    const tex = seen.get(el)
    if (stopped || tex === undefined || !root.contains(el) || el.getAttribute('data-math') !== tex || !el.classList.contains('vditor-reset--error')) return
    const display = el.tagName === 'DIV'
    const out = rendered(render, tex, display)
    // MathJax 也渲染不了：留着 KaTeX 的报错
    if (!out) return
    if (untrusted) dropLoads(out)
    const box = document.createElement(display ? 'div' : 'span')
    box.className = fade ? `${classes.box} ${classes.fadeIn}` : classes.box
    if (fade) {
      // 只淡入一次：放完（减少动态效果时时长是 0，也算放完）、被打断（标签切走了，藏了起来）就去掉，切回这个标签时不再重放
      const faded = (): void => box.classList.remove(classes.fadeIn)
      box.addEventListener('animationend', faded, { once: true })
      box.addEventListener('animationcancel', faded, { once: true })
    }
    box.append(out)
    el.classList.remove('vditor-reset--error')
    el.replaceChildren(box)
  }

  const scan = (): void => {
    if (stopped) return
    const found: HTMLElement[] = []
    for (const el of root.querySelectorAll<HTMLElement>(FAILED)) {
      const tex = el.getAttribute('data-math') ?? ''
      if (seen.get(el) === tex) continue
      seen.set(el, tex)
      errorAsText(el, tex)
      found.push(el)
    }
    if (!found.length) return
    if (ready) {
      const render = ready
      for (const el of found) swap(render, el, false)
      return
    }
    waiting.push(...found)
    void loadMathJax(cdn).then((render) => {
      const list = waiting
      waiting = []
      if (render) for (const el of list) swap(render, el, true)
    })
  }

  const observer = new MutationObserver(scan)
  observer.observe(root, { childList: true, subtree: true })
  scan()
  return () => {
    stopped = true
    observer.disconnect()
    waiting = []
  }
}
