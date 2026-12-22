// 顶栏「?」弹出的「这一页能做什么」（每一页一份，内容和 content.ts 的完整指南一致，只挑最常用的）。
import type { PageHelp } from './types'

/** 有帮助的页面（路由见 App.tsx） */
export type HelpPage = 'board' | 'workspace' | 'conflicts' | 'memos' | 'notes' | 'courses' | 'plaza' | 'appearance' | 'settings' | 'guide'

/** 现在在哪一页（和 components/AppLayout.tsx 的 pageOf 一样按路径分） */
export function helpPageOf(pathname: string): HelpPage {
  if (pathname.startsWith('/assignment/')) return 'workspace'
  if (pathname.startsWith('/conflicts/')) return 'conflicts'
  if (pathname === '/memos') return 'memos'
  if (pathname === '/notes') return 'notes'
  if (pathname === '/courses') return 'courses'
  if (pathname === '/plaza' || pathname.startsWith('/plaza/')) return 'plaza'
  if (pathname === '/appearance') return 'appearance'
  if (pathname === '/settings') return 'settings'
  if (pathname === '/guide') return 'guide'
  return 'board'
}

export const PAGE_HELP: Record<HelpPage, PageHelp> = {
  board: {
    title: '作业看板',
    items: [
      '所有课的作业按截止时间排，点卡片打开作业。',
      '「进行中」是还没交的，交了或归档的在「历史作业」里；课程标签可以多选筛选。',
      '「添加作业」记下老师没发的作业，可以每周循环。',
      '卡片上的「…」：修改截止时间、预计用时，归档或隐藏。',
      '顶栏「刷新」同步所有课程、拉取新作业，默认每 30 分钟自动刷新一次。'
    ],
    shortcuts: [],
    anchor: 'board'
  },
  workspace: {
    title: '作业工作区',
    items: [
      '左边文件栏：右键新建、重命名、删除；拖动移到别的文件夹，`⌘Z` 撤销。',
      '中间编辑：Markdown 可以切换「即时渲染 | 源码 + 预览」，标签可以分成左右两栏。',
      '右边「提交」：勾上改动、写一句说明，「提交并推送」交给老师。',
      '「AI 检查」交之前对照作业要求看一遍；「历史」看这个作业的提交记录。'
    ],
    shortcuts: [
      { keys: '`⌘S`', action: '保存' },
      { keys: '`⌘F` / `⌥⌘F`', action: '查找 / 替换' },
      { keys: '`⌘J`', action: '打开 / 收起终端' },
      { keys: '`⌘\\`', action: '挪到另一栏' },
      { keys: '`⇧↵`', action: '换行不分段' },
      { keys: '`⌘B` / `⌘K`', action: '加粗 / 链接' },
      { keys: '`⌘Z` / `⇧⌘Z`', action: '撤销 / 重做（文件栏里是文件操作）' }
    ],
    anchor: 'workspace'
  },
  conflicts: {
    title: '解决冲突',
    items: [
      '一个一个文件处理：选保留哪一边，或者「手动编辑」合并。',
      '都处理好了点「完成合并」；不想合并了点「放弃这次合并」。',
      '你的改动已经收好了，不会丢。'
    ],
    shortcuts: [],
    // 作业工作区里的「解决冲突」那一节（模块的最后一节，滚到模块开头离它很远）
    anchor: 'ws-conflict'
  },
  memos: {
    title: '备忘录',
    items: [
      '在「新建备忘…」那一行直接打字，回车记下一条；点文字原地改，自动保存。',
      '点左边的圆圈打勾；顶上的开关决定完成的要不要自动排到最下面。',
      '每条右边的 ⓘ 里写备注、设提醒时间；图片可以粘贴到标题里或者拖到那一条上。'
    ],
    shortcuts: [
      { keys: '`↵`', action: '记下这一条' },
      { keys: '`↑` / `↓`', action: '换到上一条 / 下一条' }
    ],
    anchor: 'memos'
  },
  notes: {
    title: '笔记',
    items: [
      '自己的 Markdown 笔记，和作业无关；编辑器、标签、分栏都和作业工作区里一样。',
      '点「新建笔记」起个名字就能写，停笔后自动保存。',
      '左边文件栏：右键新建、重命名、删除；拖动整理到文件夹里，`⌘Z` 撤销。',
      '笔记只存在这台电脑上，不会上传。右上角「笔记文件夹」里可以换成别的文件夹，已经有笔记的也行。'
    ],
    shortcuts: [
      { keys: '`⌘S`', action: '马上保存' },
      { keys: '`⌘F` / `⌥⌘F`', action: '查找 / 替换' },
      { keys: '`⌘\\`', action: '挪到另一栏' },
      { keys: '`⌘Z` / `⇧⌘Z`', action: '撤销 / 重做（文件栏里是文件操作）' }
    ],
    anchor: 'notes'
  },
  courses: {
    title: '课程管理',
    items: [
      '每门课 = 你 fork 的作业库 + 老师的课程库。',
      '「添加课程」粘贴 fork 后的作业库链接，课程库会自动认出来。',
      '电脑上已经有作业库了，用「从文件夹添加…」直接用它，不再下载。',
      '卡片上「立即同步」「编辑」「移除」。'
    ],
    shortcuts: [],
    anchor: 'courses'
  },
  plaza: {
    title: '作业广场',
    items: [
      '按科目看同学发布的作业，看中的点「拉取到我的看板」；之后那里改了，你这份跟着改。',
      '每份作业下面可以评论（自己发的能删除）；截止时间、内容不对就「提出异议」，由发布的人或管理员通过。每周的时间是北京时间。',
      '在看板上「添加作业」时勾选「同时发布到作业广场」就能分享（选一门课，或者没有课程库时填一个科目名）；发布、评论、提出异议要先在设置里连接 GitHub Token。',
      '顶栏的「刷新」也会重新读作业广场。'
    ],
    shortcuts: [],
    anchor: 'plaza'
  },
  appearance: {
    title: '外观与壁纸',
    items: [
      '「壁纸库」导入图片、视频或 Wallpaper Engine 项目，点一张就用它当背景。',
      '「画面与主题」换浅色 / 深色、强调色；「成套主题配色」一下换整套。',
      '「玻璃效果」调玻璃的模糊、透明度，材质有磨砂和液态。',
      '「自定义 CSS」自己写 CSS 改样子；写坏了就完全退出（`⌘Q`）后按住 `⌥` 打开应用、一直按到窗口出来，这次不加载它（macOS）。',
      '「自定义 CSS」最上面有内置主题，「主题工坊」里是同学分享的主题：点「套用」换上（主题工坊的先试用 15 秒，不点「保留」自动撤销）；也能把自己的 CSS 发布到主题工坊（要 GitHub Token）。',
      '改了马上生效、自动保存。'
    ],
    shortcuts: [],
    anchor: 'appearance'
  },
  settings: {
    title: '设置',
    items: [
      'GitHub：Token（HTTPS 链接的课程）和 SSH 密钥（SSH 链接的课程）任选一种。',
      'AI 供应商：不填 Key 也能用免费 AI；也可以填自己的 DeepSeek 或兼容 OpenAI 接口的供应商。',
      '自动刷新、截止提醒、菜单栏图标、提交身份、Git、存储位置、检查更新。',
      'AI 工具接入：一键添加到 Claude Code、Cursor、Codex，或者安装命令行工具 springsense。'
    ],
    shortcuts: [],
    anchor: 'settings'
  },
  guide: {
    title: '使用指南',
    items: ['左上角的搜索框找某个功能或按键（比如「提交」「⌘F」），下面的目录跳到某一类功能。', '「重新看一遍引导」把第一次打开时的引导再放一遍。'],
    shortcuts: [],
    anchor: 'start'
  }
}
