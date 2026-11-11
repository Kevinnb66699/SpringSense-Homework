// 内置主题（外观壁纸 → 自定义 CSS →「内置主题」）：应用自带的几份 CSS，「套用」换掉自定义 CSS 里的（能撤销）。
// 每份 CSS 是同目录的一个 .css 文件（?raw：原样的字，文件开头的注释写着作者和出处，套用后在编辑器里也看得到）
import { themePreview, type ThemePreview } from '@shared/themes'
import claudeCss from './claude.css?raw'

export interface BuiltinTheme {
  id: string
  name: string
  /** 作者的 GitHub 用户名（显示头像） */
  author: string
  /** 一句话介绍 */
  description: string
  css: string
  preview: ThemePreview
}

const theme = (t: Omit<BuiltinTheme, 'preview'>): BuiltinTheme => ({ ...t, preview: themePreview(t.css) })

export const BUILTIN_THEMES: BuiltinTheme[] = [
  theme({
    id: 'claude',
    name: 'Claude 风格',
    author: 'zMr2010',
    description: '暖白的纸色、陶土橙的强调色，深炭色的导航栏和顶栏，Markdown 用衬线字体。',
    css: claudeCss
  })
]
