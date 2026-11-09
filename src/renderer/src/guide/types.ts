// 使用指南的数据格式（内容在 content.ts、pageHelp.ts、hints.ts、tourSteps.ts，都是纯数据，换设计时不用动）。
// 文字里用反引号括起来的是按键，显示成键帽：「按 `⌘F` 查找」（按键带反引号时用两个：``⌃` ``）；界面上的按钮、标签名用「」括起来。

/** 指南里的一小节 */
export interface GuideSection {
  /** 唯一，页面里的锚点 */
  id: string
  title: string
  /** 一段一段的说明 */
  body: string[]
  /** 搜索时也认的词（同义词、英文），不显示 */
  keywords?: string[]
}

/** 指南里的一个模块（一页、一类功能） */
export interface GuideModule {
  id: string
  title: string
  /** 一句话说这个模块是干什么的 */
  summary: string
  sections: GuideSection[]
}

/** 快捷键表的一行 */
export interface Shortcut {
  /** 按键，如 `⌘F`、`⇧⌘Z`；几种按法用「 / 」分开 */
  keys: string
  action: string
  /** 在哪里管用 */
  where: string
}

/** 顶栏「?」弹出的这一页的帮助 */
export interface PageHelp {
  title: string
  /** 这一页能做的事 */
  items: string[]
  /** 这一页的快捷键（可以没有） */
  shortcuts: { keys: string; action: string }[]
  /** 完整使用指南里对应的模块或小节的 id（打开指南时滚到这里，见 hooks/useGuidePage 的 moduleAnchor） */
  anchor: string
}

/** 界面上的小「?」说明 */
export interface Hint {
  title: string
  body: string[]
}

/** 引导的一步亮出的界面元素 */
export interface TourTarget {
  /** CSS 选择器 */
  selector: string
  /** 好几个都匹配时，只要文字正好是这个的（导航栏的按钮靠名字分） */
  text?: string
}

export type TourSide = 'right' | 'bottom' | 'left' | 'top'

/** 引导的一步 */
export interface TourStep {
  id: string
  /** null = 不指着什么（开头的欢迎），卡片放在窗口中间 */
  target: TourTarget | null
  title: string
  body: string
  /** 卡片放在目标的哪一边；放不下时换别的边 */
  side?: TourSide
}
