// 第一次打开时的引导：一步一步亮出的界面元素和说明（逻辑在 tour.ts，样子在 components/guide/GuideTour）。
// 目标用界面上本来就有的名字找（导航栏按钮的文字、aria-label），换设计时保留这些名字；找不到的步骤自动跳过
// （没有课程时看板上的筛选、「添加作业」）。
import type { TourStep } from './types'

/** 导航栏里叫这个名字的按钮 */
const nav = (text: string): TourStep['target'] => ({ selector: 'nav[aria-label="主导航"] button', text })

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    target: null,
    title: '欢迎使用 SpringSense Homework',
    body: '花半分钟认识一下界面。随时可以「跳过」；以后想再看，点顶栏右边的「?」→「打开完整使用指南」→「重新看一遍引导」。'
  },
  { id: 'nav-board', target: nav('作业看板'), side: 'right', title: '作业看板', body: '所有课的作业按截止时间排在这里，点卡片进去写作业、提交。' },
  {
    id: 'board-tabs',
    target: { selector: '[aria-label="作业分类"]' },
    side: 'bottom',
    title: '进行中 / 历史作业',
    body: '「进行中」是还没交的；交了或者归档的在「历史作业」里。'
  },
  {
    id: 'board-add',
    target: { selector: 'main button', text: '添加作业' },
    side: 'bottom',
    title: '添加作业',
    body: '老师没放进课程库的作业自己记一个，可以是一次性的，也可以每周循环。'
  },
  {
    id: 'board-filter',
    target: { selector: '[role="group"][aria-label="按课程筛选"]' },
    side: 'bottom',
    title: '按课程筛选',
    body: '点课程标签只看这几门课，可以多选；「我的」是自己添加的、不属于任何课的作业；点「全部」看所有作业。'
  },
  {
    id: 'refresh',
    target: { selector: 'header button[aria-label="刷新"], header button[aria-label="刷新中"]' },
    side: 'bottom',
    title: '刷新',
    body: '同步所有课程、拉取老师发布的新作业。应用开着时默认每 30 分钟自动刷新一次。'
  },
  { id: 'nav-plaza', target: nav('作业广场'), side: 'right', title: '作业广场', body: '按科目看同学发布的作业，拉到自己的看板上，也可以评论、提异议。' },
  { id: 'nav-memos', target: nav('备忘录'), side: 'right', title: '备忘录', body: '随手记点事：可以设个时间到点提醒你，也能贴图片。只存在这台电脑上。' },
  { id: 'nav-notes', target: nav('笔记'), side: 'right', title: '笔记', body: '写自己的 Markdown 笔记，和作业用同一个编辑器，停笔后自动保存。只存在这台电脑上。' },
  { id: 'nav-courses', target: nav('课程管理'), side: 'right', title: '课程管理', body: '添加课程（粘贴 fork 后的作业库链接，或者选电脑上已有的文件夹）、同步、移除。' },
  { id: 'nav-appearance', target: nav('外观壁纸'), side: 'right', title: '外观壁纸', body: '换壁纸、浅色 / 深色、强调色、玻璃效果和字体。' },
  { id: 'nav-settings', target: nav('设置'), side: 'right', title: '设置', body: '连接 GitHub（Token 或 SSH 密钥）、AI 供应商（不填 Key 也有免费 AI）、自动刷新、截止提醒。' },
  {
    id: 'help',
    target: { selector: 'header button[aria-label="使用帮助"]' },
    side: 'bottom',
    title: '不会用的时候点这里',
    body: '看这一页能做什么、有哪些快捷键，还能打开完整的使用指南（可以搜索）。界面上的小「?」也能点开看说明。'
  }
]
