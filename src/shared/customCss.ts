// 自定义 CSS（外观壁纸 → 自定义 CSS，issue #43）：主进程（存文件、导入）和渲染进程（编辑器、生效）共用的约定。
// 只是 CSS，不能运行脚本；渲染层的 CSP（src/renderer/index.html）照样挡住网上的样式表（@import）和字体。

/** 最多 200 KB（按 UTF-8 算的字节数，和存成文件的大小一样） */
export const CUSTOM_CSS_MAX_BYTES = 200 * 1024

/** 主进程给的自定义 CSS */
export interface CustomCssState {
  css: string
  /** 「启用自定义 CSS」开关（没设过时是开着的） */
  enabled: boolean
  /** 这次启动时按住了 ⌥：这一次不加载自定义 CSS（写坏了把界面弄得看不清时的退路） */
  skipped: boolean
}

export function customCssBytes(css: string): number {
  return new TextEncoder().encode(css).length
}

/** 显示用的大小：1 位小数的 KB，往上取（不是空的就至少 0.1 KB，超了一点也看得出来） */
export function formatKb(bytes: number): string {
  return `${(Math.ceil((bytes * 10) / 1024) / 10).toFixed(1)} KB`
}

/** 太大时的说明；没超过时是 null */
export function customCssSizeError(css: string): string | null {
  const bytes = customCssBytes(css)
  return bytes > CUSTOM_CSS_MAX_BYTES ? `自定义 CSS 太大了：最多 ${CUSTOM_CSS_MAX_BYTES / 1024} KB，现在 ${formatKb(bytes)}。删掉一些再试。` : null
}
