// 同学写的 Markdown 里的公式：不交给 Vditor.mathRender，自己用同一个 KaTeX 渲染。
// Vditor 在 KaTeX 报错时把错误信息原样放进 innerHTML（mathElement.innerHTML = e.message），而错误信息里带着公式原文：
// 同学写 $\color{<img src=https://…>}x$，KaTeX 报 Invalid color: '<img …>'，页面里就多出一张会请求外部地址的图片（或一段 <style>）。
// untrustedHtml.ts 在渲染公式之前运行，拦不住这些。这里用 throwOnError: false（公式写错时 KaTeX 把原文转义后显示成红字），
// KaTeX 仍会抛出的其它异常只把原文当文字显示：错误信息从不放进 innerHTML。
import { mathOptions } from './markdownMath'

export interface Katex {
  renderToString(tex: string, opts: { displayMode: boolean; output: 'html'; macros: object; throwOnError: boolean }): string
}

/**
 * 把 root 里的公式渲染出来；和 Vditor.mathRender 的写法一样（同样的参数和 data-math），只是出错时不把报错信息当 HTML。
 * marked：公式写错时和 Vditor 一样标成 .vditor-reset--error、显示报错信息（只当文字），好换成 MathJax 的结果（mathFallback.ts，老师的评语）；
 * 不然 KaTeX 把原文转义后显示成红字（同学的内容）
 */
export function renderMathSafely(root: ParentNode, katex: Katex, macros: object, marked = false): void {
  for (const m of root.querySelectorAll<HTMLElement>('.language-math')) {
    // 和 Vditor 一样：不换行空格当普通空格
    const tex = (m.textContent ?? '').replace(/ /g, ' ')
    m.setAttribute('data-math', tex)
    try {
      m.innerHTML = katex.renderToString(tex, { displayMode: m.tagName === 'DIV', output: 'html', macros, throwOnError: marked })
    } catch (e) {
      m.textContent = marked && e instanceof Error ? e.message : tex
      m.className = 'language-math vditor-reset--error'
    }
  }
}

// 和 Vditor.mathRender 用同样的文件和元素 id：两边谁先加载了，另一边直接用
const KATEX_VERSION = '0.16.9'

function addScript(src: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // 带这个 id 的脚本已经加载完（Vditor 也是加载完才给 id）
    if (document.getElementById(id)) return resolve()
    const s = document.createElement('script')
    s.src = src
    s.async = true
    s.onerror = () => reject(new Error(`加载 ${src} 失败`))
    s.onload = () => {
      if (document.getElementById(id)) s.remove()
      else s.id = id
      resolve()
    }
    document.head.appendChild(s)
  })
}

async function loadKatex(cdn: string): Promise<Katex> {
  const dir = `${cdn}/dist/js/katex`
  if (!document.getElementById('vditorKatexStyle')) {
    const link = document.createElement('link')
    link.id = 'vditorKatexStyle'
    link.rel = 'stylesheet'
    link.href = `${dir}/katex.min.css?v=${KATEX_VERSION}`
    document.head.appendChild(link)
  }
  await addScript(`${dir}/katex.min.js?v=${KATEX_VERSION}`, 'vditorKatexScript')
  // 化学式 \ce{…}，Vditor 也加载
  await addScript(`${dir}/mhchem.min.js?v=${KATEX_VERSION}`, 'vditorKatexChemScript')
  return (window as unknown as { katex: Katex }).katex
}

/** 同学内容里的公式：有公式才加载 KaTeX；alive() 为 false（预览已经换了内容）时不再动它；marked 见 renderMathSafely */
export function untrustedMathRender(root: HTMLElement, cdn: string, alive: () => boolean, marked = false): void {
  if (!root.querySelector('.language-math')) return
  // 每个文档一份新的 macros（见 markdownMath.ts）
  const { macros } = mathOptions()
  loadKatex(cdn)
    .then((katex) => {
      if (alive()) renderMathSafely(root, katex, macros, marked)
    })
    .catch((err) => console.error('[preview] katex', err))
}
