// 同学写的 Markdown 里的公式（只读预览 untrusted）：KaTeX 的报错信息带着公式原文，不能当 HTML 放进页面。
// 用应用里同一个 Lute 和 KaTeX（Vditor 自带）：Lute 渲染出公式元素，renderMathSafely 渲染公式，看最后放进 innerHTML 的是什么。
import { beforeAll, describe, expect, it } from 'vitest'
import { mathOptions } from '../../src/renderer/src/components/workspace/markdownMath'
import { renderMathSafely, type Katex } from '../../src/renderer/src/components/workspace/untrustedMath'

// lute.min.js 不是模块：执行后挂到 globalThis.Lute 上（路径写成变量，不让类型检查去找它的声明）
const LUTE_PATH = '../../node_modules/vditor/dist/js/lute/lute.min.js'
const KATEX_PATH = '../../node_modules/vditor/dist/js/katex/katex.min.js'
let lute: { Md2HTML(md: string): string }
let katex: Katex & { renderToString(tex: string, opts: object): string }

beforeAll(async () => {
  await import(/* @vite-ignore */ LUTE_PATH)
  const engine = (globalThis as unknown as { Lute: { New(): typeof lute & Record<string, (v: boolean) => void> } }).Lute.New()
  engine.SetInlineMathAllowDigitAfterOpenMarker(mathOptions().inlineDigit)
  engine.SetVditorCodeBlockPreview(false)
  engine.SetSanitize(true)
  lute = engine
  katex = ((await import(/* @vite-ignore */ KATEX_PATH)) as { default: typeof katex }).default
})

const unescape = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/** 公式元素里 renderMathSafely 用到的几样；textContent 和 innerHTML 分开记，看放进页面的 HTML 是什么 */
class FakeMath {
  innerHTML = ''
  className = 'language-math'
  data: string | null = null
  constructor(
    readonly tagName: string,
    public textContent: string
  ) {}
  setAttribute(name: string, value: string): void {
    if (name === 'data-math') this.data = value
  }
}

/** 预览里一段同学的 Markdown：Lute 渲染出的公式元素（textContent 是反转义后的原文，和浏览器里一样），再渲染公式（marked：老师的评语） */
function preview(markdown: string, marked = false): FakeMath[] {
  const els = [...lute.Md2HTML(markdown).matchAll(/<(span|div) class="language-math">([\s\S]*?)<\/\1>/g)].map((m) => new FakeMath(m[1].toUpperCase(), unescape(m[2])))
  renderMathSafely({ querySelectorAll: () => els } as unknown as ParentNode, katex, mathOptions().macros, marked)
  return els
}

/** HTML 里会被解析成元素的标签名 */
const tags = (html: string): string[] => [...html.matchAll(/<([a-z][^\s/>]*)/gi)].map((m) => m[1].toLowerCase())

const IMG = '\\color{<img src=https://x.example/a.png>}y'

describe('同学 Markdown 里的公式', () => {
  it('KaTeX 的报错信息里原样带着公式原文（Vditor.mathRender 把它当 HTML 放进页面）', () => {
    expect(() => katex.renderToString(IMG, { displayMode: false, output: 'html', macros: {} })).toThrow('<img src=https://x.example/a.png>')
  })

  it('$\\color{<img …>}y$：只有一个红字说明，原文转义成文字，没有 <img>', () => {
    const [m] = preview(`Hi $${IMG}$ there`)
    expect(m.data).toBe(IMG)
    expect(tags(m.innerHTML)).toEqual(['span'])
    expect(m.innerHTML).toContain('class="katex-error"')
    expect(m.innerHTML).toContain('\\color{&lt;img src=https://x.example/a.png&gt;}y')
  })

  it('$$ 块里的 <style>：同样只是文字', () => {
    const [m] = preview('$$\n\\colorbox{<style>*{background:url(https://x.example/s)}</style>}{y}\n$$\n')
    expect(m.tagName).toBe('DIV')
    expect(tags(m.innerHTML)).toEqual(['span'])
    expect(m.innerHTML).toContain('&lt;style&gt;')
  })

  it('KaTeX 仍会抛出的其它异常：只把原文当文字显示，错误信息不进 innerHTML', () => {
    const tex = '\\begin{<img src=https://x.example/a.png>}x\\end{a}'
    expect(() => katex.renderToString(tex, { displayMode: false, output: 'html', macros: {}, throwOnError: false })).toThrow()
    const [m] = preview(`$${tex}$`)
    expect(m.innerHTML).toBe('')
    expect(m.textContent).toBe(tex)
    expect(m.className).toBe('language-math vditor-reset--error')
  })

  it('写对的公式和 Vditor 渲染的一模一样', () => {
    const [inline, block] = preview('$v = 480\\text{ km/h}$\n\n$$\n\\frac{a}{b}\n$$\n')
    expect(inline.innerHTML).toBe(katex.renderToString('v = 480\\text{ km/h}', { displayMode: false, output: 'html', macros: {} }))
    expect(block.innerHTML).toBe(katex.renderToString('\\frac{a}{b}', { displayMode: true, output: 'html', macros: {} }))
  })

  it('MathJax 的写法（\\mbox、\\displaylines，#37）：同学的内容里也用 KaTeX 正常显示，不是红字', () => {
    const els = preview('速度 $3\\mbox{ m/s}$\n\n$$\n\\displaylines{a=b\\\\c=d}\n$$\n')
    expect(els).toHaveLength(2)
    for (const m of els) {
      expect(m.className).toBe('language-math')
      expect(m.innerHTML).toContain('class="katex')
      expect(m.innerHTML).not.toContain('katex-error')
    }
  })
})

// 老师的评语（marked）：KaTeX 渲染不了的和 Vditor 一样标出来（之后换成 MathJax 的结果，mathFallback.ts），报错信息只当文字
describe('老师评语里的公式（KaTeX 渲染不了的标出来）', () => {
  it('KaTeX 渲染不了的：标成 .vditor-reset--error，原文在 data-math，显示 KaTeX 的报错（只是文字，带着的 <img> 不是元素）', () => {
    const [m] = preview(`Hi $${IMG}$ there`, true)
    expect(m.className).toBe('language-math vditor-reset--error')
    expect(m.data).toBe(IMG)
    expect(m.innerHTML).toBe('')
    expect(m.textContent).toContain("Invalid color: '<img src=https://x.example/a.png>'")
    const [block] = preview('$$\n\\begin{multline}a\\\\b\\end{multline}\n$$\n', true)
    expect(block).toMatchObject({ tagName: 'DIV', className: 'language-math vditor-reset--error', innerHTML: '' })
    expect(block.textContent).toContain('KaTeX parse error: No such environment: multline')
  })

  it('不认识的命令也标出来（不是只把它画成红字）；渲染得了的和同学的内容里一样', () => {
    const [unknown, ok] = preview('$\\unicode{x263A}$ 和 $3\\mbox{ m/s}$', true)
    expect(unknown.className).toBe('language-math vditor-reset--error')
    expect(unknown.textContent).toContain('Undefined control sequence')
    expect(ok.className).toBe('language-math')
    expect(ok.innerHTML).toBe(preview('$3\\mbox{ m/s}$')[0].innerHTML)
  })
})
