# Claude Design 提示词 · SpringSense Homework

> **用法**：先把下面「① 通用背景」整段发给 Claude Design，然后按「② 各页面」逐个发（一次一个页面效果最好，也可以一次全发）。最后发「③ 交付物要求」。
> 设计完成后，把导出的代码 / 截图 / 主题 token 放进项目的 `design/` 目录告诉我，我来接入程序。

---

## ① 通用背景（先发这一段）

```
我在做一个桌面应用「SpringSense Homework」，帮学生用图形界面完成 GitHub 交作业的全流程，请帮我设计它的 UI。

【用户与场景】
用户是 SpringSense 的学生。每门课老师在 GitHub 组织里有一个"课程库"，学生 fork 到自己账号下成为"作业库"。
老师会往课程库里陆续发布作业，每个作业是一个顶层文件夹（如 Assignment-3/、assignment-04/、Project-1/），里面有 README（作业要求、截止时间）和附件（PDF、CSV、图片、Python 代码）。
学生把答案（主要是 Markdown 文件 + assets/ 里的图片，也有代码、视频）写在作业文件夹里，提交 = git add/commit/push 到自己的作业库。
这个应用让学生完全不用碰命令行：自动拉取新作业、看板显示截止时间、内置编辑器写答案、一键提交、出错能撤回。

用户目前同时上 5 门课：2026-Math1（数学 I）、2026-PHY1（物理 I）、2026-CSF、2026-AIL、2026-AIM。

【平台与约束】
- Electron 桌面应用，主要在 macOS 上用（也支持 Windows）。默认窗口 1280×820，最小 1024×680。
- 全中文界面，语气简洁友好，面向学生而不是程序员：避免直接露出 git 术语，必要时用括号补充（如"提交并推送（push）"）。
- 需要浅色模式；深色模式作为加分项。
- 组件体系基于 Ant Design 6（按钮、表单、弹窗、Tree、Tabs、Tag、Badge、Steps、Timeline、message 等），视觉通过主题 token 和少量自定义 CSS 做出自己的风格，不要做成默认 antd 后台管理系统的样子。整体气质：干净、专注、有一点学习类产品的温度。
- 编辑器区域会由程序嵌入第三方编辑器（Markdown 用 Typora 式所见即所得编辑器 Vditor，代码用 CodeMirror），设计时把编辑器画成一个内容区域，重点设计它周围的工具栏、标签页和状态。

【整体布局】
左侧窄导航栏：作业看板 / 课程管理 / 设置（底部显示 GitHub 头像和用户名）。
顶部栏：当前页面标题 + 右侧全局"刷新"按钮（显示"上次刷新 10:32"，刷新中显示进度），应用每次打开会自动刷新一次。
```

---

## ② 各页面（逐个发送）

### A. 作业看板（首页，最重要）

```
设计「作业看板」页面。

- 顶部 Tabs：「进行中 (7)」「历史作业 (12)」。右侧有按课程筛选（多选 Tag：全部 / Math1 / PHY1 / CSF / AIL / AIM）和"显示已隐藏的项目"开关。
- 进行中 = 还没到截止时间（或没有截止时间）的作业，按截止时间从近到远排序，没截止时间的排最后；历史 = 已截止或手动归档的，按截止时间从近到远倒序。
- 每个作业是一张卡片，字段：
  · 课程标签（如「PHY1」，每门课一个固定颜色）
  · 作业标题（AI 提取，如「数值动力学与陀螺仪原理」；提取前先显示文件夹名 assignment-03）
  · 截止时间：绝对时间「10月18日 周日 21:00」+ 倒计时「还剩 2 天 5 小时」。>3 天正常色；1–3 天橙色；<24 小时红色并更醒目；已截止灰色「已截止 3 天」；没有截止时间显示「未注明截止时间」。
  · 截止时间来源小角标：「AI 提取」/「手动设置」/「规则识别」，悬停显示 README 原文片段，如"截止时间：本周日 21:00"。
  · 一句话摘要（AI 提取，≤60 字），可展开看"提交要求"列表（如"提交单个 Markdown 文件，命名 assignment-04.md"）。
  · 提交状态标签：未开始（灰）/ 编辑中·3 个文件未提交（蓝）/ 已提交·10月12日 20:41（绿）/ 提交后有修改（橙）/ 待推送·上次推送失败（红）。
  · 卡片右上角 "…" 菜单：修改截止时间、重新 AI 提取、归档、隐藏（这不是作业）。
- 卡片状态：AI 提取中（标题和摘要位置显示骨架屏/微光）、提取失败（小警告图标 + 重试）。
- 页面顶部可能出现横幅：「PHY1 拉取课程更新时有 2 个文件冲突 → 去解决」（警告色）；「AIM 同步失败：网络错误 → 重试 / 查看详情」（错误色）。
- 空状态（首次使用）：一个三步引导清单「1 连接 GitHub ✓ → 2 添加课程 → 3 配置 DeepSeek（可选，用于识别截止时间）」，每步有按钮。
- 点击卡片进入「作业工作区」。

示例数据：
1. PHY1 · assignment-04「万有引力作业」· 截止 10月18日 周日 21:00（AI 提取，原文"截止时间：本周日 21:00"）· 未开始
2. AIM · assignment-1「树莓派状态遥测与 OLED 显示」· 截止 10月16日 23:59（今天，红色）· 已提交 10月15日 22:10
3. Math1 · Assignment-4「定积分的应用」· 截止 10月20日 21:00 · 编辑中·2 个文件未提交
4. CSF · assignment-2「Airbnb 数据分析」· 未注明截止时间 · 提交后有修改
5. AIL · assignment-2「自适应辅导 Prompt 设计」· AI 提取中…
历史：Math1 · Assignment-1「微积分溯源」· 9月29日 21:00 已截止 · 已提交
```

### B. 作业工作区

```
设计「作业工作区」页面（从看板点卡片进入），这是学生写作业的地方。

- 顶部：返回看板 ← | 课程标签 + 作业标题 + 截止倒计时 + 提交状态标签 | 右侧按钮：在 Finder 中打开、刷新。
- 三栏布局（左右两栏可拖动宽度、可折叠）：
  左栏「文件」：作业文件夹的文件树（如 assignment-03/ 下：README.md、1. Raw Data.csv、2. 数值动力学作业.md、3. 陀螺仪原理.png、assets/…、我的答案.md）。
    · 每个文件右侧显示改动标记：M 已修改（橙）、A/U 新文件（绿）、D 已删除（红，删除线）、! 冲突（红）。
    · 文件树顶部工具条：新建文件、新建文件夹、刷新。右键菜单：重命名、删除（移到废纸篓）、查看版本历史、在 Finder 中显示、用系统程序打开。
  中栏「编辑区」：多标签页打开文件，未保存的标签显示圆点 ●。按文件类型显示：
    · .md：所见即所得编辑（像 Typora），支持公式、表格、代码块；工具栏有标题、加粗、列表、公式、表格、插入图片；粘贴或拖入图片会自动存到「作业文件夹/assets/」并插入。状态栏显示「已保存 / 未保存（⌘S 保存）」和字数。
    · 代码/文本（.py .csv .txt）：代码编辑器，带行号和语法高亮。
    · 图片：居中预览；PDF：内嵌阅读器；视频：播放器；其他二进制：显示文件信息 + 「用系统程序打开」按钮。
    · 默认打开 README（只读感更强的预览样式也可以，但允许编辑）。
  右栏，两个 Tab：
    「提交」：
      · 本作业文件夹里有改动的文件列表（复选框 + 状态标记 + 路径），默认全选；一个开关「显示作业文件夹外的改动」（例如 AIM 课程要求代码放在 ../CODE/ 目录）。
      · 每个文件可悬停显示「丢弃此改动」。
      · 提交说明输入框，已自动填好，如「提交 assignment-03：新增 2 个文件，修改 1 个文件」，可修改。
      · 主按钮「提交并推送」。点击后显示三步进度：添加 → 提交 → 推送（push）。
      · 结果：成功「已提交到你的作业库 · a1b2c3d · 刚刚」；推送失败「已在本地提交，但推送失败：网络超时」+「重试推送」按钮。
      · 没有改动时显示空状态「没有需要提交的改动」。
    「历史」：
      · 时间线，列出与这个作业文件夹有关的提交：老师的「课程发布」（如 Publish assignment 03 for PHY1，10月8日）和「我的提交」（显示提交说明、时间、改动文件数、是否已推送）。
      · 我的提交上有「撤回此次提交」按钮。点击后确认弹窗说明：「会新建一个“撤销”提交并推送，你的作业库历史会保留这两条记录，老师能看到。撤回后文件会回到提交前的样子。」
```

### C. 文件版本历史（弹窗）

```
设计「文件版本历史」弹窗（从文件右键菜单打开），用于把单个文件找回到以前的版本。

- 左侧：版本列表（时间、提交说明、作者是"我"还是"课程"），最上面一项是「当前（未提交）」。
- 右侧：选中版本的内容预览，可切换「查看内容 / 与当前对比」，对比为左右并排、增删行高亮。图片文件显示两张图并排。
- 底部按钮：「恢复到此版本」（说明：恢复后会作为未提交的改动出现在"提交"面板，你可以检查后再提交）、关闭。
```

### D. 冲突解决

```
设计「解决冲突」页面。触发场景：应用拉取老师的课程库更新时，老师和学生改了同一个文件（例如学生改过 assignment-02/README.md，老师也更新了它）。

- 顶部说明：「拉取 PHY1 课程库更新时，有 2 个文件和你的修改冲突。逐个选择要保留的版本，全部处理完后点「完成合并」。」
- 左侧冲突文件列表：每项显示路径、状态（待处理 / 已解决 ✓）。
- 右侧选中文件的处理区：
  · 左右并排对比「我的版本」和「课程库的版本」（差异高亮）。
  · 三个操作：「保留我的」「采用课程库的」「手动编辑」。手动编辑会打开带冲突标记（<<<<<<< ======= >>>>>>>）的编辑器，冲突块高亮，并有「标记为已解决」按钮。
  · 二进制文件（图片）只能二选一，显示两张图对比。
  · 特殊情况：一方删除了文件（"课程库已删除此文件，你修改过它"）。
- 底部：「放弃这次合并」（次要，确认弹窗）和「完成合并」（主按钮，全部解决后才可点）。
- 另一种变体（同一布局，不同文案）：「恢复你之前未提交的修改时出现冲突」——这时没有"放弃"按钮，左边叫「你未提交的修改」，右边叫「更新后的版本」。
```

### E. 课程管理 + 添加课程

```
设计「课程管理」页面和「添加课程」流程。

课程列表（卡片或表格），每门课显示：
- 课程名（默认是仓库名 2026-PHY1，可改名为「物理 I」）
- 我的作业库链接 + 协议标签「HTTPS」或「SSH」（自动识别）
- 课程库链接 + 来源「自动识别（fork 来源）」或「手动填写」
- 本地位置（灰色小字，可点击在 Finder 打开）
- 同步状态：已同步 · 10:32 / 课程库有 3 个新提交 / 有冲突 → 去解决 / 同步失败（红）/ 首次下载中（进度条 45%，"正在接收文件 1.2 MB"）
- 本地有 2 个未推送的提交 / 5 个文件未提交（小字信息）
- 操作：立即同步、打开文件夹、编辑、移除（确认弹窗，带复选框"同时把本地副本移到废纸篓"）

添加课程（弹窗，分步）：
1. 粘贴作业库链接。输入时实时识别并显示：「SSH 链接 · Kevinnb66699 / 2026-PHY1」或「HTTPS 链接」；格式不对时提示。支持一次粘贴多行（多个课程）。
2. 自动检测：显示「这是从 SpringSense-Innovation-Institute/2026-PHY1 fork 来的，已自动设为课程库」（可修改）；如果检测不到（不是 fork / 没有 Token），让用户手动填课程库链接。
3. 下载到本地：进度条 + 当前步骤（下载作业库 → 关联课程库 → 拉取课程更新），完成后「已添加，发现 4 个作业」。
如果所选协议的认证还没配置（例如 SSH 链接但还没设置 SSH 密钥），在第 1 步就提示并给出「去设置」按钮。
```

### F. 设置

```
设计「设置」页面，分组卡片：

1. GitHub 账号
   - 状态：已连接 @Kevinnb66699（头像）· 权限：repo, read:org · 来源：GitHub CLI
   - 设置 Token：密码输入框 + 「保存并验证」；或「从 GitHub CLI (gh) 一键导入」；「断开」
   - 一行说明：HTTPS 链接的课程用它拉取和推送；Token 加密保存在本机。
2. SSH 密钥（SSH 链接的课程使用）
   - 三选一：使用系统默认 SSH 配置 / 使用已有密钥（下拉列出 ~/.ssh 下的密钥，如 id_ed25519 · ssh-ed25519 · kevin@mac）/ 生成应用专用密钥
   - 显示公钥（等宽字体，一键复制）
   - 「上传到 GitHub」（需要 Token 有 admin:public_key 权限；没权限时提示并提供「打开 GitHub SSH 设置页」）
   - 「测试连接」→ 成功「✓ 已以 Kevinnb66699 身份连接 GitHub」/ 失败显示原因
3. Git
   - 单选：内置 Git（推荐，2.53.0）/ 系统 Git（/usr/bin/git · 2.50.1）
   - 说明：内置 Git 只在本应用内使用，不会影响电脑上已安装的 git。
4. DeepSeek（识别截止时间）
   - API Key 密码框、模型（默认 deepseek-flash）、「测试」按钮
   - 说明：未配置时用规则识别截止时间，准确度较低。
5. 提交身份：姓名、邮箱（默认取自 GitHub 账号）
6. 存储位置：课程文件保存在 ~/Library/Application Support/SpringSense Homework/repos ·「在 Finder 中打开」
```

### G. 全局反馈

```
补充设计这些全局元素：
- 全局刷新按钮的三种状态：空闲（上次刷新 10:32）/ 刷新中（转圈 + "正在同步 3/5 门课"）/ 部分失败（感叹号，点开看是哪门课）。
- 轻提示（toast）：成功、警告、错误三种。
- 错误详情弹窗：一句话人话说明 + 可展开的「技术详情」（等宽字体的 git 原始输出）+ 复制按钮。
- 危险操作确认弹窗（撤回提交、放弃合并、移除课程）。
```

---

## ③ 交付物要求（最后发）

```
请输出：
1. 每个页面的高保真设计（浅色；有余力再出深色），包括上面提到的各种状态（空状态、加载中、错误、冲突等）。
2. 一份 Ant Design 6 主题配置（ThemeConfig JSON：colorPrimary、colorSuccess/Warning/Error、borderRadius、fontFamily、fontSize、各组件的 token 覆盖），以及 5 门课程标签的配色。
3. 关键自定义组件的 React + TypeScript 代码（函数组件，样式用 CSS Modules，不要 Tailwind），至少包括：
   AppLayout（侧边栏 + 顶栏）、AssignmentCard、DeadlineCountdown、SubmissionStatusTag、CourseTag、FileTreeRow（带改动标记）、SubmitPanel、HistoryTimeline、ConflictFileList。
   组件只负责展示，数据通过 props 传入，事件通过回调抛出（onOpen、onSubmit、onRevert…），不要写网络请求或假数据逻辑在组件内部。
4. props 请尽量直接使用下面这些数据结构：

type SubmissionStatus = 'not_submitted' | 'editing' | 'submitted' | 'modified_after_submit' | 'unpushed'

interface AssignmentInfo {
  key: string; courseId: string; courseName: string; dir: string
  title: string; summary: string | null; requirements: string[]
  deadline: string | null        // ISO 8601
  deadlineText: string | null    // README 原文片段
  deadlineSource: 'ai' | 'regex' | 'manual' | null
  hidden: boolean; archived: boolean
  status: SubmissionStatus; lastSubmittedAt: string | null; changedFiles: number
  category: 'ongoing' | 'history'
  extraction: 'pending' | 'done' | 'failed' | 'skipped'
}

type FileGitStatus = 'modified' | 'added' | 'deleted' | 'untracked' | 'conflicted' | 'renamed'
interface FileNode { name: string; path: string; type: 'file' | 'dir'; gitStatus?: FileGitStatus; children?: FileNode[] }
interface ChangedFile { path: string; status: FileGitStatus; inAssignment: boolean }
interface CommitInfo {
  sha: string; shortSha: string; subject: string; authorName: string; date: string
  isMerge: boolean; isMine: boolean; pushed: boolean; files: { path: string; status: FileGitStatus }[]
}
interface ConflictFile { path: string; binary: boolean; mineExists: boolean; incomingExists: boolean; resolved: boolean }
```
