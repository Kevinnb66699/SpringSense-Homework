/**
 * 公式设置：编辑器（MarkdownEditor）和只读预览（MarkdownPreview）共用这一份，两边对 $ 的理解不会不一样。
 * inlineDigit：$ 后面紧跟数字也能开始行内公式（$0.107\text{ m/s}^2$），和 Obsidian、Typora 一样；
 * 关掉时这个 $ 被当成普通文字，后面的 $ 全都配错对，整段文字变成公式、公式露出原文。
 * 代价：同一段里写了两个钱数（$5 和 $10）会被当成一个公式，要写成 \$5。
 * 每次用都给一份新的：KaTeX 把公式里 \gdef 定义的命令写进 macros，几个文档共用一个 macros 时，一个文档（如同学的）里的定义会改掉别的文档里的公式
 */
export function mathOptions(): { engine: 'KaTeX'; inlineDigit: boolean; macros: Record<string, unknown> } {
  return { engine: 'KaTeX', inlineDigit: true, macros: {} }
}
