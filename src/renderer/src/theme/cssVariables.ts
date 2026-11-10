// 外观壁纸 → 自定义 CSS：可以改的主题变量（tokens.css 的 --ss-* 全部，加上玻璃的变量）和点一下插进编辑器的字。
// 纯数据和纯函数；tests/ui/customCss.test.ts 核对这里和 tokens.css、wallpaper.css、ThemeRoot.tsx 对得上

export interface CssVariable {
  name: string
  /** 一句中文说明 */
  desc: string
}

export interface CssVariableGroup {
  title: string
  vars: CssVariable[]
}

const v = (name: string, desc: string): CssVariable => ({ name: `--${name}`, desc })

/** 课程色：tokens.css 的 --ss-course-<键>（实心）/ -tint（浅底）/ -text（文字） */
const COURSES: [key: string, label: string][] = [
  ['math1', '数学 I'],
  ['phy1', '物理 I'],
  ['csf', '2026-CSF'],
  ['ail', '2026-AIL'],
  ['aim', '2026-AIM'],
  ...[1, 2, 3, 4, 5, 6].map((n): [string, string] => [`extra${n}`, `其他课程 ${n}`])
]

/** 玻璃分区：和「玻璃效果」里「调整区域」一样的名字；liquid = 能选液态材质的 */
const GLASS_REGIONS: [key: string, label: string, liquid: boolean][] = [
  ['rail', '导航栏', true],
  ['header', '顶栏', true],
  ['content', '页面底板', false],
  ['cards', '卡片与设置面板', true],
  ['editor', '编辑器', false]
]

function glassVars([key, label, liquid]: (typeof GLASS_REGIONS)[number]): CssVariable[] {
  return [
    v(`glass-${key}-bg`, `${label}玻璃的底色（磨砂）`),
    // 页面底板不模糊时整个 backdrop-filter 是 none（见 ThemeRoot）：它的模糊是一个完整的滤镜
    key === 'content' ? v('glass-content-filter', '页面底板的背景滤镜，如 blur(6px)；none = 不模糊') : v(`glass-${key}-blur`, `${label}玻璃的背景模糊（磨砂）`),
    v(`glass-${key}-border`, `${label}玻璃的边框颜色`),
    v(`glass-${key}-radius`, `${label}玻璃的圆角`),
    ...(liquid
      ? [
          v(`glass-${key}-liquid-bg`, `${label}液态玻璃的底色`),
          // 后面的壁纸和应用的深浅相反时，这块玻璃自动换成另一套（wallpaper.css 的 data-glass-tone）用的底色
          v(`glass-${key}-liquid-bg-light`, `${label}液态玻璃自动换成浅色时的底色`),
          v(`glass-${key}-liquid-bg-dark`, `${label}液态玻璃自动换成深色时的底色`),
          v(`glass-${key}-liquid-blur`, `${label}液态玻璃透镜后面的模糊`),
          // 鼠标停在液态的导航栏上时加深的底色（wallpaper.css 只给导航栏用）
          ...(key === 'rail'
            ? [
                v('glass-rail-liquid-bg-hover', '鼠标停在导航栏上时液态玻璃加深的底色'),
                v('glass-rail-liquid-bg-light-hover', '鼠标停在导航栏上、自动换成浅色时加深的底色'),
                v('glass-rail-liquid-bg-dark-hover', '鼠标停在导航栏上、自动换成深色时加深的底色')
              ]
            : [])
        ]
      : [])
  ]
}

export const CSS_VARIABLE_GROUPS: CssVariableGroup[] = [
  { title: '字体', vars: [v('ss-font', '界面字体'), v('ss-font-mono', '代码字体（代码编辑器、行内代码）')] },
  {
    title: '底色与面',
    vars: [
      v('ss-paper', '窗口、页面的底色'),
      v('ss-rail', '左边导航栏的底色'),
      v('ss-rail-border', '导航栏右边的分隔线'),
      v('ss-surface', '卡片、面板、编辑器的底色'),
      v('ss-surface-sunken', '凹下去的底色（编辑器当前行等）'),
      v('ss-surface-muted', '浅一点的底色（面板的标题栏等）'),
      v('ss-segment-track', '分段切换按钮的底槽')
    ]
  },
  {
    title: '线',
    vars: [
      v('ss-border', '边框'),
      v('ss-border-strong', '深一点的边框'),
      v('ss-border-hover', '鼠标停在上面时的边框'),
      v('ss-border-dashed', '虚线框'),
      v('ss-divider', '分隔线'),
      v('ss-divider-soft', '浅的分隔线')
    ]
  },
  {
    title: '文字',
    vars: [
      v('ss-text', '正文'),
      v('ss-text-2', '次要的字'),
      v('ss-text-3', '说明文字'),
      v('ss-text-4', '更淡的字（行号、占位）'),
      v('ss-text-disabled', '不能点的字')
    ]
  },
  {
    title: '主色',
    vars: [
      v('ss-primary', '主色：自带组件的按钮、选中、光标'),
      v('ss-primary-text', '主色的字、链接'),
      v('ss-primary-strong', '深一点的主色（按下去）'),
      v('ss-primary-tint', '主色浅底（选中的文字）'),
      v('ss-primary-soft', '更浅的主色底'),
      v('ss-selected', '选中的一行的底色'),
      v('ss-on-primary', '主色上的字'),
      v('ss-on-solid', '实心色块上的字'),
      v('ss-disabled-solid', '不能点的实心按钮')
    ]
  },
  {
    title: '状态色',
    vars: [
      v('ss-success', '成功：字'),
      v('ss-success-icon', '成功：图标、圆点'),
      v('ss-success-tint', '成功：浅底'),
      v('ss-success-border', '成功：浅底的描边'),
      v('ss-success-strong', '成功：深色'),
      v('ss-warning', '警告：字'),
      v('ss-warning-icon', '警告：图标、圆点'),
      v('ss-warning-tint', '警告：浅底'),
      v('ss-warning-border', '警告：浅底的描边'),
      v('ss-warning-strong', '警告：深色'),
      v('ss-danger', '危险、出错：字'),
      v('ss-danger-icon', '危险：图标、圆点'),
      v('ss-danger-tint', '危险：浅底'),
      v('ss-danger-border', '危险：浅底的描边'),
      v('ss-danger-solid', '危险：实心按钮'),
      v('ss-danger-strong', '危险：深色'),
      v('ss-danger-outline', '危险按钮的描边'),
      v('ss-neutral', '中性状态：字'),
      v('ss-neutral-tint', '中性状态：浅底'),
      v('ss-neutral-dot', '中性状态：圆点')
    ]
  },
  {
    title: '交互',
    vars: [
      v('ss-hover', '鼠标停在上面时的底色'),
      v('ss-hover-soft', '浅一点的悬停底色'),
      v('ss-tree-hover', '文件栏里悬停的一行'),
      v('ss-focus-ring', '键盘焦点框（box-shadow）'),
      v('ss-focus-halo', '输入框焦点的光晕（box-shadow）')
    ]
  },
  {
    title: '截止时间',
    vars: [
      v('ss-due-normal-bg', '截止时间色块：还早'),
      v('ss-due-soon-bg', '截止时间色块：快到了'),
      v('ss-due-urgent-bg', '截止时间色块：很急'),
      v('ss-due-urgent-border', '很急的色块的描边'),
      v('ss-due-overdue-bg', '截止时间色块：已过期'),
      v('ss-due-meta', '色块里的小字'),
      v('ss-card-urgent-border', '很急的作业卡片的边框')
    ]
  },
  { title: '备忘录', vars: [v('ss-memo-check', '完成了的勾（实心）'), v('ss-memo-check-mark', '勾上的对勾')] },
  {
    title: '阴影、圆角和动画',
    vars: [
      v('ss-shadow-card', '卡片的阴影'),
      v('ss-shadow-card-hover', '鼠标停在卡片上时的阴影'),
      v('ss-shadow-pop', '弹层、轻提示的阴影'),
      v('ss-shadow-dialog', '对话框的阴影'),
      v('ss-shadow-primary', '主色按钮的阴影'),
      v('ss-scrim', '引导时盖住界面的半透明底'),
      v('ss-radius-card', '卡片的圆角'),
      v('ss-radius-control', '按钮、输入框的圆角'),
      v('ss-radius-tag', '标签的圆角'),
      v('ss-motion-fast', '短动画的时长（悬停）；减少动态效果时是 0'),
      v('ss-motion', '动画的时长（展开、收起、出现）；减少动态效果时是 0'),
      v('ss-ease', '动画的缓动')
    ]
  },
  {
    title: '文件图标',
    vars: [
      v('ss-file-md', 'Markdown 文件'),
      v('ss-file-table', '表格文件'),
      v('ss-file-image', '图片'),
      v('ss-file-code', '代码文件'),
      v('ss-file-pdf', 'PDF'),
      v('ss-file-media', '音频、视频'),
      v('ss-file-other', '其他文件'),
      v('ss-file-folder', '文件夹'),
      v('ss-file-muted', '灰掉的文件图标'),
      v('ss-chevron', '展开、收起的小箭头')
    ]
  },
  {
    title: '其他',
    vars: [
      v('ss-timeline-line', '提交记录时间线的竖线'),
      v('ss-avatar-bg', '头像的底色'),
      v('ss-avatar-text', '头像上的字'),
      v('ss-skeleton-from', '加载中骨架的颜色（起）'),
      v('ss-skeleton-to', '加载中骨架的颜色（止）')
    ]
  },
  {
    title: '课程色',
    vars: COURSES.flatMap(([key, label]) => [
      v(`ss-course-${key}`, `${label}：实心色`),
      v(`ss-course-${key}-tint`, `${label}：浅底`),
      v(`ss-course-${key}-text`, `${label}：字`)
    ])
  },
  {
    title: '玻璃（开着背景壁纸时）',
    vars: [...GLASS_REGIONS.flatMap(glassVars), v('liquid-gap', '液态玻璃时导航栏、顶栏、页面底板之间的间距')]
  }
]

export const CSS_VARIABLES: CssVariable[] = CSS_VARIABLE_GROUPS.flatMap((g) => g.vars)

/** 搜变量：名字或说明里有（不分大小写）；空的 = 全部 */
export function variableMatches(query: string, name: string, desc: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || name.toLowerCase().includes(q) || desc.toLowerCase().includes(q)
}

/** 编辑器的占位文字：一个小例子 */
export const CUSTOM_CSS_EXAMPLE = `/* 例子：主色换成玫红、卡片圆角大一点 */
:root {
  --ss-primary: #d6455d !important;
  --ss-primary-text: #d6455d !important;
  --ss-radius-card: 16px !important;
}

/* 也可以直接写选择器：比如标题不那么粗 */
h2 { font-weight: 500; }`

/** 浅色、深色一样的变量（tokens.css 的 [data-theme='dark'] 里没有的、ThemeRoot 不按深浅算的玻璃参数）；别的都随深浅变 */
const UNTHEMED = /^--(ss-(font|font-mono|radius-[a-z]+|motion|motion-fast|ease|course-[a-z0-9]+)|glass-[a-z]+-(blur|border|radius|filter|liquid-blur|liquid-bg-light|liquid-bg-dark|liquid-bg-light-hover|liquid-bg-dark-hover)|liquid-gap)$/

/** 浅色、深色的值不一样：点了插进 :root[data-theme="现在的"] { } 里，只改现在这一套（不把浅色的值也用到深色上） */
export function themed(name: string): boolean {
  return !UNTHEMED.test(name)
}

/** 动画的时长：插的时候不带 !important，系统开了「减少动态效果」时 tokens.css 的 0（带 !important）照样盖过它 */
const MOTION = new Set(['--ss-motion', '--ss-motion-fast'])

/** 一行声明：带 !important——配色、强调色、玻璃这些外观设置把变量直接写在 <html style> 上，不加盖不过它们（动画时长除外，见 MOTION） */
export function declaration(name: string, value: string): string {
  return `${name}: ${value || 'initial'}${MOTION.has(name) ? '' : ' !important'};`
}

/** 点变量时自动套上的选择器：name 该用哪个（见 themed）；theme 是 <html data-theme> */
export function wrapperFor(name: string, theme: string): string {
  return themed(name) ? `:root[data-theme="${theme === 'dark' ? 'dark' : 'light'}"]` : ':root'
}
const WRAPPERS = new Set([':root', ':root[data-theme="light"]', ':root[data-theme="dark"]'])

/** text 里每一对 { }（注释、字符串里的不算）：开括号和对应的关括号的位置（没关上是 -1） */
function braceBlocks(text: string): { open: number; close: number }[] {
  const blocks: { open: number; close: number }[] = []
  const stack: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) break
      i = end + 1
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
      i = j
    } else if (c === '{') {
      stack.push(blocks.length)
      blocks.push({ open: i, close: -1 })
    } else if (c === '}') {
      const k = stack.pop()
      if (k !== undefined) blocks[k].close = i
    }
  }
  return blocks
}

/** pos 在哪几对 { } 里面（外层在前） */
const around = (text: string, pos: number): { open: number; close: number }[] => braceBlocks(text).filter((b) => b.open < pos && (b.close < 0 || b.close >= pos))

/** text 里 pos 前面有几层没关上的 { }（注释、字符串里的不算） */
export function braceDepth(text: string, pos: number): number {
  return around(text, pos).length
}

/** { 前面的选择器（去掉注释） */
function selectorBefore(text: string, open: number): string {
  const comment = text.lastIndexOf('*/', open - 1)
  const start = Math.max(text.lastIndexOf('}', open - 1) + 1, text.lastIndexOf(';', open - 1) + 1, comment < 0 ? 0 : comment + 2)
  return text.slice(start, open).replace(/\/\*[\s\S]*?\*\//g, '').trim()
}

export interface Insertion {
  from: number
  insert: string
  /** 插完后光标放在哪 */
  cursor: number
}

/**
 * 点了一个变量后往编辑器里插的字：光标在某个 { } 里时插一行声明（这一行前面有字时换到新的一行），
 * 不在任何 { } 里时连同 wrapper { } 一起插（wrapper 见 wrapperFor），光标停在声明后面（接着点的变量插在同一个 { } 里）。
 * 光标在另一种自动套的 { } 里（如 :root 里，这个变量要 :root[data-theme="light"]）：插在那一块后面，套上自己的
 */
export function declarationInsert(text: string, pos: number, decl: string, wrapper = ':root'): Insertion {
  const blocks = around(text, pos)
  if (blocks.length === 1 && blocks[0].close >= 0) {
    const selector = selectorBefore(text, blocks[0].open)
    if (selector !== wrapper && WRAPPERS.has(selector)) return declarationInsert(text, blocks[0].close + 1, decl, wrapper)
  }
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  const nextBreak = text.indexOf('\n', pos)
  const before = text.slice(lineStart, pos)
  const after = text.slice(pos, nextBreak < 0 ? text.length : nextBreak)
  const depth = blocks.length
  if (depth > 0) {
    const indent = '  '.repeat(depth)
    const lead = before.trim() ? `\n${indent}` : before ? '' : indent
    const trail = after.trim() ? `\n${'  '.repeat(depth - 1)}` : ''
    return { from: pos, insert: lead + decl + trail, cursor: pos + lead.length + decl.length }
  }
  const lead = before.trim() ? '\n\n' : ''
  const head = `${lead}${wrapper} {\n  `
  return { from: pos, insert: `${head}${decl}\n}${after.trim() || nextBreak < 0 ? '\n' : ''}`, cursor: pos + head.length + decl.length }
}
