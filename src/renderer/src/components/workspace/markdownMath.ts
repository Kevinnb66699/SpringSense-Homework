/** KaTeX 展开宏时给函数形式的宏用的几样 */
interface MacroContext {
  consumeArgs(n: number): unknown
  future(): { text: string }
  popToken(): unknown
}

/** 吃掉后面的一个参数，什么也不显示 */
const gobble = (ctx: MacroContext): string => {
  ctx.consumeArgs(1)
  return ''
}

/**
 * MathJax（Obsidian、Typora 用它）的写法，KaTeX 本来不认（#37）：改写成 KaTeX 已有的命令，同学的内容（untrustedMath.ts）也用得上，不产生网址。
 * \mbox{…} 是 \text{…}；\displaylines{…} 是居中的多行（gathered）；\require{…} 是 MathJax 加载扩展用的，KaTeX 自带 cancel、color、mhchem，忽略；
 * \label{…} 不显示（KaTeX 没有 \ref）；\DeclareMathOperator{\sgn}{sgn}（带 * 的上下标放在正上下方）用 \gdef 定义，这个文档里后面的公式也能用
 */
const COMPAT_MACROS: Record<string, unknown> = {
  '\\mbox': '\\text{#1}',
  '\\displaylines': '\\begin{gathered}#1\\end{gathered}',
  '\\require': gobble,
  '\\label': gobble,
  '\\DeclareMathOperator': (ctx: MacroContext): string => {
    const star = ctx.future().text === '*'
    if (star) ctx.popToken()
    return `\\gdef#1{\\operatorname${star ? '*' : ''}{#2}}`
  }
}

/**
 * 公式设置：编辑器（MarkdownEditor）和只读预览（MarkdownPreview）共用这一份，两边对 $ 的理解不会不一样。
 * inlineDigit：$ 后面紧跟数字也能开始行内公式（$0.107\text{ m/s}^2$），和 Obsidian、Typora 一样；
 * 关掉时这个 $ 被当成普通文字，后面的 $ 全都配错对，整段文字变成公式、公式露出原文。
 * 代价：同一段里写了两个钱数（$5 和 $10）会被当成一个公式，要写成 \$5。
 * 每次用都给一份新的：KaTeX 把公式里 \gdef 定义的命令写进 macros，几个文档共用一个 macros 时，一个文档（如同学的）里的定义会改掉别的文档里的公式
 */
export function mathOptions(): { engine: 'KaTeX'; inlineDigit: boolean; macros: Record<string, unknown> } {
  return { engine: 'KaTeX', inlineDigit: true, macros: { ...COMPAT_MACROS } }
}
