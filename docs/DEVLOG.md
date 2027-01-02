# 记忆日志 (DEVLOG)

按时间顺序记录重大变化、决策和程序关键点。新条目追加在末尾。

---

## 2026-10-16 · 需求澄清与技术决策

**需求**（飞书文档）：配置若干作业库链接（https/ssh 自动识别）→ 自动 clone 到应用内部 → 作业看板（进行中/历史，DS 提取截止时间，打开即刷新/手动刷新）→ 应用内打开作业文件夹、查看/新建/保存文件、富文本编辑 md（图片存作业文件夹）→ 选文件一键 add/commit/push，支持撤回/回退，全程无需命令行。

**调研真实课程库**（SpringSense-Innovation-Institute/2026-Math1、CSF、AIL、AIM、PHY1，均 private，默认分支 main）：
- 一个作业 = 一个顶层文件夹（`Assignment-1/`、`assignment-03/`、`Project-1/`、`intro_exam/`）；但存在非作业目录（AIM 的 `CODE/` 是共享代码目录）。
- 截止时间写法不统一：绝对日期（"2026 年 9 月 29 日 21:00 UTC+8"）、相对日期（"本周日 21:00"，需结合该作业的发布 commit 时间）、"10月16日"、或没写。→ 传给 DS 时附带发布时间。
- 学生习惯：答案放作业文件夹内，图片放 `<作业>/assets/`（Typora 习惯）；有时会修改课程原文件（PHY1 `assignment-02/README.md`）→ 拉取更新可能冲突。

**用户确认的决策**：
| 项目 | 决策 |
|---|---|
| 形态 | Electron 桌面应用（React + TypeScript），交付源码 + 未签名 macOS arm64 dmg（Windows 打包配置写好但不实测） |
| GitHub 认证 | HTTPS 用 Token（粘贴或从 gh CLI 导入）；SSH 用检测到的 ~/.ssh 密钥或应用内生成，可借 Token 上传公钥；按仓库链接类型自动选用 |
| 作业识别 | 顶层文件夹 = 作业，DS 辅助排除非作业目录，用户可手动隐藏/恢复 |
| 看板分类 | 未截止 = 进行中，已截止 = 历史；卡片另显示提交状态；无截止时间的留在进行中，可手动归档 |
| DS 接口 | DeepSeek 官方 API（api.deepseek.com，deepseek-chat），Key 在设置里填；结果按内容缓存；无 Key 时退化为正则 |
| 撤回/回退 | 安全撤回（git revert 生成反向提交再 push，不改远端历史）+ 文件级版本历史（查看/对比/恢复）+ 丢弃未提交修改 |
| 合并冲突 | 可视化解决：每个文件选"保留我的 / 采用课程的 / 手动编辑"；未提交修改先自动暂存再恢复 |
| 编辑器 | Typora 式所见即所得（支持 LaTeX 公式），粘贴/拖入图片存到 `<作业>/assets/` |
| Git 本体 | 两种都提供，默认内置 dugite（git 2.53），可切换为系统 git；内置 git 不进 PATH，不影响系统 git |
| 提交说明 | 自动生成、可修改 |
| 测试 | 允许建私有测试仓库 `Kevinnb66699/homework-app-test` 测真实 push/撤回；允许实测 SSH 公钥上传（用户测完自行删除公钥）；DeepSeek Key 由用户放在 `.env.local` |

**项目规则**：见 `CLAUDE.md`（记忆日志、GitHub 备份、不提交密钥、UI 由用户在 Claude Design 完成）。

**版本选择**：Electron 44、electron-vite 6、Vite 8、React 19、antd 6、vditor 3.11.3（不用刚出的 4.0）、TypeScript 5.9（不用 7.x 原生版）、dugite 3.2.3。

---

## 2026-10-16 · 骨架 + 6 模块并行实现完成

**架构**（详见 `docs/SPEC.md`）：Electron 44 + electron-vite 6 + React 19 + antd 6 + zustand。主进程 `core/` 不依赖 electron（可在 vitest 里直接测），Electron 能力经 `AppContext` 注入；IPC 单通道 `invoke('api', 'ns.method', ...args)`，契约在 `src/shared/api.ts`；渲染进程通过 `hwfile://repo/<courseId>/<path>` 自定义协议预览仓库文件（主进程校验不越界）。

**实现方式**：先由主控写契约（types/api/context/config/gitRunner/repo/errors + 跨模块 stub + SPEC），再用 workflow 让 6 个 agent 按文件所有权并行实现：courses-sync、assignments、settings-auth、files-git、renderer-shell、renderer-workspace。集成后 typecheck 干净、13 个测试文件 189 个测试全过、Electron 冒烟启动正常。

**程序关键点 / 坑**：
- 认证：Token 通过 `GIT_CONFIG_COUNT` 环境变量注入 `http.https://github.com/.extraheader`（不进命令行参数、不碰用户 credential helper）；SSH 用 `GIT_SSH_COMMAND`（BatchMode、应用自己的 known_hosts、可选 `-i` 密钥）。
- runner 全局加了 `--literal-pathspecs`（文件名里的 `[]*` 不当通配符）。**坑**：它会让 `git stash push -u` 内部的 `git clean :/` 失效，未跟踪文件被存进 stash 却留在工作区 → sync.ts 在 stash 后补一次 `git clean -d`（仅当 stash 含未跟踪文件）。
- runner 加了 `GIT_OPTIONAL_LOCKS=0`：锁外的只读 `git status` 不再抢 `index.lock`，否则会和锁内的 stash/merge/commit 撞车（files-git agent 实测复现过）。
- 拉取课程更新：有未提交修改先 `stash -u`（消息 `springsense-autostash`，只认自己的 stash），merge 后再 pop；merge 冲突与 pop 冲突分别是 `kind: 'merge' | 'stash'`，"我的/传入的"在两种情况下对应的 ours/theirs 相反。冲突文件全集记在 `courseState.conflict`（解决后的文件不再出现在 unmerged 里）。
- 提交只提交所选路径（`git commit -- <paths>`）；push 被拒时自动 fetch + merge origin 再推。撤回 = `revert --no-commit` + 中文说明提交 + push。
- DeepSeek 提示词里附带发布时间与日历，用于解析"本周日 21:00"这类相对日期；结果按内容哈希缓存；无 Key 时正则兜底（已用真实课程库的写法做测试）。
- 渲染层：antd `<App>` 包裹 div 需要 `height: 100%`，否则全高页面被压扁。

**测试仓库**：已创建私有仓库 `Kevinnb66699/homework-app-test`（内容取自 PHY1 课程库历史，不是 fork → 用来测"手动填写课程库"路径）。

---

## 2026-10-16 · 端到端测试（真实 GitHub + 离线冲突 + 安装包）

**E2E 测试（Playwright 驱动 Electron，`e2e/`）**：
- `github-flow.spec.ts`（`E2E_GITHUB=1`）：从 gh CLI 导入 Token → 用 HTTPS 添加测试仓库（非 fork → 手动填课程库 PHY1）→ 看板 → 新建 md、Vditor 输入、粘贴图片（存到 `assignment-04/assets/`）→ 提交推送 v1 → 修改提交 v2 → 版本历史恢复 v1 → 丢弃 → 撤回 v2（GitHub 上出现"撤回提交"）。每一步都用 `gh api` 在 GitHub 上核对。
- `ssh-flow.spec.ts`：选择 `~/.ssh/id_ed25519` → 测试连接 → 无 `admin:public_key` 权限时上传公钥给出手动兜底 → 用 SSH 链接添加课程 → SSH 推送新增与删除。
- `conflict-flow.spec.ts`（离线，用 `GIT_CONFIG_GLOBAL` + `url.insteadOf` 让本地裸仓库冒充 GitHub）：merge 冲突"保留我的"；重启后自动刷新 → 先 merge 冲突（已提交的答案）→ 再 stash 冲突（未提交的修改）→ 解决后未跟踪笔记保留、stash 清理干净。
- `preview.spec.ts`（离线）：README 相对路径图片、PDF 内置阅读器、视频拖动进度（hwfile:// 支持 Range）。
- 以上全部在 **打包后的 .app** 上也跑过（`E2E_EXECUTABLE=...`）：内置 git 从 `app.asar.unpacked` 正常运行，Vditor 资源在 file:// 下正常加载。

**修正**：
- antd 两个汉字的按钮会自动插空格（"完 成"），全局关闭 `autoInsertSpace`。
- 截止时间显示：本机不在北京时间时，额外显示"（北京时间 10月18日 21:00）"——用户 Mac 在美国太平洋时区，课程截止时间按北京时间写。
- PDF 预览不需要 `webPreferences.plugins`。

**打包**：`npm run dist:mac` 产出未签名 arm64 dmg（约 170MB，主要是 Electron + 内置 git + Vditor 资源）。

---

## 2026-10-16 · 多视角代码评审 + 修复 + DeepSeek 实测

**评审**：6 个视角（git 流程、需求覆盖、安全、渲染层、作业/设置、打包运行时）各配一个对抗式验证者。43 条发现，42 条被复现确认（2 critical、9 high、19 medium、12 low），全部修复，每条都有回归测试（单元测试 189 → 275）。

**重要设计变更（推翻了早先的实现，SPEC 相应段落以此为准）**：
- **自动暂存只暂存已跟踪文件**（`git stash push -m springsense-autostash`，不再 `-u`，删掉了 `git clean` 补丁）。原因：老师新增的文件和学生未提交的新文件同名时，旧方案在完成冲突后会 drop 掉唯一保存学生文件的 stash（critical，可复现的数据丢失）。现在未跟踪文件留在工作区；合并前若与传入的新文件同名，学生的文件改名为 `xxx（我的）.md` 并通过 `SyncResult.notice` 告知。
- **stashPending 时绝不创建第二个自动暂存**（否则旧 stash 会被孤立）；恢复失败时先回滚部分应用的改动，stash 仍是唯一副本，可在界面上点"恢复暂存的修改"重试（`courses.restoreStash`），错误信息会点名挡路的文件。
- **锁**：网络 fetch 用独立的 `${id}:fetch` 锁，本地 stash/merge/pop 用课程锁；文件写入（保存/新建/重命名/删除/存图）也走课程锁，避免和合并交错，又不会被网络卡住。顺序规则：持有课程锁时可以再拿 fetch 锁，反之不行。
- **坑**：`git rev-parse --verify stash@{0}^3^{commit}` 在 git 2.53 上会错误地解析成 stash 提交本身——判断 stash 是否含未跟踪部分要用 `rev-parse --verify --quiet <ref>^3`。
- 添加课程后立即合并课程库（之前只 fetch 不 merge，新作业文件夹是空的）。
- "已提交"的定义改为：作业库与课程库（以合并基点为准的三点 diff）在该文件夹有差异。安全撤回后会回到"未开始/编辑中"。
- AI 提取改为后台自动进行（列表里有 pending 就启动单一任务，并发 3），不再需要手动刷新；相对日期的基准见下一条（第三轮修订）。
- 名字明确是作业的文件夹（`assignment-*`、`Project-*`、整词的 exam/quiz 如 `intro_exam`、`作业*`…）永远算作业，AI 只用来排除含糊的目录（如 `CODE/`）。实测发现 AI 把只讲 API Key 配置的 AIL `assignment-1` 判为"非作业"，会被默认隐藏。
- 编辑器：关闭窗口/退出/重新加载时若有未保存修改，弹原生对话框"保存并关闭 / 不保存 / 取消"；"提交并推送"先自动保存所有未保存的标签页；"恢复到此版本"前把当前内容备份到 `<userData>/backups/`。
- 安全：Vditor 关闭代码块预览（echarts/mermaid 会执行课程库里的代码）；加 CSP（无 `unsafe-eval`；Vditor 工具栏图标脚本用 sha256 放行，**升级 vditor 时要重算**，命令在 index.html 注释里）；hwfile:// 与文件 API 做 realpath 防符号链接越界；权限请求一律拒绝（除主窗口全屏）；单实例锁。
- SSH：`UserKnownHostsFile` 的值里给路径加双引号（ssh 会按空白切分，"Application Support" 有空格），shell 层统一用单引号；内置 GitHub 官方主机公钥；`useKey` 只接受列出的密钥。网络命令有低速超时（见第三轮修订：改为 5 分钟无输出才中止）。
- 打包：`mac.identity: '-'` ad-hoc 签名（`codesign --verify --strict` 通过），下载后的 dmg 提示"无法验证开发者"而不是"已损坏"。

**DeepSeek 实测**（`tests/live/deepseek.live.test.ts`，默认跳过）：5 门课 18 个文件夹，已知截止时间全部正确（Math1 A1 9/29 21:00、PHY1 A3"本周日"→10/11 21:00、AIM 10/16 23:59），无截止时间的不编造，`CODE/` 判为非作业，标题/摘要/提交要求质量好。

**E2E**：18 个用例在开发版与打包后的 .app 上全部通过；SSH 公钥真实上传（201）并用新密钥连接成功——测试在用户 GitHub 账号上留下一把公钥 "SpringSense Homework (Kevins-MacBook-Pro.local)"，用户自行删除。

---

## 2026-10-16 · 第二轮回归评审 + 第三轮修复

只针对第一轮修复的 diff 做回归评审（3 视角 + 对抗验证）：16 条发现、15 条确认（1 high），全部修复，单元测试 275 → 326，E2E 21 个在开发版和打包版上全过，DeepSeek 实测结果不变。

**关键修订**：
- **（high）tracked-only stash 的新数据丢失路径**：学生删掉被跟踪的文件 `data` 又建了同名文件夹 `data/`（或反过来），`git stash` 内部的 `reset --hard` 会把未跟踪的新东西删掉。现在 stash 前先把这类"占位"的未跟踪项挪到 `data（我的）`，合并/恢复后原位置空出来就改回原名；仍被占用才提示。
- **大小写不敏感文件系统**（macOS APFS）：老师把 `Lab1` 改名为 `lab1` 时不再误判为"同名未提交文件"（按 `core.ignorecase` 做不区分大小写的比较）。
- **三层锁**：课程锁（整个操作）→ fetch 锁（网络）→ **工作区锁**（只包住本地 stash/merge/pop/commit/checkout 等和文件写入，最内层、不嵌套，网络操作绝不在里面）。保存文件只拿工作区锁，推送卡住时保存也只需几毫秒。
- busy 状态改为每个操作一个 token（`setBusy` 返回 `{update, release}`），不会再出现永远"正在获取更新"。
- clone 先下载到 `<repos>/.cloning/<id>`，成功后再改名，失败/被杀不会留下半个仓库；下载中的课程跳过同步。
- 推送前合并产生的提示通过 `SubmitResult.notice` 显示；放弃合并时把为合并挪开的文件改回原名（`courseState.movedAside`）。
- **网络超时**：去掉 15 分钟硬上限，改为网络命令自动加 `--progress`，**5 分钟没有任何输出**才中止（SIGTERM → 5 秒后 SIGKILL，等进程真正退出再返回）；低速限制与 ssh keepalive 保留。
- **相对日期基准**：改为"截止时间那一行"最早出现的提交时间（`git log -S<那一行> -- README`，取最老的），找不到才退到 README 最后修改时间、文件夹发布时间；字段名 `deadlineWrittenAt`，`PROMPT_VERSION=3`。老师之后改 README 别处的错别字不会再让"本周日"往后挪一周。
- 规则兜底：`12:00 am`、`凌晨 12 点` → 当天 00:00；`looksLikeAssignmentDir` 的 exam/quiz 只按整词匹配（`examples` 不算）。
- 指向仓库外或失效的符号链接本身可以删除/改名（读写穿过它仍被拒绝）。
- CSP 的 `img-src` 加 `https:`（README 里常有 GitHub 附件图片）；保存超时/失败时关闭对话框会明确提示并保留窗口。

---

## 2026-10-16 · 第三轮回归评审（收敛）

对全部修复做第三次回归评审：9 条发现，6 条确认、无 high/critical（2 medium、4 low），已全部修复：
- 合并前的"同名挪开"只检查**合并真正会写入**的路径（`git diff --name-only --diff-filter=d HEAD...ref`），学生早已删掉、老师之后没再动的模板不再被误改名；成功合并后所有挪开的文件只要原位置空着就改回原名，notice 只列仍改着名的。
- 传入文件要放进的"文件夹"位置上是学生的未跟踪**文件**时，也挪开（之前合并会一直失败，或被忽略的文件被静默删除）。
- `GitError` 的兜底提示跳过 `-c` 等前置参数取子命令名（之前显示"git -c 执行失败"）；"untracked working tree files would be overwritten"有中文说明。
- 截止时间规则：先看关键字所在的分句（"10月11日截止"、"发布：10月8日，截止：10月11日"都对），再看关键字之后、整行；支持"晚 9:00 / 早 9 点"。
- `looksLikeAssignmentDir` 收紧：exam/quiz 只在整个名字或结尾（`Exam-Review-Slides`、`examples` 交给 AI），中文须整个名字是"作业/实验/练习/考试 + 序号"（`实验数据` 交给 AI）。
- 关闭窗口时若没有任何已注册的保存函数，视为"没有未保存内容"（之前离开页面的自动保存刚完成时会误报保存失败）。
- Windows 上 clone 完成后的改名加了 EPERM/EBUSY 重试。

**结果**：单元测试 336 个全过；E2E 21 个在开发版与重新打包的 .app（ad-hoc 签名）上全过。评审发现数逐轮下降：42 → 15 → 6（且无高危），到此收尾。

---

## 2026-10-16 · UI 设计：外壳 + 作业看板 + 作业工作区

在 Claude Design 画布里完成了 UI 设计的前两部分（需求 ①、②A、②B）。源文件在 `design/project/`：每个画板一个 `.dc.html`，`canvas.json` 是画布索引。画布：https://claude.ai/artifact/175vpkJFEZMki5LcCS2wTq（私有）。

**定下来的设计决策**：
- 视觉方向「纸与墨」：纸面底色 `#F7F5F0`、导航栏 `#EFEBE3`、卡片白底细线 `#E6E1D7`；主色墨蓝 `#3355C8`（浅底 `#DEE4F6`）；文字 `#1D2129 / #4B515B / #6B7079`（最浅可用）。用系统字体（苹方 + SF，Windows 微软雅黑），不打包字体。
- 状态色：成功 `#276B43`、提醒 `#A84B0B`、危险 `#B42D27`、中性 `#5C626C`，各配浅底。课程色：Math1 `#6C4AB6`、PHY1 `#137C8B`、CSF `#6B7A1E`、AIL `#B23A6B`、AIM `#80583A`。课程标签是实心方角，状态是浅底圆点胶囊，靠形状区分。
- 布局：72px 窄图标导航栏（底部头像 + 用户名）；保留系统标题栏，画板按窗口内容区 1280×792 画。
- 作业卡片的截止时间块按剩余时间变色：>3 天正常、1–3 天橙、<24 小时红底加粗 + 闹钟图标 + 卡片描边变红、已截止灰、未注明灰（带「手动设置」）。
- 作业工作区：顶栏合成一行（返回、课程、标题、倒计时、状态、在 Finder 中打开、刷新）；右栏提交区固定在底部，进度和结果在原位显示；丢弃改动要行内确认。

**画板**：外壳、设计基调；看板（进行中、历史、首次使用、卡片状态）；工作区（可点击原型、刚进入、编辑区各文件类型、提交面板状态、文件树与历史）。

**接下来**：C–G（文件版本历史、解决冲突、课程管理、设置、全局反馈）；之后出 antd ThemeConfig 和展示组件代码，接入时只替换渲染层的展示组件，数据/逻辑 hooks 不动。

---

## 2026-10-16 · UI 设计：文件版本历史 + 解决冲突 + 课程管理

在同一个画布上完成需求 ②C、②D、②E，源文件仍在 `design/project/`，画布按「C · 文件版本历史」「D · 解决冲突」「E · 课程管理」分页。

**定下来的设计决策**：
- 文件版本历史：左边是版本列表，最上面一项是虚线框的「当前（未提交）」，作者分「我」和「课程」。右边「查看内容」显示渲染结果；「与当前对比」把 Markdown 原文按行左右并排，删掉的行浅红、新增的行浅绿、改动的字再加深。如果当前文件有未提交的改动，恢复前底部会用橙字提醒"会被替换"。
- 解决冲突：「我的版本」用墨蓝、「课程库的版本」用青碧，左右并排。「保留我的 / 采用课程库的」放在各自那一栏的标题上，「手动编辑」放在文件标题行。手动编辑时每处冲突上方有「采用我的 · 采用课程库的 · 两个都要」，冲突标记全部处理完才能「标记为已解决」。课程库删除了文件时，按钮写明后果（留下文件 / 删除文件），并显示老师删除时的提交说明。恢复未提交修改的变体没有「放弃」，换成一句"改动不会丢"。
- 课程管理：每门课一张卡片，不用表格。有冲突或正在下载时「立即同步」不可点，并说明原因。编辑只能改课程名和课程库链接。移除前提醒本地还有未推送、未提交的改动，「同时移到废纸篓」默认不勾。
- 添加课程：多行粘贴，逐行实时识别；格式不对的行先跳过；SSH 没配置只提醒、不拦着；识别不到课程库时给一个猜测链接；下载时可以「在后台继续」。

**原型之间的连线**：看板横幅「去解决」→ 解决冲突；工作区文件右键「查看版本历史」→ 版本历史；各页导航「课程管理」→ 课程管理；首次使用页「添加课程」→ 添加课程。

**接下来**：F 设置、G 全局反馈；之后出 antd ThemeConfig 和展示组件代码。

---

## 2026-10-16 · UI 设计：设置 + 全局反馈

在同一个画布上完成需求 ②F、②G（「F · 设置」「G · 全局反馈」两页），源文件仍在 `design/project/`。

**定下来的设计决策**：
- 设置：两栏卡片（左边 GitHub 账号、SSH 密钥；右边 Git、DeepSeek、提交身份、存储位置）。除了 Token 要点「保存并验证」，其余改动自动保存。Token 先在本地检查格式（ghp_ / github_pat_ / gho_ 开头）。「上传到 GitHub」一直可点，Token 缺 `admin:public_key` 时点了才提示，并给出「打开 GitHub SSH 设置页」。SSH「测试连接」失败时显示原因（`Permission denied (publickey)`）。提交身份默认用 GitHub 的 noreply 邮箱，改过之后才出现「恢复默认」。同一个画板有「已配置 / 首次使用」两个场景（调参 `scenario`）；首次使用 = 没装 gh、GitHub 未连接、系统 Git 未安装、DeepSeek 未配置。
- 全局刷新：空闲「上次刷新 10:32」→ 刷新中「正在同步 3/5 门课」+ 顶栏底部进度细线 → 部分失败时，时间换成橙色「N 门课需要处理」按钮。弹层先列出有问题的课（失败：重试 / 详情；冲突：去解决），成功的合成一行。数据对应 `SyncResult[]`（ok / conflict / error / detail / notice）。
- 轻提示：用 antd `message`，`top: 68`（顶栏下方 12px）、`maxCount: 3`，按出现先后往下排。成功 3 秒、警告 5 秒、错误 8 秒，警告和错误可以手动关。`SyncResult.notice` 用警告提示显示。
- 错误详情弹窗：宽 560。内容是一句话标题 + 课程/作业 + 人话解释 + 小提示；「技术详情」默认收起，展开是等宽的 git 原始输出（命令、输出、时间和版本），「复制」会复制全部。主按钮按错误类型变（重试推送 / 重试同步 / 去设置）。
- 危险操作确认（撤回提交、放弃合并、移除课程）统一成：红色图标 + 问句标题 + 受影响的对象 + 后果说明，红色按钮写清动作；默认焦点在安全按钮上，Esc 取消，点遮罩不关。为此把撤回弹窗的图标从橙色改成红色，放弃合并弹窗加了"已处理 N 个冲突文件"。

**程序上要跟着改的点**（接入时做）：`useFeedback.error` 现在遇到带 detail 的错误会直接弹窗，按设计要改成在出错的位置显示，再给「查看详情」打开错误详情弹窗；RefreshButton 的弹层要把有冲突的课也列出来，不只列失败的。

**原型之间的连线**：各页侧栏的齿轮和头像 → 设置；看板首次使用「管理 / 去配置」、添加课程「去设置」→ 设置；外壳「未连接 GitHub」→ 设置·首次使用；各处「查看详情」→ 对应的错误详情画板；「应用外壳」画板可以点刷新，走完整个流程。

**接下来**：③ 交付物（antd ThemeConfig JSON + React/TS 展示组件，CSS Modules）。

---

## 2026-10-16 · UI 交付物：主题配置 + 展示组件 + 状态补充 + 深色版

完成需求 ③。代码在 `design/handoff/`（说明见那里的 README），画布新增「③ 状态补充」「③ 深色模式」两页。

**交付内容**：
- 主题：`theme/theme.light.json`、`theme/theme.dark.json`（antd 6 ThemeConfig，深色配合 `theme.darkAlgorithm`），`theme/courseColors.json`（5 门课 + 6 个备用色，浅/深两套），`theme/tokens.css`（自定义组件用的 CSS 变量，深色在 `[data-theme='dark']`）。
- 组件：AppLayout、RefreshButton、AssignmentCard、DeadlineCountdown、SubmissionStatusTag、CourseTag、FileTreeRow、SubmitPanel、HistoryTimeline、ConflictFileList、ErrorDetailDialog，TSX + CSS Modules，props 用交付要求里的数据结构，只通过回调抛事件。
- 画布：空状态 / 加载中 / 出错汇总；工作区「课程有冲突」（顶部横幅 + 提交禁用，Workspace 新增调参 `courseConflict`）；看板、工作区、冲突、设置、课程管理的深色版。

**关键点 / 坑**：
- ThemeConfig 的 token 名靠 TypeScript 校验：把 JSON 生成成 `const x = {...} satisfies ThemeConfig` 再 `tsc`，写错的键会报 TS2353（JSON import 本身不做多余属性检查）。
- CSS Modules 会把 `animation` 里引用的 keyframes 名本地化，所以每个用到转圈/骨架屏的 module 自己定义 `@keyframes`，不放在全局 tokens.css。
- 课程代号从课程 id（`owner__2026-PHY1`）取，不用显示名（会被改名）；未知课程按代号哈希到备用色。
- 深色画板由 `design/tools/to_dark.py` 生成：同一个颜色按用途分别映射（背景 / 文字图标 / 描边），例如 `#FFFFFF` 做背景变深色面、做文字保持白色；课程实心色做底色不变、做文字换成浅一档。浅色画板改了要重新生成。
- 检查命令：`cd design/handoff && ../../node_modules/.bin/tsc -p tsconfig.json`；`TZ=Asia/Shanghai npx vitest run --config design/handoff/vitest.config.mts`（Node 20，24 个渲染用例）。这两个配置只管 `design/handoff`，不进程序的 typecheck / test。

**接下来**：把 `design/handoff` 接入 `src/renderer`——换掉现有展示组件、挂上主题和 tokens.css、按 G 的设计改 `useFeedback.error` 和刷新结果弹层。

---

## 2026-10-17 · 接入 Claude Design 的 UI

**来源**：用户在 Claude Design 画布上完成 A–G 各页面 + 状态表 + 深色画板（`design/project/*.dc.html`），交付物在 `design/handoff/`（antd 6 主题 light/dark、`tokens.css`、11 个展示组件 + 试渲染测试）。

**做法**：
- 先由主控打地基：交付组件拷进 `src/renderer/src/ui/`（类型换成 `@shared/types`，24 个试渲染测试移到 `tests/ui/`），主题拷进 `src/renderer/src/theme/`，`ThemeRoot` 跟随 macOS 外观切换浅色/深色（antd ThemeConfig + `<html data-theme>`）。
- 画布文件需要设计编辑器的运行时才能显示，内置浏览器没登录 claude.ai → 写了一个极简本地渲染器 `design/tools/dc-render/`（只实现 `{{}}`/`sc-for`/`sc-if` + 逻辑类），把 39 个画板渲染成 `design/renders/*.png`（不入库）作为对照基准：`npx playwright test -c design/tools/dc-render`。
- 用 workflow 让 4 个 agent 按文件所有权并行改展示层（外壳+看板、工作区、冲突、课程+设置），每个 agent 用本地夹具（裸仓库 + `url.insteadOf`）启动应用截图、与画板逐张对照，浅色深色都看。逻辑层（hooks/store/主进程）不动。工作区 agent 中途撞到用量上限，带"继续上次的半成品"说明重跑后完成。
- 主控收尾：删掉旧组件、E2E 改用角色选择器（左侧导航 `nav()`、添加课程 `addCourseViaUi()` 两个辅助函数）、单元测试 361 个、E2E 21 个在开发版和打包版上全过。

**程序关键点 / 坑**：
- **提交后再编辑看不到"提交并推送"**：新设计里成功结果卡片替换了提交按钮区域，之前要点"知道了"才回来。改为记录成功后剩余改动的签名，改动列表一变就自动收起结果（只提交了一部分时结果保留）；有回归测试。
- 截止时间在卡片上用短写法"北京 10/18 21:00"（悬停看全文），避免本机不在北京时间时卡片多出一行。
- 错误带 git 原始输出时不再直接弹窗：先轻提示，"查看详情"打开设计里的错误详情对话框。
- Markdown 工具栏是设计里的文字按钮，驱动隐藏的 Vditor 原生工具栏（保留 IR、KaTeX、粘贴图片、快捷键）；作业 README 默认只读预览，点"编辑"才进编辑器。
- 一些 E2E 相关的文案变化：添加课程"开始添加"→"开始下载"、"下一步"→"下一步 · N 门课"；暂存冲突按钮"保留我的 / 采用更新后的"；撤回确认按钮"撤回此次提交"；版本历史恢复后按钮变"完成"。

**对照页**：设计 vs 应用逐页截图（浅色/深色）发布为私有 Artifact：https://claude.ai/artifact/WFd7BWzgiFVBRUnDtM2c9c

---

## 2026-10-17 · 收尾打磨：启动刷新的结果、推送失败详情、notice 样式、E2E 完全离线

UI 接入时各区域 agent 报告的四个小遗留，每项都有单元测试和离线 E2E 覆盖。

- **启动时自动刷新的结果**：之前只有手动刷新的结果能在顶栏弹层里看到。现在 `RefreshState.results` 带上最近一次完成的刷新里每门课的 `SyncResult`（自动、手动都算），主进程在刷新结束的 `refresh-state` 事件里发出，`getRefreshState` 也能拿到。渲染进程 `store/refresh` 只在结束事件（带 results 的那个）时更新 `results` 并让 `finished` 加一；`GlobalRefresh` 看到 `finished` 变了就用警告提示各课的 notice（手动刷新也走这一处，不再在 `onRefresh` 里单独提示）；挂载前就结束的（如重新加载页面后从 `getRefreshState` 读到的）不再提示。
- **刷新弹层**：失败/冲突那一行下面加一行灰字 notice；只有 notice 的课是新的 `kind: 'notice'` 行（橙色三角），算进「N 门课需要处理」，留到下次刷新。原因：全部同步成功时弹层打不开，notice 只剩一个 10 秒的轻提示，错过就找不到了。「其余 N 门已同步」和成功汇总也用这次的结果（之前只有手动刷新才有）。
- **推送失败的技术详情**：`SubmitResult.pushErrorDetail`（`$ git push origin HEAD:refs/heads/<分支>` + 输出），`pushWithRetry` 的三种失败都填（推送被拒、推送前合并失败、异常）；完成"远端作业库"的合并后推送失败时，`SyncResult.detail` 也带上它。渲染进程：上次推送失败的原因和原始输出从 WorkspacePage 挪进 `useSubmitPanel.lastPushError`，「查看详情」用 `ApiError(说明, detail)` 打开错误详情，技术详情里分开显示命令和输出。
- **坑**：网络命令自动加的 `--progress` 用 `\r` 原地刷新进度，错误详情按 `\n` 分行就成了一长串 `Counting objects: 3% (1/30)Counting objects: 6% …`。`GitError.detail` 现在每行只留最后一个 `\r` 之后的内容（和终端里看到的一样），`GitError.output` 不变（判断错误类型用）；同步失败的技术详情也跟着干净了。
- **notice 样式**：`useSubmitPanel` / `useCommitHistory` / `useSyncCourse` / `useConflictResolver` 的 notice 改用 `lib/feedback` 的 `warning`（10 秒，可手动关），不再用 antd 的 `message.info`。
- **E2E 完全离线**：`AppContext.githubApiBase`（默认 `https://api.github.com`），入口从环境变量 `SPRINGSENSE_GITHUB_API_BASE` 读。`preview.spec` 起一个本地桩（`GET /repos/:owner/:repo` 返回"不是 fork"），断言识别结果和桩收到的请求；`conflict-flow.spec` 指向一个占用后又关掉的本地端口，添加课程时显示"无法连接 GitHub"，手动填课程库后整个流程照常完成。`addCourseViaUi` 的第三个参数可以传正则，等指定的识别结果出现。
- **conflict-flow 新增**：重启自动刷新时，学生未提交的 `assignment-03/answer.md` 和老师新增的同名 → 警告提示 + 顶栏「1 门课需要处理」弹层里有冲突和改名说明；推送被 pre-receive 钩子拒绝 → 「查看详情」→ 技术详情里有 `$ git push …` 和 `remote:` 原始行，进度不连成一行。
- **E2E 的两个坑**：① 测试窗口常在别的窗口后面，antd 的弹出/关闭动画会停在半路——Playwright 把 opacity 为 0 的元素也算"可见"，断言照样通过，截图里却看不到。截图改用 `animations: 'disabled'`；弹层截图前再等 `ant-zoom-big` 类消失（动画第一步由脚本驱动，快进不了）。② 应用窗口启动时会抢键盘焦点：有一次课程链接末尾多了个 `n`（trace 里填的是对的，42 毫秒后点「下一步」时已多了一个字母），疑似别处打字落进了输入框，重跑通过。跑 E2E 时尽量别在这台电脑上打字。

**待用户确认**：只有 notice 时也显示「N 门课需要处理」按钮并在弹层里列一行，而设计稿里 notice 只用轻提示。如果觉得打扰，可以改成只有失败/冲突时才显示按钮（notice 仍附在那几行下面）。

**结果**：typecheck 干净；单元测试 361 → 367 全过；离线 E2E（smoke / preview / conflict-flow）10 个全过。这次没跑真实 GitHub 的 github-flow / ssh-flow，也没在打包版上跑。

---

## 2026-10-18 · 只配 SSH 也算连上 GitHub + 审查修复

**用户的 4 点**：① SSH 测通就算"已连接 GitHub"（不必再设 Token）；② 没有 Token 时，用 SSH 确认老师组织下的同名课程库并自动识别；③ 提交身份取电脑的 git 设置；④ 修正相关提示文案。

**做法**：
- `config.ssh.verifiedLogin`：测试连接成功时记下 GitHub 用户名，GitHub 明确拒绝时清掉，超时、网络错误不改。换密钥或模式时清掉。界面用 `lib/connection.ts` 的 `githubConnection(view)` 统一判断"通过 Token / SSH 连接了谁"（侧栏、引导、设置、添加课程）。
- 刷新时 `verifySshInBackground` 每次启动测一次（已测通的也测：密钥可能已从 GitHub 删除，重启后 ssh-agent 里可能没有密钥了），每次运行只测一次。部署密钥（GitHub 回 `Hi owner/repo!`）不算连上账号。
- 同名课程库：只在**没有 Token** 时猜（有 Token 以 GitHub 的回答为准）。候选组织 = 已有课程的课程库 owner，排除任何作业库的 owner（自己或同学），用 `git ls-remote` 确认能访问，最多试 3 个。界面确认过的结果连同来源一起传给 `addCourse`（`upstreamFrom`），主进程不再重新猜；记为新的 `upstreamSource: 'same-name'`，显示「自动识别（同名课程库）」。clone 后先 `git merge-base` 确认和作业库有共同历史，没有就取消关联并提示手动填写（防止合并进无关或同学的仓库）。
- 提交身份：应用里没填时显示 `git config --includes --get user.name/email` 的结果（含系统配置和 include 的文件，和提交时 git 实际用的一致），标「取自电脑的 git 设置」。连接 Token 时只在应用和电脑上都没有身份时才用 GitHub 资料补上（之前会悄悄换掉电脑上的身份）。
- 错误提示：`Permission to x denied to y` → 说明密钥属于哪个账号；SSH 连接中途断开（`Connection closed/reset` + `Could not read from remote repository`）→「连接被中断了，请稍后重试」。

**审查**（两个视角 + 逐条对抗验证，19 条，全部为中低）后修掉的：有 Token 时猜测会盖掉"不是 fork / 找不到"的警告；添加时重新猜导致界面确认过的课程库丢失、或没见过的课程库被加上；同名课程库被标成"fork 来源"；`verifiedLogin` 一旦写入就不再复核；部署密钥被当成账号；`--global` 读不到 include 的身份；连接 Token 时覆盖电脑的提交身份；没有 Token 时 404 被说成"私有仓库"（也可能是链接写错）；添加课程弹窗的"你还没连接 GitHub"与侧栏矛盾；SSH 区块的旧失败结果在后台测通后不消失；生成新密钥后立即自动测试必然报红（改为上传公钥成功后再测）；设置的 `load()` 后发先至覆盖新结果（加序号）。

---

## 2026-10-18 · 热更新 + 测试时不再弹窗

**用户的选择**：代码热更新 + 大版本提示下载新安装包；下载好后提示「重启以更新」；新子域名 homework.jiling.chat + HTTPS；私钥签名、应用验签。

**结构**：
- **启动器** `src/boot/`（`package.json` 的 main 指向 `out/main/boot.js`，随安装包发布，**不参与热更新**）：决定启动安装包自带的 `out/main/index.js`，还是 `userData/hot/<版本>/main/index.js`。只启动签名正确、兼容指纹和本安装包相同、文件哈希全对的版本。新版本 `require` 时报错 → 记为坏版本、`app.relaunch()` 回旧版本；90 秒内界面没报告就绪（`watchBoot`）→ 同样退回；同一版本连续 2 次没报告就绪也放弃。比安装包版本旧的热更新版本不再使用（装了新安装包之后）。热更新的代码通过 `NODE_PATH` 找到安装包里的 `node_modules`（内置 git）。
- **公共逻辑** `src/boot/hot.ts`（启动器和更新程序共用，只用 Node 内置模块）：`verifySigned`（Ed25519）、`verifyInstalled`、`chooseBundle`、`confirmBoot`、`markBad`、`watchBoot`，状态在 `userData/hot/state.json`（active / pending / bad / booting）。
- **更新程序** `src/main/core/updater.ts`（可被热更新）：启动 15 秒后、之后每 6 小时取 `https://homework.jiling.chat/updates/latest.json`（`SPRINGSENSE_UPDATE_URL` 可改，`off` 关闭，http 只允许本机），验签 → 版本更新 → 指纹相同则下载更新包、校验大小和 sha256、解包并逐个文件校验、从安装包复制编辑器资源（`renderer/vditor`，23MB，不进更新包）、写 `manifest.signed.json`、改名为 `hot/<版本>`、记为 pending；指纹不同则 `installer-required`（只接受 https 下载地址）。启动失败过的版本不再安装。检查失败时保留已下载好的提示。
- **界面**：顶栏「新版本 x · 重启以更新」（`ui/UpdatePill` + `components/UpdateNotice`）；设置页「关于与更新」显示当前版本和来源（安装包自带 / 在线更新 / 开发版）、检查更新、重启、下载新安装包。`AppLayout` 挂载后调 `app.reportReady()`。「重启以更新」走正常退出流程，有未保存的修改会先询问；用户取消就不重启（`will-quit` 时才 `app.relaunch()`）。
- **兼容指纹** `scripts/shell-fingerprint.mjs`：`SHELL_API`（启动器与应用代码的约定，改了要 +1）+ Electron + vditor + `dependencies` 里每个运行时依赖的版本；构建时写进 `out/main/shell.json`。
- **发布** `scripts/release-hot.mjs`（`npm run release:hot -- --version x --notes …`）：构建 → 检查指纹 → 检查应用代码 require 的外部模块都在安装包里 → 打包（`main/`（除 boot.js、shell.json）、`preload/`、`renderer/`（除 vditor）按路径排序拼接后 gzip）→ 私钥签名 → scp 到服务器，最后原子替换 `latest.json`。版本号必须比服务器上的大。`--installer <dmg>` 同时上传新安装包（大版本）。私钥 `~/.springsense-homework/update-signing.pem`（只在本机，需备份），公钥 `src/boot/updateKey.ts`。
- **服务器**：124.221.78.13 新增 nginx 站点 `/etc/nginx/sites-available/springsense-homework`（只新增，没动其他站点），根目录 `/var/www/springsense-homework/{updates,downloads}`（属主 ubuntu），`latest.json` 不缓存。**DNS 还没有 homework 的 A 记录**，等用户添加后再 `sudo certbot --nginx -d homework.jiling.chat` 上 HTTPS；在此之前应用检查更新会失败（设置页显示"检查更新失败"，不影响其他功能）。

**测试时不弹窗**：E2E 设 `SPRINGSENSE_HIDE_WINDOW=1`：窗口不显示、不占 Dock、不抢焦点、`backgroundThrottling` 关闭，截图和操作照常；`E2E_SHOW=1` 可以看着跑。设计画板渲染器（dc-render）也隐藏 Dock。

**坑**：
- electron-vite 两个入口（index、boot）共用的 `hot.ts` 被拆成 `out/main/chunks/hot-*.js`，热更新包要带上 chunks。
- 0.1.0 没有启动器和更新程序：已经装了 0.1.0 的电脑要手动装一次 0.2.0 的安装包，之后才能在线更新。
- 打包版的 dugite 从 `app.asar/node_modules` 通过 `NODE_PATH` 加载，在热更新版本里实测可用（设置页显示内置 Git 2.53.0）。

**结果**：typecheck 干净；单元测试 397 个全过（新增热更新 20 个）；开发版离线 E2E 10 个、真实 GitHub E2E 16 个（含只用 SSH 的 4 个）全过；打包版（0.2.0 dmg）离线 E2E 10 个 + 热更新 E2E（本地更新服务器：检查 → 下载 → 重启后运行 0.2.1 → 已是最新）全过。

---

## 2026-10-18 · 更新服务器上线 HTTPS，发布 0.2.0 基线

- 用户加好了 DNS A 记录 `homework.jiling.chat → 124.221.78.13`。`sudo certbot --nginx -d homework.jiling.chat --non-interactive --redirect`：证书到 2027-01-16，certbot.timer 自动续期；HTTP 301 到 HTTPS。申请前后对比了 `/etc/nginx/sites-available` 里其他 15 个文件的 sha256，没有变化（certbot 只改了 `springsense-homework`）。
- 发布了 **0.2.0 基线**（`npm run release:hot -- --version 0.2.0 --notes "首个支持在线更新的版本"`）：版本号和已安装的 0.2.0 相同，不会触发更新；目的是让 `latest.json` 存在——否则还没发过热更新时，每台装了 0.2.0 的电脑检查更新都会显示"检查更新失败（更新服务返回 404）"。以后的热更新从 0.2.1 开始。
- DNS：申请证书时阿里 DNS 还没同步，十几分钟后阿里、DNSPod、114、百度、Cloudflare、Google 都解析到 124.221.78.13。
- **独立验证**（3 个只读验证代理，44 项检查全过）：证书链、TLS 1.2/1.3（1.0/1.1 拒绝）、HTTP 301、`latest.json` 的 `Cache-Control: no-cache`、Ed25519 验签、更新包大小 / sha256 / 逐文件哈希、指纹与安装包一致；服务器 `nginx -t`、其他站点都正常响应且配置未变、`certbot renew --dry-run` 成功（第一次 dry-run 遇到 Let's Encrypt 侧的 `serverInternal`，重试通过，正式续期有 certbot.timer 多次重试）、目录不列出、路径穿越 404；打包版 0.2.0 不设 `SPRINGSENSE_UPDATE_URL`（用内置默认地址）检查更新 → 「已是最新版本」，没有下载任何东西。
- **验证后改的三处**：① 检查更新的网络错误原来直接显示英文（`fetch failed`、`The operation was aborted due to timeout`），`updateErrorMessage` 换成中文（连不上 / 超时 / 证书校验失败，附错误码）。② 更新程序原来用 Node 的 fetch，不走系统代理设置（只开系统代理、不开 TUN 的网络连不上）；`UpdaterDeps.fetch` 由入口传 Electron 的 `net.fetch`（Chromium 网络栈，走系统代理 / PAC），服务器日志里的 UA 从 `node` 变成 `… Electron/44.8.0`。GitHub API、DeepSeek 仍用 Node fetch，没动。③ 发布脚本上传更新包也先传 `.tmp` 再改名。
- 第一次发布的 0.2.0 基线和当时的安装包差一句界面文案（安装包在那次文案修改之前打的）。改完上面三处后从同一份 `out/` 重新打了 0.2.0 安装包，并用 `--no-build --force` 重发基线，**现在 `release/SpringSense Homework-0.2.0-arm64.dmg` 和线上 0.2.0 是同一份代码**。复测：单元测试 399 个、打包版 E2E 11 个（热更新这次走 net.fetch）全过，新安装包对线上地址检查更新 → 「已是最新版本」。
- 坑：`tests/foundation.test.ts` 的「慢速传输不被误杀」在整套并行跑、机器负载高时偶发失败（3 秒就被当成无响应杀掉），单独跑和重跑都通过，和这次改动无关。

---

## 2026-10-18 · 修复「慢速传输不被误杀」测试的偶发失败

- **根因**（不是 runner 的 bug）：macOS 第一次执行一个新建的可执行文件时，要排队等 XProtect 扫描；扫过之后再执行只要 5–7ms。测试每次都新写一个 ssh 桩脚本，而 runner 从 spawn 起就开始无响应计时，于是 git → sh → 桩脚本这一路还没开始输出，3 秒的无响应超时就到了。整套测试并行时多个测试文件同时新建脚本，扫描排队，再加上机器负载高，等待就到了秒级。
- **实测**（负载约 100，18 核）：12 个新脚本首次执行 0.7–1.2s，第二次起 5–7ms；10 个并发的冷桩首次输出要等 8–14.5s（全部会在 3s 被杀），先空跑过一次的桩 16–22ms；runner 每次收到输出的间隔都约 0.51s，事件循环最大延迟约 14ms，说明输出到了就会重置计时，没有被缓冲或漏掉。用一个不断新建并执行脚本的并发循环把扫描队列占满，旧测试 3/3 必现原症状（`expected 3006 to be greater than 6500`），修复后 3/3 通过。
- **修复**：`tests/foundation.test.ts` 的 `writeScript` 在脚本开头加 `[ "$1" = --warm-up ] && exit 0`，写好后先用 `--warm-up` 空跑一次，再交给 runner。runner 不改：从 spawn 起计时是对的（git/ssh 一直没有任何输出也要能被杀掉），生产环境的超时是 5 分钟，不受这几秒影响。同类风险的「被杀后等 git 退出」测试（5s 超时）也用这个 helper，一并受益。
- **未改**：worktree 里没有 `.env.local` 时，`tests/live/deepseek.live.test.ts` 在收集阶段就报错（`encrypt(undefined)`），套件显示 1 个文件失败；主 checkout 有 `.env.local`，不受影响。验证时设了占位的 `DEEPSEEK_API_KEY` 让它照常跳过。
- **结果**：整套单元测试连续 10 次全过（机器同时被其他项目的压测占满 CPU），typecheck 干净。

---

## 2026-10-18 · 添加课程的示例链接跟着连接方式走

- **用户反馈**：添加课程输入框的示例是 HTTPS 链接，可是没设 Token 时照着填 HTTPS 链接，下面马上提示「还没设置 GitHub Token」。
- **改法**：示例链接按能直接用的方式显示——设置了 Token 显示 `https://github.com/你的用户名/2026-PHY1`，没有 Token 显示 `git@github.com:你的用户名/2026-PHY1.git`（没有 Token 时 HTTPS 链接一定会提示，SSH 链接测通了就能直接下载）。第二步「课程库链接」的示例跟作业库用同一种链接（下载课程库也用同样的方式连 GitHub，自动猜的课程库也是这样）。
- E2E：输入框改用标签「粘贴你的作业库链接」定位（之前按示例文字找，示例变了就找不到）；离线的 conflict-flow 断言没有 Token 时示例是 SSH 链接，github-flow 断言有 Token 时是 HTTPS 链接，ssh-only 也断言 SSH 示例。
- **坑**：github-flow「看板显示作业」原来写死在「进行中」里找 assignment-04；测试仓库的这个作业今天截止后进了「历史作业」，测试就失败了。改成两个标签都找。
- 只改了界面代码，用户确认后作为热更新 **0.2.1** 发布（见下一条）。

---

## 2026-10-19 · 第一次真正的热更新：0.2.1

- 内容：上一条的示例链接修改（源码 e455fa5）。说明「添加课程：没有设置 GitHub Token 时，示例链接改为 SSH 链接」。
- 流程（以后照做）：① `node scripts/release-hot.mjs --version 0.2.1 --notes … --dry-run --out .tmp/hot` 构建并只在本地生成；② 本地起一个更新服务，用打包好的 0.2.0 应用（隐藏窗口、临时数据目录）走一遍：检查 → 下载好 → 重启后「当前版本 0.2.1（在线更新）」→ 新代码生效（示例链接是 SSH）→ 再查「已是最新」；③ `--no-build` 用同一份 `out/` 正式发布，上传的更新包和本地测过的逐字节相同；④ 线上复核。
- 用户自己电脑上装的就是 0.2.0（正在运行），启动 15 秒后 / 每 6 小时 / 手动「检查更新」会收到 0.2.1，顶栏出现「重启以更新」。
- 服务器上保留了 0.2.0 的更新包（没有客户端会再下载它，留着无害）。
- 线上复核（2 个只读验证代理，21 项全过）：签名、指纹、哈希、和本地实测的包逐字节相同；与 0.2.0 相比 main/、preload/ 完全没变，渲染进程只差两处示例链接；打包版按内置默认地址真实更新到 0.2.1。小问题记下待办：「重启以更新」遇到未保存修改时弹窗写的是「退出」；热更新后请求头里的版本号仍是安装包的 0.2.0。

---

## 2026-10-19 · 排查：添加课程时「GitHub 接口请求次数已达上限」，拉不到课程库

- **现象**：用户只用 SSH 添加 Math1 / PHY1 / AIL，每门课都提示「GitHub 接口请求次数已达上限，请稍后再试」，课程库没识别出来。
- **原因**（从证据推出来，没有读密钥）：
  1. 用户应用的 `config.json` 里**有** Token（`tokenSource: gh`，`v1:` 加密），但被限流的是**未登录**额度（这台电脑的出口 IP 每小时 60 次，已用完，当天的自动化测试和验证代理也在用这个 IP）；而该账号用 Token 的额度还剩 4985/5000。说明请求根本没带 Token → `getGithubToken` 解密失败后静默返回 null。早上用户截图里 HTTPS 链接提示「还没设置 GitHub Token」也对得上。
  2. 解密失败的原因：Token 是 0.1.0 用 `safeStorage`（macOS 钥匙串里的「SpringSense Homework Safe Storage」，10-17 创建）加密的；我们没有开发者证书，**每次打包的 ad-hoc 签名都不同**，新装的 0.2.0 读不到旧的钥匙串密钥（除非用户在系统弹窗里点了「允许」）。以后每装一次新安装包都会再遇到；热更新不改应用本体的签名，不受影响。
  3. 没有可用 Token 时，作业库是私有 fork，未登录的接口本来就看不到 fork 来源；第一门课也没有已知的老师组织可以猜同名仓库，所以怎样都识别不出来。
- **临时办法**：设置 → GitHub →「从 GitHub CLI (gh) 一键导入」重新保存 Token（用新版本重新加密），或者在「课程库链接」里手动填 `git@github.com:SpringSense-Innovation-Institute/<课程>.git`。
- 修复方案见下一条（用户选了前三项；自签名证书先不动）。

---

## 2026-10-19 · 0.2.2：GitHub 接口用不了时改用 SSH 读课程库；Token 读不出来时明确提示

用户确认的三项 + 用户追加的「能不能通过 SSH 读课程库」（就是同一件事）。源码 f7c1bc8，热更新 0.2.2。

- **Token 读不出来**：`githubTokenUnreadable(ctx)`（有密文但解不开）→ `SettingsView.github.tokenUnreadable`。设置页 GitHub 一栏显示「之前保存的 Token 读不出来了」（徽标「Token 需重新导入」，带「清除」按钮，只用 SSH 的人可以直接清掉）；这时不显示「第一次使用」横幅；添加课程的 HTTPS 提示、识别课程库的提示、SSH「上传到 GitHub」都改说「读不出来，请重新导入」。原因文案不写死 macOS（Windows 的 DPAPI 是别的原因）。
- **只信 GitHub 的明确回答**（`inspectCourseUrl`）：200（是 / 不是 fork）是明确的；HTTPS 链接带 Token 的 404 / 401 也算（下载时用的就是这个 Token）。其余——没有可用 Token、限流、网络错误，以及 **SSH 链接**带 Token 的 404 / 401（SSH 下载走密钥，Token 看不到或失效不说明什么）——都改用 `git ls-remote` 直接读老师组织下的同名课程库（SSH 链接走 SSH 密钥，不需要 Token，也不受接口限流）。Token 失效时即使读到了课程库，提示也保留。没有 Token 时：限流等接口错误不提，只说缺 Token；连不上网照实说「无法连接 GitHub」。
- **默认老师组织** `ctx.teacherOrgs = ['SpringSense-Innovation-Institute']`：第一门课没有别的课程可参考也能识别；已有课程的老师组织最多试 3 个，默认组织一定会试。单元测试的 `testContext` 默认传 `[]`（不访问网络），需要的用例显式打开；离线 E2E 用 `url.insteadOf` 把这个组织指到一个不存在的本地目录。
- **同名课程库的核对补全**：`verifySameNameUpstream` 从添加课程挪出来，每次同步合并课程库前也检查（添加时如果在下载中途退出，下次同步才会走到合并）；只在 `git merge-base` 退出码为 1（确实没有共同祖先）时取消关联，分支不存在等其它错误不误判。
- **审查**：3 个维度（识别逻辑 / 安全与离线 / 界面一致性）+ 每条单独反驳验证，11 条全部确认（都是低风险），全修了，见上面各项。
- **测试**：单元测试 410 个；离线 E2E 11 个（新增 token-unreadable：提示、HTTPS 提示、清除）；真实 GitHub E2E 16 个（github-flow 第一次推送遇到一次网络抖动，重跑通过）。
- **发布流程**照 0.2.1：`--dry-run` 本地生成 → 打包版 0.2.0 在本地更新到 0.2.2，并复现用户场景（配置里放一个解不开的 Token + 只配 SSH 密钥，添加真实的 `Kevinnb66699/2026-Math1`，只到识别这一步）：6 秒认出 `SpringSense-Innovation-Institute/2026-Math1` → `--no-build` 发布（与实测的包逐字节相同）→ 线上用内置默认地址再走一遍，同样通过。
- 用户自己的 0.2.0（/Applications）：手动「检查更新」→「重启以更新」后，设置页会提示 Token 读不出来，重新导入（或清除）即可；添加课程会用 SSH 自动识别课程库。

---

## 2026-10-19 · 合并 PR #1：自定义 AI 供应商（兼容 OpenAI 接口）+ 拉取模型列表

- **来源**：外部贡献者 XiaoBa-0809 的 [PR #1](https://github.com/Kevinnb66699/SpringSense-Homework/pull/1)。用户让合并；审查（3 个维度 + 每条单独反驳验证）确认 23 条问题，用户选择「在 PR 分支上修好、补上测试再合并」。修复以新提交的形式加在 PR 分支上，贡献者的原提交保留。
- **原 PR 的主要问题**：点「添加供应商」立刻切到一个空供应商（AI 识别马上停掉），空供应商删不掉也选不回来；先填名称会报错且被丢掉；残留在输入框里的 Key 可能覆盖 DeepSeek 的 Key；没有 JSON 模式开关、「测试」和提取发的请求不一样；「拉取模型列表」会把已保存的 Key 发到界面传来的任意地址；允许对外网用 http；能通过接口改官方地址；把当前供应商复制进顶层字段（退回旧版本时 Key 会发到中转站）；新功能没有测试。
- **修好后的设计**：
  - `src/main/core/aiProvider.ts`：DeepSeek 官方的 Key 和模型仍存在顶层 `deepseek.apiKeyEnc / model`（旧版本只认这几项），地址固定 `https://api.deepseek.com`；自定义供应商只存在 `deepseek.providers`；`providerId` 是当前用的。`repairAiConfig` 在启动时修复原 PR 那版写下的配置。接口地址只允许 https（本机可以 http），不能带账号密码、`?`、`#`；发请求前再校验一次。
  - `settings.ts`：`setDeepseek` 只改当前供应商（官方只能改 Key 和模型）；`addAiProvider` 全部填齐、校验通过才创建并切换（不会留下半成品）；`selectAiProvider`、`removeAiProvider`。当前供应商的地址 / 模型 / Key / JSON 模式变了就发 `assignments-changed`，提取失败记录按供应商指纹作废。自定义供应商换了主机会清掉旧 Key（不会自动发给新地址）。
  - `extractor.ts`：提取、「测试」、拉取模型都用当前供应商；「测试」和提取发同样的请求（含 `response_format`），失败时附上接口返回的错误原文，自定义供应商才提示关 JSON 模式；保存的 Key 只发给它自己保存的地址，新地址必须一起填 Key。报错都带供应商名。
  - 界面 `DeepseekSection.tsx`：「添加供应商」是一个小表单（名称、接口地址、Key、模型、JSON 模式，可先拉取模型），「保存并使用」或回车才创建，取消什么都不改；添加时收起当前供应商的输入框；自定义供应商可以改名称 / 地址 / JSON 模式、删除（先确认）；测试和拉取的结果在换了供应商或改了设置后到达就丢掉；失败的保存会改回保存的值；去掉了原 PR 里和 antd 6 主题冲突的 `!important` 样式，标签都关联到输入框。界面是在现有组件上做的，视觉细节可以按规则 4 再在 Claude Design 里调。
- **测试**：新增 `tests/aiProviders.test.ts`（19 个）和离线 E2E `e2e/ai-providers.spec.ts`（本机假 AI 接口：添加后取消、拉取模型、回车保存、测试、关 JSON 模式、清掉 Key 后输入新 Key 直接拉取再选模型、切换、删除）。单元测试 429 个、离线 E2E 12 个全过。顺手修了 `tests/live/deepseek.live.test.ts`：没有 `.env.local` 时它在跳过前就会因为加密 undefined 而报错。
- **复核**：修完后又审了两轮（逐条核对原来的 23 条 + 找新问题）。第二轮补修了 6 条部分修好的和新发现的 10 条（1 条中等：换主机时旧 Key 会自动发到新地址 → 现在换主机会清掉 Key，同一主机 http 改 https 保留）。第三轮发现第二轮界面上的一个做法（点「拉取模型列表」时保持 Key 输入框不失焦）带来了新问题（拉到的列表在 Key 保存后消失、改了地址马上拉取用的是旧地址等），改为：拉取的加载状态单独管理、只在焦点在 Key 输入框时保持焦点、输入框的保存不再挡住按钮；另外地址规范化改成反复处理直到不变，修复旧配置时保留旧版本里改过的 Key，网关的 HTML 报错只取标题。
- **坑**：`.gitignore` 里的 `src/renderer/public/vditor/` 带结尾斜杠，只忽略目录；在独立工作目录里用符号链接代替时会被 `git add` 加进去，要手动去掉。
- **没改的**：作业卡片上「配置 DeepSeek 后会自动提取」那句文案（设计组件，DeepSeek 仍是默认供应商）。
- **合并**：PR #1 以 merge commit 合并（69ea1cf），保留贡献者的原提交和修复提交。合并前几分钟另一位协作者（huangxuran2009）直接往 main 推了两个提交（cc5f53d、84c608e：作业按提交状态而不是截止时间分类），和本 PR 都改了 `assignments.ts` 但不冲突；合并后的 main 上类型检查、单元测试 429 个、离线 E2E 13 个全过。还没有作为热更新发布。

---

## 2026-10-19 · 热更新 0.2.3：自定义 AI 供应商 + 作业按提交状态分类

- **内容**（main 511e298）：PR #1 的自定义 AI 供应商（兼容 OpenAI 接口、拉取模型列表，见上一条），以及协作者 huangxuran2009 的「作业按提交状态分类」（cc5f53d、84c608e：提交过的作业进「历史作业」，没提交的即使过了截止时间也留在「进行中」）。安装包兼容指纹没变（依赖、启动器都没改），0.2.0 安装包可以直接热更新。
- **本地实测**：用 `--dry-run` 生成的包，打包版 0.2.0（隐藏窗口、临时数据目录）走和真实用户一样的路径：0.2.0 → 0.2.2（线上那份包）→ 0.2.3，两次热更新都正常；在 0.2.3 里用本机的假 AI 接口添加供应商、拉取模型、测试都正常，看板正常显示，之后「已是最新」。
- **发布**：`--no-build` 用同一份 `out/` 发布，上传的包与实测的逐字节相同，签名有效、指纹 b039f553ede75315。**线上复核**：打包版 0.2.0 用内置默认地址直接更新到 0.2.3，新功能同样正常。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

## 2026-10-19 · 课程的本地存放位置可以自由选择（复用电脑上已有的作业库）

- **起因**：用户电脑上已经有自己 clone 的作业库，原来课程只能放在 `userData/repos/<课程>`，没法复用。
- **用户的选择**：两个都做（添加课程时每门课单独选位置 + 设置里改默认存放目录）；复用的仓库尽量不动；移除用你自己文件夹的课程时只从应用里移除；已添加的课程可以改成指向已有文件夹。
- **规则**（`src/main/core/localFolder.ts` 的 `planLocalFolder`）：选的文件夹本身是这门课的仓库（看 origin 是不是同一个作业库，https / ssh 都认）→ 复用；否则看它下面以仓库名命名的子文件夹：是这门课的仓库 → 复用，不存在或是空文件夹 → 下载到这里，是别的东西 → 拒绝。另外拒绝：别的仓库、正在合并 / 变基 / 拣选、分离的 HEAD、和其它课程的文件夹重叠（按真实路径比较，macOS 的 /var 是 /private/var）。不能把课程指到任意已有的普通文件夹。
- **复用的仓库**（`Course.reused`）：不改它的 origin（课程按它 origin 的协议连接）、不写提交身份；已有指向同一个课程库的 upstream 原样用，没有才添加，指向别处时要用户勾选确认（`replaceUpstream`）才改，没填课程库时直接用它的 upstream；移除课程时永远不删；文件夹不见了不会悄悄重新下载，而是报错让用户重新选位置。在课程设置里改课程库链接时会提示「会同时改你仓库里的 upstream」。
- **下载到自己选的位置**：clone 先放到目标旁边的 `.<仓库名>.cloning`，成功后改名（同一个上级目录，不会跨磁盘改名失败）。应用自己下载的（包括改了默认目录后）移除时仍可以选移到废纸篓。
- **改已有课程的位置**（`relocateCourse`）：只能换成电脑上已有的、同一个作业库、在这门课分支上的仓库，不搬文件，原来的文件夹留着；原文件夹里还有没推送的提交 / 没提交的修改时先提醒；有自动暂存没恢复、有冲突、正在同步时拒绝（换了位置这些就找不到了）。
- **默认存放目录**（`config.reposRoot`，设置 →「存储位置」→「更改默认位置…」/「改回应用自带的位置」）：只影响之后添加的课程。
- 选择文件夹用系统对话框（`ShellOps.pickFolder`）；E2E 里用 `electronApp.evaluate` 把 `dialog.showOpenDialog` 换成返回固定路径。
- **测试**：`tests/localFolder.test.ts`（36 个）和离线 E2E `e2e/local-folder.spec.ts`（5 步：用已有仓库添加、移除不删、下载到选的文件夹 + 选错的文件夹不能开始、改默认目录、把已添加的课程换成已有仓库）。单元 465 个、离线 E2E 18 个全过。
- **审查后修正**（对抗式审查确认 32 条，主要的几条）：
  - **git 状态检查**（`repo.ts` 的 `courseRepoProblem`）：你也在终端里用的仓库，切到别的分支后应用会把那个分支的 HEAD 推到 `course.branch`（推送用的是 `HEAD:refs/heads/<branch>`）。现在提交、推送、撤回提交、同步、恢复暂存、添加后合并前都先检查：必须在这门课的分支上，没有终端里没完成的合并 / 变基 / 拣选；不对就停下来说清楚，课程卡片显示原因。对所有课程都生效（默认位置的也一样）。
  - **终端里的合并不是应用的冲突**（`foreignMerge`）：没有保存的合并冲突记录、`MERGE_HEAD` 又不是 `upstream/<分支>` 或 `origin/<分支>` 的，`getConflictState` 返回 null（否则在应用里「完成合并」会把它提交并推到作业库）。变基 / 拣选中同样不算。
  - **`planLocalFolder` 必须幂等**：界面把显示的下载位置（`<选的文件夹>/<仓库名>`）原样传给添加，原来会再拼一层或报「找不到」。现在不存在、或空的、以仓库名命名的文件夹就是下载位置本身；选了你仓库里的子文件夹就是这个仓库；按磁盘上的大小写（`realpathSync.native`）比较路径。
  - 拒绝 worktree / 子模块（`.git` 是文件，`hasMergeHead` 等看不到合并状态）和应用数据文件夹里除 `repos` 以外的位置（热更新清理会删掉 `userData/hot` 里的东西）。默认目录同样。
  - 应用自带位置（`userData/repos`）以外的课程文件夹不见了不重新下载（可能被移动了、在没插上的移动硬盘上）：状态 `not_cloned` + `moved`，卡片提示去「编辑」里重新选。
  - 复用时添加失败，把你仓库的 upstream 改回原样；你仓库原来就有的 upstream 记为「手动填写」，同名课程库核对不通过时不会删掉它；origin 只比 owner / repo（SSH 主机别名、ssh.github.com 也认）；只是大小写不同的作业库链接算已添加。
  - 课程库分支还不知道（离线改了位置）时，下一次同步 fetch 之后补上，否则永远合并不到新作业。
  - 界面：选的文件夹不能用时不能开始（原来会悄悄下载到默认位置）；仓库在非默认分支上、仓库的 upstream 和识别到的课程库不同时提示；改位置后弹窗不关、没保存的名称还在。
- **第二、三轮审查后修正**（单个审查代理 7 条 + 5 个维度的多代理审查、每条复现验证，确认 26 条，去重约 22 处）：
  - 推送用 `refs/heads/<分支>:refs/heads/<分支>` 而不是 `HEAD`（推送期间在终端里切分支也推不错）；仓库状态的问题和「文件夹找不到」用 `RepoStateError`，不记成 lastError（改好之后卡片马上恢复）。
  - **主机要对得上**（`sameRepoUrl` 的 `sameHost`）：只放过 GitHub 的 SSH 主机别名（没有点、`github.com-xxx`、`xxx.github.com`）和 ssh.github.com（github.学校.edu 这样的 GitHub Enterprise 不算）；课程链接本身用别名时按 SSH 写法比也认得出；https 的 gitee / gitlab 上同名仓库不算你的作业库（否则提交推到了镜像上，界面却显示 GitHub）。
  - 添加复用仓库后，仓库里有没提交的修改或新文件就先不自动合并（合并可能暂存它们、把挡路的文件改名，这些只在同步结果里说明）；卡片显示课程库有新提交，第一次同步时告诉你做了什么。
  - 下载到原本存在的空文件夹失败时，把应用的 clone 删掉、空文件夹还回去（留着的话重试会被当成你自己的仓库）；Finder 的 `.DS_Store` 不算文件夹里有东西；符号链接（替身）不能当下载位置；指向你仓库子文件夹的符号链接按真实路径找仓库；没有读权限、git 认为文件夹不属于当前用户（U 盘、exFAT）时给中文说明；`..notes` 这种名字的子文件夹也算在里面。
  - 第一次下载没完成就退出了应用（`courseState.pendingClone`）：下次同步接着下载，即使不在应用自带位置（上级文件夹还在才下载）。clone 一放到位就清掉这个标记（之后获取课程库失败也算下载完了），同步时发现已经是仓库也清掉；添加失败时只删「应用自己放到位的」clone（以这个标记为准），下载期间那个位置冒出来的别的东西不删。
  - **复用的课程和它们的运行状态在 config.json 里单独存为 `reusedCourses` / `reusedCourseState`**：热更新启动失败会退回旧版本代码，旧代码不认识 `reused`，看到的话会把你的仓库当成应用自己的副本（改 origin、写提交身份、可以移到废纸篓）；运行状态也分开，旧代码重新添加同一门课时删不掉它（如自动暂存）。旧代码读配置时 `...raw` 原样保留这两个字段、写回时也保留，只是看不到这些课程。读回来按 addedAt 合并回原来的顺序；旧代码又添加了同一门课的话以它为准。
  - 试过用 `git stash pop --index` 恢复自动暂存时保留你 `git add` 过的状态，复核发现索引里有别的暂存、或只在暂存里改过的文件后来又改过时会失败（自动暂存一直恢复不了），退回原来的恢复方式：暂存状态不保留，改动都在。这条路径所有用户都走，不值得冒险。
  - 清空复用课程的课程库链接时不删你仓库的 upstream 远端；扫描作业时没有课程库就不看 `upstream/`。改位置时：同步中途换了位置，结果不记到课程上；选文件夹时就检查分支和「已经是这个文件夹」（按钮不会亮）；新文件夹里有应用的自动暂存就接着记着；正在换时弹窗不能关；原来的文件夹找不到时文案不再说「还在」。
  - 界面：换文件夹或改回默认位置时，上一个文件夹的 upstream 不会带过去；仓库自己有 upstream 时不提示「没有课程库」；第一步按不分大小写判断已添加 / 重复。
- **坑**：项目里没有 Prettier 配置，`npx prettier --write` 会按默认风格（分号、双引号、80 列）把整个文件重排。这次误跑后从会话记录重放编辑恢复了原格式。不要对这个项目跑 prettier。

---

## 2026-10-23 · 热更新 0.2.4：课程的本地存放位置可以自由选择

- **内容**（main 1a3bd97）：上一条的本地存放位置功能（复用电脑上已有的作业库、每门课选位置、改默认存放目录、已添加的课程换成已有仓库），以及提交 / 推送 / 同步前的 git 状态检查。安装包兼容指纹没变（b039f553ede75315），0.2.0 安装包可以直接热更新。
- **本地实测**：`--dry-run` 生成的包，打包版 0.2.0（隐藏窗口、临时数据目录）走 0.2.0 → 0.2.3（线上那份包）→ 0.2.4；在 0.2.4 里用本地裸库扮演 GitHub、把选择文件夹的对话框换成固定路径，用「电脑上已有的仓库」添加课程：不重新下载、origin 不变、草稿还在，看板能看到作业；设置里有「更改默认位置…」；之后「已是最新」。
- **发布**：第一次运行发布命令被自动权限检查拦下（生产部署），用户确认后用 `--no-build` 发布，上传的包与实测的逐字节相同（sha256 7969f9f0…）。**线上复核**：打包版 0.2.0 用内置默认地址直接更新到 0.2.4，同样的检查全部通过。

---

## 2026-10-23 · 合并 PR #3：壁纸背景、玻璃效果、主题色、鼠标特效（不带内置场景）

- **内容**（XiaoBa-0809）：外观壁纸页（导入图片 / 视频 / Wallpaper Engine 网页和场景项目，引用原文件不复制；轮播、过渡、播放设置）、分区玻璃效果和七套 dsh 预设、Catppuccin 成套主题和自定义强调色 / 字体、鼠标点击和轨迹特效、桌宠图片；AI 供应商设置改成点「保存配置」才保存，并补了几处 Key 隔离（作者的说明见下）。壁纸默认关闭。
- **用户的决定：合代码，不带内置的「鸣潮守岸人 · 听蝶不语」场景**。它是创意工坊作品（3707759348），作者自己的说明写着公开再分发前要另行确认许可；scene.pkg 有 90 MB，进了 git 历史就去不掉、安装包也大 90 MB。去掉了 `resources/builtin-wallpapers/`、`.gitattributes`、electron-builder 的 extraResources 和安装包指纹里新加的那一项——**指纹回到 b039f553ede75315，这个 PR 的代码可以热更新到现有的 0.2.0 安装包**。「内置场景」的机制留着：文件夹存在时才显示推荐卡片，相关测试在没有资源时跳过。用 squash 合并，作者分支里带 scene.pkg 的提交不进 main 的历史。
- **审查**（5 个维度：安全 / AI 供应商 / 打包与热更新 / 壁纸核心 / 界面与性能，每条复现验证）确认 20 条，修了：
  - **安全**：网页 / 场景壁纸的脚本可以抢走键盘焦点，记下接着输入的 GitHub Token、API Key，再通过 https 发出去（在 Electron 里复现了）。两层防护，各自单独验证过：
    1. **焦点马上抢回来**（`WallpaperLayer`）：焦点一进壁纸的 iframe（顶层窗口收到 blur），下一轮就还给之前的输入框。菜单里的「粘贴」、输入法上屏都不经过按键，只能靠这一层。
    2. **按键不交给壁纸**（主进程 `before-input-event`）：焦点所在的 frame 或它的任何上级是 `sswallpaper://` 来源 / 地址时丢掉按键，通知界面把焦点还回去并提示。要按上级和来源判断：壁纸自己再建的 about:blank / srcdoc 子 frame 地址不是 sswallpaper:（第一版只看地址，复核时被这样绕过了）。
    - 壁纸的 CSP 不再允许 `https:`（不能加载网上的东西、不能 fetch / WebSocket）；WebRTC 不归 CSP 管，窗口上设了 `disable_non_proxied_udp`，只是部分限制。权限请求本来就全拒（读不了剪贴板）。iframe `tabIndex=-1`，Tab 走不进去。
    - 试过 `enableBlinkFeatures: 'BlockingFocusWithoutUserActivation'` 加 iframe 的 `focus-without-user-activation 'none'`：实测焦点照样被抢走，没用，删了。
    - E2E 用每 50 毫秒抢一次焦点的「恶意」壁纸（输入框在壁纸页面里、在它再建的空白子 frame 里两种）验证焦点一直在 Token 输入框上。测试窗口是隐藏的、没有系统焦点，按键本来就送不到页面，所以按键拦截那一层是单独去掉第一层后验证的（两种都拦下并提示；换回只看地址的旧判断，子 frame 那种拦不住）。
  - 浅色主题下默认的深色玻璃让深色字落在变暗的底上（对比度 1–3:1）：玻璃「可读性保真」默认 100；各分区缺值时用自己的默认值（页面底板的浅一些的默认值原来没生效）。
  - 自定义强调色会改全局的 `--ss-on-solid` / `colorTextLightSolid`，课程标签、危险按钮变成深字深底：新增 `--ss-on-primary`，只用在主色底上；antd 改用 Button 的 `primaryColor`。
  - 启动时源文件暂时找不到的壁纸被永久删掉 → 留着；移除正在用的壁纸会自动换成另一张 → 不换；隐藏正在用的壁纸后界面还是玻璃但后面没有壁纸 → 按实际显示的条件。
  - 页面底板 `blur(0)` 也会成为卡片 / 编辑器的模糊底，它们模糊不到壁纸 → 不模糊时不设 backdrop-filter；切换壁纸时原来那张被重新加载、新的一闪 → 两层用同一个带 key 的列表；壁纸关着也每 2 秒查一次窗口状态 → 只在显示壁纸时查。
  - 鼠标特效和桌宠要有壁纸才生效 → 页面上说明；约 35 个滑块没有无障碍名称 → `ariaLabelForHandle`；AI 设置改成手动保存后，页面顶部还写着「改动会自动保存」→ 改说明，有没保存的修改时显示「未保存」、保存按钮变主按钮；AI 区新的「测试连接」按钮和 SSH 区重名，两个真实 GitHub 的 SSH E2E 会因 Playwright 严格模式失败 → 选择器限定在 SSH 区。
  - 引擎 engine.js 里打包了 mediabunny（MPL-2.0）却只带了 webwallgl 的许可证 → 一起输出，第三方说明里列上。新依赖 webwallgl 3.0.0（MIT，没有安装脚本，单一维护者、发布不久）、mediabunny，都只在开发时安装，打进应用代码。
- **第二轮复核**（3 个维度，确认 10 条，都修了）：上面的焦点绕过（about:blank 子 frame、菜单粘贴、输入法）；WebRTC；打开壁纸时从一张没显示过的旧壁纸淡入 → 过渡按真正显示的那张算；来回切换（A → B → A）时节点被挪动、iframe 重新加载 → 两层按 id 排固定顺序、当前那张 z-index 在上；淡出的那层用的是旧参数 → 同一张换了对象也更新；日期选择器里选中的日期在浅色强调色上是白字 → DatePicker 也用强调色上的文字颜色；冲突页禁用的主按钮文字看不清 → 禁用时用 `--ss-on-solid`；源文件不见了的视频在「等视频放完再切换」时卡住轮播、提示怪编码 → 放不了就按间隔轮播，提示说明可能是文件不见了。
- **测试**：合并后单元 544 个通过（4 个跳过：内置场景 3 个 + 原有 1 个）；离线 E2E 28 个通过（跳过的是内置场景和需要真实 GitHub / SSH 的）。
- **作者在 PR 里的说明**（原来插在本文件开头，挪到这里）：
  在 `feat/macos-wallpaper-backgrounds` 合并主线 `9cb3c8e`，保留 macOS 壁纸、玻璃分区、主题色与鼠标特效，并整合作业分类和 AI 供应商修复。
  - 官方 Key/模型与自定义供应商配置分开保存，兼容早期配置迁移；编辑和保存供应商不会自动切换当前供应商，需要显式启用。
  - 模型列表请求使用正在编辑的供应商，未保存草稿不会借用官方 Key；修改接口路径或主机后需重新填写 Key，禁止请求自动重定向，并对错误中的 Key 脱敏。
  - 新增离线供应商完整流程与作业分类界面回归，继续覆盖七套玻璃预设、全局/分区继承及重启持久化、特效层级、Retina 绘制、空闲停止、迁移说明及内置听蝶不语离线播放。
  - 合并后类型检查、生产构建通过；单元测试 509 通过、1 跳过（真实 DeepSeek）；开发版与 macOS arm64 打包版端到端测试分别 21 通过、20 跳过。跳过项依赖真实 GitHub/SSH 写入环境、热更新测试环境或本机 ffmpeg，不计为通过。
  - macOS 应用 `codesign --verify --deep --strict` 与 DMG `hdiutil verify` 通过；内置场景 12 个文件在源码、Git 与安装包中逐文件 SHA-256 一致，共 91,476,481 字节。
  - 打包版三组指针效果短时抽样约 60fps，指令提交 P95 为 0.1–0.2ms，空闲绘制为 0；这不是完整 GPU 呈现耗时或复杂场景长期零掉帧保证。应用为本地 ad-hoc 签名，未进行 Apple 公证。

---

## 2026-10-24 · 修复 9 个 issue（#2 #4 #5 #6 #7 #10 #11 #12 #13）

用户的目标：合并完所有 PR 后修 issues。三个需求不明确的先问了用户：#13 要「AI 估计 + 可手动改 + 记下实际用时」；#5 要「截止提醒 + 作业备忘」；#4 / #7 要「同学已提交人数 + 只读查看」（不下载整个仓库、不改别人的仓库）。做法：分成 6 块，每块一个代理在自己的 git worktree 里开发（单元 + 离线 E2E），再各自对抗式审查、修复（确认 35 条，全修了），之后逐块合进 main（冲突都是两边各加一项，取并集），再整体复核一轮（确认 14 条，全修了）。

- **#2 「有 1 次提交还没推送 / 改动已经保存在这台电脑上」看不懂**：所有说没推送的地方都改成三句：提交只在这台电脑上、老师在 GitHub 上还看不到、点哪里上传。**根因**：课程级的 `unpushedCommits`（`origin/<分支>..HEAD`）把同步时合并进来、还没推上去的老师的提交也算进去了，学生什么都没做也会看到提示。新增 `CourseStatus.myUnpushedCommits`（这台电脑上有、作业库和课程库都没有的、我的提交；合并提交只有带手写的冲突解决时才算），界面只用它。没推送的提交不在当前作业里时，提交面板换一种说法（「这门课还有这次提交不在这个作业里……点「重试推送」会一起上传」）。
- **#12 未提交的文件要显示是哪些**：课程卡片上「查看是哪些」，点开才读（`git.localChanges`，最多 30 个文件 + 10 个提交，带总数）；作业文件夹里的文件点一下在作业里打开，已删除的打开版本历史；「去推送」打开最近一次没推送的提交所在的作业。冲突中合并进来的老师的文件不算「你改了没提交」。
- **#11 定时自动刷新**：设置 →「自动刷新」关闭 / 15 / 30（默认）/ 60 / 180 分钟（`config.autoRefreshMinutes`，可选），从上次刷新（任何一种）算起；离线、编辑器里有没保存的修改、没有窗口、正在忙时先等；睡眠停、醒来重新算；失败不弹提示。定时刷新**不重试 AI 提取失败的作业**（否则每隔一段时间就用学生自己的 Key 再发一次）。**谨慎合并**（`cautiousMerge`）：某门课没提交的文件和课程库新来的改动碰到同一个路径、或者 `git merge-tree` 预演会冲突、或者有没恢复的自动暂存、或者刷新途中编辑器里有了没保存的修改，这门课这次只获取不合并，卡片显示课程库有新提交，留给手动刷新或下次打开窗口；途中加入的普通刷新照常合并剩下的课程。
- **#10 文件、截图拖进 / 粘贴到左边的文件栏**：Finder 拖入（文件夹行 = 那个文件夹，空白 = 作业文件夹）、⌘V（Finder 拷贝的文件、截图存成「截图 2026-10-23 14.05.png」）。**坑**：Electron 44 的 clipboard 改成了异步 read() / ClipboardItem，没有 readBuffer 了，改用 Chromium 的 paste 事件；本地路径只由 preload 用 `webUtils.getPathForFile` 取，走专用 IPC，渲染进程不能指定复制电脑上的任意文件；Finder 替身（bookmark 文件，lstat 看是普通文件）要读前 16 字节认出来跳过；复制进来的文件去掉只读权限；被 .gitignore 忽略的说清楚（不会提交）；单个 >100MB、一次 >2000 项或 >1GB 不复制。没在真机上手动试过 Finder ⌘V 和真实拖入，要用户试一次。
- **#13 预计用时 + 实际用时**：卡片上「预计约 2 小时 · 已花 45 分钟」。AI 的预计是单独的小请求（`estimate.ts`，没改提取的提示词——改了会让所有已提取的作业重新提取），按「文件夹 + README + 文件列表」的哈希缓存；只给有 Key、没隐藏、进行中的作业估；可以改成自己的预计（只预填自己的，AI 的显示为占位文字，不动直接保存不会变成「你的估计」）。实际用时：打开着作业、窗口在前台、两次操作不超过 5 分钟才算（宁可少算），焦点在 PDF 预览里时用系统空闲时间判断；存在 `userData/assignment-time.json`，不进 config.json。
- **#6 一键 AI 检查**：工作区「AI 检查」：先列出会发送的内容（课程库的 README + 你改过 / 新建的文本文件，答案文件优先、数据文件排后，单个 ≤2 万字、总共 ≤6 万字、最多 40 个），第一次发给某个供应商（`供应商 id + 地址`，记在 `config.aiCheckConsent`）要同意；结果是整体结论、逐条对照（已满足 / 部分满足 / 未满足 / 无法确认）、修改建议（点文件打开）。超时 3 分钟、可以取消，各种错误有中文说明，Key 不出现在详情里。设置里 AI 那一节的副标题改成「识别作业信息、预计用时、AI 检查」。
- **#5 截止提醒 + 备忘**：主进程 Electron Notification（网页通知权限仍全拒），默认提前 1 天和 2 小时，几个提前量同时到只发一条，`config.remindersSent` 先记再发，重启不重复，应用没开时错过的补一次；点通知打开那个作业。**坑**：Node 的计时器在 Mac 睡眠时不走，醒来后旧计时器还要等睡前剩下的时间，要按钟表时间判断它过期了；醒来后等刷新结束再查（最多 1 分钟）；**真要发之前先 `fetch origin` 那几门课重新看提交状态**（窗口关着时定时刷新不跑，状态可能是几小时前的），已经交了的不发。Windows 要设 AppUserModelID，超时的通知留在操作中心、要留着引用才能点。备忘存在 `config.memos`（不放进 overrides：旧版本的 setOverride 会按它认识的字段重建手动设置），最多 500 字。E2E 绝不弹真通知（`SPRINGSENSE_FAKE_NOTIFICATIONS`）。
- **#4 / #7 同学的提交**：卡片「同学已提交 x/N」（「已提交」前加了「同学」，和自己的「已提交 · 10:32」分开），N = 课程库的 fork（不含自己），x = 和课程库比较后改到这个作业文件夹的 fork（`compare` API）。只读查看：主进程从 GitHub 读同学的文件（Token 不进渲染进程），Markdown / 代码 / 图片 / PDF 预览，标出哪些是他改的、哪些是老师的。缓存 30 分钟，并发 4，限流时退避，个别同学查不到时数字标灰。**同学的 Markdown 不能自动请求任何外部地址**（远程图片、内联样式 url()、**内嵌 SVG / MathML**——SVG 的 filter、fill 的 url()、`<image>`、`<use>`、`<animate>` 都能自己去请求，可以用来知道谁、什么时候看了他的作业），只留他作业库里的文件和 data: 图片。预览缓存 5 分钟后整个清掉，查询失败的重试从结束时算起。
- **其它**：PR #3 带来的第三方说明（dsh-wallpaper-engine、Catppuccin、webwallgl、mediabunny）也输出到 `out/main/third-party/`，热更新的用户也有；卡片底部放不下时换行；提醒设置开着但一个提前量都没选时徽标说「没选提前量」。
- **兼容**：新字段都是可选的顶层字段，旧版本原样保留；没改依赖和启动器，安装包指纹仍是 b039f553ede75315（可以热更新到 0.2.0 安装包）。
- **测试**：单元 732 个通过（4 个跳过）；离线 E2E 56 个通过（20 个跳过：真实 GitHub / SSH、热更新环境、内置场景）。

---

## 2026-10-24 · 修复：拉取模型列表后出现两个模型框

- **现象**（用户截图，线上 0.2.4）：AI 供应商设置里点「拉取模型列表」后，模型那里出现两个框：上面是可以输入的模型名，下面多出一个「从拉取的模型中选择」的下拉框。PR #1 的设计就是这样，PR #3 重写后（main）也还是两个框。
- **改法**：合成一个框（antd `AutoComplete` 套着原来的 `Input`，外观、`id`、标签都不变）：可以直接输入，拉取过之后点开就能选；框里是列表里的某个模型（或空着）时列出全部，正在输入别的时按输入筛选。
- **测试**：E2E `ai-providers.spec.ts` 改成从模型框本身选，并检查拉取后只有一个模型框。单元 732 个、离线 E2E 56 个通过。用户装的是 0.2.4，要等下一次热更新才能看到。

---

## 2026-10-24 · 热更新 0.2.5：壁纸外观（PR #3）+ 9 个 issue + 单个模型框

- **内容**（main 4884114）：PR #3 的外观壁纸 / 玻璃 / 成套主题 / 鼠标特效（不带内置场景），9 个 issue（截止提醒和备忘、AI 预计用时和实际用时、AI 检查、同学已提交人数和只读查看、定时自动刷新、文件拖进 / 粘贴到文件栏、课程卡片上看没提交的文件、「还没推送」说清楚），以及拉取模型列表后只有一个模型框。安装包兼容指纹没变（b039f553ede75315），0.2.0 安装包直接热更新；更新包 12 个文件、1612 KB，新带了 `main/wallpaper/engine.js` 和第三方说明。
- **热更新特有的风险，先查了**：新的 `sswallpaper:` 协议要在 ready 之前注册。启动器在启动时同步 `require` 热更新的 `main/index.js`（和 `hwfile:` 一样），所以没问题；壁纸引擎按 `__dirname` 从热更新目录读 `wallpaper/engine.js`。实测里都验证了。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.4（线上那份包）→ 0.2.5。在 0.2.5 里：网页壁纸在 blob 子 frame 里跑起来、图片壁纸能加载；设置里有「自动刷新」「截止提醒」；本机假 AI 接口拉取模型列表后只有一个模型框，从它里面选模型；用电脑上已有的仓库添加课程，卡片「查看是哪些」列出没提交的文件；看板正常；没有真的系统通知（`SPRINGSENSE_FAKE_NOTIFICATIONS`）；之后「已是最新」。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 90983863…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.5，同样的检查全部通过。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

### 2026-10-24 全局备忘录（替换作业备忘）+ 评审修复

**做了什么**：侧栏新增「备忘录」页（#/memos，在作业看板和课程管理之间），取代 issue #5 的作业备忘。每条备忘有标题、纯文本内容（保留换行）、完成标记（标记完成 / 取消完成，已完成的收在「已完成」里、默认收起）和可选的提醒时间，支持新建 / 编辑弹窗、删除确认和空状态。数据单独存在 userData/memos.json（version 1，临时文件 + 改名写入），不放进 config.json：频繁修改不会重写整份配置，热更新退回的 0.2.5 也完全不碰这个文件。主进程接口 memos.list / create / update / delete 会校验输入（标题 1–200 字，内容最多 2 万字，remindAt 为带时区的 ISO 或 null），每次变化 emit memos-changed，渲染进程的 zustand store 订阅后重新读取。备忘提醒由 core/memoReminders.ts 负责，和截止提醒的定时器并列，用同一套按钟表时间的判断（两次检查最多隔 15 分钟，电脑醒来后马上检查，不等刷新）。发通知前先记 remindedFor = remindAt，所以重启不重复，改了提醒时间会重新提醒，应用没开着时错过的在启动时补一条，已完成的不提醒，也不受设置里「截止提醒」开关影响。点通知会发出 open-memo 事件，打开备忘录并滚动、高亮到那一条。0.2.5 的作业备忘（config.memos）只迁移一次：每个作业一条，标题「作业标题（课程名）」，带 assignmentKey，卡片上有「打开作业」。搬过的 key 记在 memos.json 的 migrated 里，不会重复导入；config.memos 不删，因为 0.2.5 还读它。看板卡片、「写备忘」菜单、MemoModal、工作区顶栏的备忘按钟和 assignments.setMemo 都已删除。

**评审修复（为什么、关键点）**：
1. 读 memos.json 时只要不是 ENOENT 的报错（Windows 上杀毒软件或 OneDrive 占着文件时会出现 EBUSY / EPERM），原来一律当成坏文件：把文件改名为 .bak、从空列表开始，还会把删过的旧备忘重新搬回来，改名失败时甚至用空数据覆盖原文件。现在这类错误只抛「备忘录暂时读不出来」，不缓存、不写，下次调用再读。只有 JSON 解析失败或格式不对才另存为 .bak；改名失败就把读到的字节原样写成 .bak，连这一步也失败就抛错、不动原文件。原则：没留好备份之前，绝不能用空数据覆盖用户的文件。
2. 备忘提醒的定时器在一次检查出错后（例如保存「已提醒」标记失败）就没有了定时，后面的所有提醒都会漏掉。现在出错后 1 分钟重试；标记记不下来时不发通知，避免重复。
3. 到点时备忘已完成，只记下不发通知；用户后来取消完成，卡片却显示「已提醒」。现在这种情况会打上 remindSkipped 标记，卡片显示「已过（当时已完成，没有提醒）」，改一下提醒时间就会重新提醒。编辑已完成的备忘时，不再提示「保存后马上提醒」。
4. 为了热更新回退时的兼容：memos.json 里不认识的顶层字段和每条备忘上的字段原样写回，大于 1 的 version 不改小。这样以后的版本回退到这一版时，数据不会丢。
5. 迁移旧备忘时，原来每个作业 key 都完整扫描一遍那门课（每次约 9 个 git 命令）；现在一门课只扫一次，几门课并行扫。
6. 保存内容时原来整体 trim，会吃掉第一行的缩进；现在只去掉开头的空行和末尾的空白，贴进来的代码和缩进列表保持原样。

**坑**：用 vi.mock('node:fs') 做透传 mock，用计数控制失败次数，可以在 macOS 上模拟 Windows 的 EBUSY。阻塞保存的简单办法是在 memos.json.tmp 的位置建一个文件夹。antd 的 Modal 在 renderToStaticMarkup 下渲染不出来，弹窗文案的检查放在 E2E 里做。
---

## 2026-10-24 · AI 检查 / 提交面板滚不动；同学人数按班级统一

- **滚不动**（用户截图：AI 检查的「逐条对照作业要求」显示不全、右栏整个滚不动）：右栏面板的滚动区是纵向 flex，里面的分组为了圆角设了 `overflow: hidden`，flex 项默认能收缩、`overflow` 不是 visible 时最小高度为 0，于是分组被压扁、内容被裁掉，滚动区本身永远不超高，也就滚不动。给滚动区的直接子元素 `flex-shrink: 0`。提交面板是同一套结构（改动的文件很多时一样被裁），一起改了。E2E 用 12 条对照的检查结果确认整栏能滚、分组没被压扁、滚到底能看到最后一条建议（去掉修复时测试失败）。
- **同学人数不统一**（3/21、4/20、3/20）：原来 N = 这门课的 fork 数，各门课本来就不一样。用户的数据里 20 个账号 5 门课都 fork 了；knx1029、happyhqj、scp020 只在 9 月 fork 了 CSF 且从没动过，CyanTachyon 只在 AIM、Zikai311 在 AIM 和 PHY1。用户选了「按班级统一」：班级 = fork 了你**一半以上**课程（只算查到过结果的）的账号，不分大小写，各门课都用这一个 N（现在 20），x 只数班级里的。只 fork 了个别课的账号不算，同学弹窗里单独列在「不算在班级里」（照样可以点开看）。用「一半以上」而不是「全部」：刚加的新课还没几个人 fork 时不会把所有课的 N 拉低。

---

## 2026-10-24 · 热更新 0.2.6：全局备忘录 + 同学人数按班级统一 + 右栏滚动

- **内容**（main f400360）：侧栏「备忘录」页（取代作业备忘，旧备忘自动搬过来）、同学已提交人数按班级统一、AI 检查 / 提交面板滚不动的修复。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1623 KB。
- **发版前对抗式复查**（4 个方向：热更新与退回兼容、备忘数据迁移、同学人数、界面回归，每条发现再由一个人试着反驳）：热更新 / 退回、备忘数据、界面都没有确认的问题。0.2.6 从不删 config.memos，退回 0.2.5 后旧备忘还在。「退回 0.2.5 期间改的旧备忘不会再搬」被驳回：0.2.6 一旦被标为坏版本就不会再运行，这是以后版本的事，而且数据都还在。**确认一个真问题并修了**：「一半以上」在只有两门课时就是交集，新课还没人 fork 时每张卡片变成 0/0（弹窗还会说「还没有同学 fork」，把真正交了的人藏起来）。几门刚发布、只有几个人先 fork 的课也会把 N 拉成那几个人。新规则：fork 数不到最多那门课一半的课不参与计算（它的 N 照样是班级人数），参与计算的课少于 3 门、或者算出来没有人时，各门课按自己的 fork 算（和 0.2.5 一样）。用户自己的 5 门课（20–23 个 fork）不受影响，还是 x/20。补了两个单元测试（去掉修复时都失败）。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.5（线上那份包）→ 0.2.6。先在 0.2.5 卡片上写作业备忘，升级后：看板卡片 / 菜单 / 工作区顶栏都没有备忘了；备忘录里有搬来的「作业 1（2026-TEST）」，内容保留换行，「打开作业」能打开；本机假 AI 返回 12 条对照，AI 检查整栏能滚（2516 > 613）、「逐条对照」没被压扁、修改建议和最后一个发送文件都能滚到；提交面板 31 个改动文件一样能滚；新建带提醒（这一分钟）的备忘 → 一条假通知 → 在设置页点通知回到备忘录并高亮 → 标记完成；重启后不重复搬、不重复提醒，config.memos 原样；之后「已是最新」。检查脚本有个坑：用已有文件夹添加的课程记在 config.reusedCourses，不在 courses。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 f581a7f7…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.6（旧备忘直接写进 config.memos 模拟 0.2.5），同样的检查全部通过。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

## 2026-10-25 · 公式排版：行内公式的框盖住上下行文字；宽公式伸出框外、编号叠在公式上

- **现象**（用户截图）：编辑器里一段带行内公式的文字，公式各自套了一个带底色的大框，盖住了上一行文字的上半截；下面的行列式块级公式伸出了它的框。
- **原因**：块级公式的样式写成 `.vditor-ir__preview > .language-math`，想选的是编辑器里块级公式的预览（`pre.vditor-ir__preview > div.language-math`），但编辑器里行内公式的预览是 `span.vditor-ir__preview > span.language-math`，也被选中了：行内元素加上 12px 上下内边距和底色，不占行高，就画到上下行上面去了。只读预览里行内公式是 `span.language-math`、块级是 `div.language-math`，原来的 `div.language-math` 选择器没问题，所以只有编辑器有这个问题。
- **修复**（只改 `markdown.module.css`）：只给 `div.language-math` 块级公式框；框 `overflow-x: auto`，公式比正文宽时在框里横向滚动。发版前用一轮对抗式检查（表格 / 列表 / 引用 / 标题里的公式、各种高公式、`\tag`、编辑器展开源码状态、深色、窄窗口）又找出两处并修了：① macOS 的浮动滚动条不滚不显示，宽公式看起来像被截断 → 用 `::-webkit-scrollbar` 让细滚动条一直显示；滚到最右时结尾贴着框边（行内内容溢出时不算框的右内边距）→ `.katex-display` 设 `width: max-content; min-width: 100%`。② `\tag` 编号被 KaTeX 绝对定位在 `.katex-html` 右边，而 `.katex-html` 只有框那么宽，宽公式时编号叠在公式中间、滚到哪都挡着（修之前就有）→ 有编号的 `.katex-html` 改成 flex：左边一个与编号对称的空位，放得下时公式居中、编号靠右，放不下时编号排在公式后面跟着滚动（Vditor 的 `.tag` 规则 6 个类，但它不设 position，我们的 `position: static` 只需要压过 KaTeX 的 4 个类）。
- **测试**：新 E2E `e2e/math-layout.spec.ts` 用截图里的原文加一个带编号的宽公式和短公式，在作业说明预览和编辑器里按几何位置检查：画了底色的行内公式框不和段落里的文字重叠；块级公式的框不伸出正文、放不下时有看得见的滚动条、滚到两头离框边都 ≥12px、上下不被裁掉、编号滚到哪都不叠在公式上、放得下的带编号公式居中且编号靠右。修复前这些检查失败，修复后通过。

---

## 2026-10-25 · 热更新 0.2.7：公式排版修复

- **内容**（main ad5224c）：编辑器里行内公式不再套带底色的框（之前盖住上下行文字）；很宽的公式在框里横向滚动，细滚动条一直显示，两头有内边距；`\tag` 编号排在公式后面，不再叠在公式上。只改了 CSS，安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1622 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.6（线上那份包）→ 0.2.7。作业说明里和自己仓库的 answer.md 里都放用户截图里的公式加一个带编号的宽公式和短公式，用 e2e/math-layout.spec.ts 同一套几何检查：0.2.6 里问题都在（编辑器里两个行内公式的框盖住文字，宽公式伸出框外 69px、编号叠在公式上），0.2.7 里作业说明和编辑器都没有问题；备忘录页正常；之后「已是最新」。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 77c023cc…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.7，同样的检查全部通过。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

## 2026-10-25 · 从文件夹添加课程（读 .git 认出作业库和课程库）

- **起因**：用户的课程都放在自己的文件夹里（如 `~/SpringSense/Course/2026-*`），「改默认位置」只影响之后添加的课程，原来只能先粘贴链接、再一门一门「选择文件夹…」或在「编辑」里换位置。用户希望选文件夹后自动读里面的 .git，认出个人作业库和课程库，直接建立课程。
- **用户的选择**（AskUserQuestion，都是推荐项）：可以选放着几门课的上级文件夹，一次认出全部（对话框也能一次选几个）；作业库已经添加过、但放在别处的课程**改用这个文件夹**（和「编辑」→ 换位置同一套检查，课程的作业设置都还在，原来的文件夹不删）；入口放在课程页「从文件夹添加…」按钮 + 添加课程弹窗第一步。
- **主进程**（`courses.scanFolders`，只检查不改动；`app.pickFolders` 多选对话框）：
  - 选的文件夹本身是作业库（origin 认得出）→ 就是它（`direct`）；否则看**下面一层**子文件夹里的仓库（名字以 . 开头的不看，如应用下载到一半的 `.xxx.cloning`；指向仓库的符号链接也算）；下面一层没有仓库时，本身是仓库（认不出 origin）就说明原因，在某个仓库里面（如作业库里的 assignment-01）就是那个仓库（不算 direct）。**先看子文件夹**：上级文件夹自己被 `git init` 过、或在别的仓库里（家目录是 dotfiles 仓库）时，原来只会认出外面那个仓库。
  - 每个仓库按 origin 认出作业库：没添加过 → `add`（planLocalFolder 复用）；已添加、文件夹不同 → `relocate`（inspectFolder 的检查：分支、合并中等）；已经在用 → `current`；不能用 → `skip` + 原因（git 拒绝时带 `detail`，如 safe.directory 命令，界面上「查看详情」）。
  - **同一个作业库找到几份**：先全部分好类再决定——课程正在用的那份为准；否则只有一份能用就用它；能用的有好几份时一份都不用（不替你猜哪份在用，原因里列出所有位置）。原来按排序先到先得，会把课程正在用的文件夹当成「重复」、默认勾上换到旧的备份副本。
  - 返回 `teacherOwners`（已添加课程的课程库所在的组织 + 默认老师组织），界面用它判断找到的课程库像不像老师的。
- **界面**（复用添加课程弹窗第二步的课程库确认卡片）：分「新课程 · 确认对应的课程库」「已经添加的课程 · 改用这个文件夹」「不添加」三组，每项可勾选。新课程卡片：仓库里的 upstream 优先；没有 upstream 照常识别（fork 来源 / 老师组织下的同名仓库）。**默认勾选**：直接选的仓库；上级文件夹里找到的，只在课程库是老师组织下的同名仓库、或在已知老师组织下时勾上（别的开源项目 fork 不会被勾上、被合并 upstream）；没勾的说明原因（没找到课程库 / 课程库不在已知老师组织下 / 没能检测——没网、Token 问题时说真正原因）。SSH 主机别名的 origin 换成 github.com 写法再识别。换位置卡片：现在的位置 → 新位置、原来文件夹里会留下的没推送的提交 / 没提交的修改、upstream 不同要勾选确认；「不能换」（自动暂存没恢复、冲突、正在同步）按课程**现在的**状态算，同步完自动可以勾。`relocation.ts` 抽出这几条规则，「编辑」弹窗也改用它。
  - 竞态：开始后让还没回来的课程库检测作废（不会把没勾的勾上、显示一直「等待中」）；从文件夹添加时所有仓库检测完才能开始；重新扫描时不能开始；取消对话框不打断正在进行的检测。
- **测试**：`tests/localFolder.test.ts` 的 scanFolders 一组（8 个：上级文件夹分类、直接选 / 选里面的子文件夹、git init 过或在 dotfiles 仓库里的上级文件夹、符号链接、几份副本、已经在用 / 不能换 / 什么都没有、git 拒绝时的详情、变基中）；E2E `e2e/folder-add.spec.ts`：先粘贴链接添加一门课 → 课程页「从文件夹添加…」选上级文件夹 → 两门新课程（一门用仓库里的 upstream、一门认出同名课程库后自动勾上）+ 一门已添加的课程改用这个文件夹 + 不像作业库的不勾（说出 GitHub 连不上）+ 没有 origin 的跳过 → 开始后三门都用你的文件夹、你仓库的 origin 和草稿不动、原来的文件夹还在；再从弹窗第一步选一次都显示「已经在用」；取消对话框留在原处。
- **对抗式审查**（4 个方向各一个审查 + 每条一个反驳者）：16 条全部确认、去重 9 处，都已修复并补测试。**第二轮**（重放每条的场景 + 只看修复改动的回归审查）又找出：选的仓库自己 origin 认得出时仍然挡住下面一层的仓库；第三步的「改用文件夹」列表跟着课程的实时状态变（开始时不能换、后来能换了的显示一直「等待中」，正在换的课程变成「忙」时卡片消失，原来的文件夹找不到了却说「还在」）→ 开始时存一份快照，第三步按快照显示；「不添加」里的「查看详情」先弹轻提示、而且「网络共享盘」被当成网络问题（kindOf 改成 `网络(?!共享)`）；重新选择的文件夹扫描失败时第二步没有提示、原来没检测完的卡片一直在检测 → 扫描成功后才作废旧的检测，失败时留在原处并说明。**第三轮**（只看这些修复）：手动 clone、没有 upstream 的作业库里放着别的仓库时，选它反而把它丢了 → 只有家目录本身不列（它不会是作业库，检查它要对整个家目录跑 git status），别的都列；第三步「查看详情」直接打开详情；上一步 / 下一步清掉旧的扫描错误。
- 安装包兼容指纹没变（只改了热更新包里的主进程、预加载接口不变、渲染进程），可以热更新。

---

## 2026-10-25 · 热更新 0.2.8：从文件夹添加课程

- **内容**（main 36f81ae）：上一条的「从文件夹添加…」。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1629 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.7（线上那份包）→ 0.2.8。在 0.2.7 里粘贴链接添加 CCC（放在应用自带的位置，这时还没有「从文件夹添加…」按钮）；更新到 0.2.8 后在课程页「从文件夹添加…」选上级文件夹 Course/：AAA（仓库里有指向老师组织的 upstream）、BBB（认出老师组织下的同名课程库）自动勾上，CCC 默认勾上「改用这个文件夹」，dotfiles 不勾（说出 GitHub 连不上），没有 origin 的 scratch 跳过；开始后三门课都用 Course/ 里的仓库（reused），AAA 用它自己的 upstream、origin 和草稿不动，BBB 补上 upstream，CCC 原来的文件夹还在；之后「已是最新」。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 4b24d3bc…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.8，在新版本里粘贴链接添加 CCC 后做同样的检查，全部通过。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

## 2026-10-25 · 表格排版：深色下偶数行白底、代码被拆成一个字母一行、宽表格被裁掉

- **现象**（用户截图，深色主题）：参数表的偶数行是白底浅字看不清；第一列的 `--model`、`--assistant-only` 一个字母一行；说明列伸出正文被裁掉。
- **原因**（都是 Vditor 自己的表格样式和我们的覆盖打架）：① Vditor 的 `.vditor-reset table tbody tr:nth-child(2n) { background: #fff }` 比我们「行透明」的规则更具体；② 行内代码的样式是 `white-space: pre-wrap; word-break: break-word`，表格自动布局按它的最小宽度把那一列挤成一个字；③ 我们原来把表格改成 `display: table`，去掉了 Vditor 的横向滚动，单元格又是 nowrap，宽的一列就伸出正文被裁掉。预览和编辑器、浅色和深色都有。
- **修复**（`markdown.module.css` + 新的 `tableCells.ts`）：
  - 表格 `display: block; width: max-content; max-width: 100%; overflow-x: auto; overflow-y: hidden`，放不下时在表格里横向滚动，细滚动条一直显示（和块级公式一样）；所有行透明；对齐行（`:---:` / `---:`，Lute 写在 `align` 上）生效。
  - 单元格正常换行；表格里的行内代码和公式不断开。
  - 表格比正文宽时浏览器会把能换行的列挤到最窄：`markTableCells` 在预览渲染后、编辑器每次变化后（MutationObserver，只看 childList / characterData，做标记不会再触发它）给单元格做标记——7 个字以内的 `data-short` 不换行（资源、第一题、20 分），其它能换行的至少 6 个字宽（放不下要滚动时不会一个字一行；比 6 多一个字，7 个字的标签不会断成 6 + 1），有网址的 `data-url` 可以在任意位置断开（不然网址那一列占掉大半），别的链接只在一个词都放不下时断开。试过统一的 `min-width: 4em`：列多的成绩表（Q1…Q10）本来放得下也被撑宽要滚动，纯 CSS 分不出短标签和短数字，所以用标记。标记只加在界面的 DOM 上，Lute 转回 Markdown 时不会带上（E2E 查了保存的文件）。
  - 编辑器里 Vditor 每次输入都把整张 `<table>` 换成新的、从最左边开始：按键 / 输入法 / 粘贴 / 滚动时记下每张表格滚到哪，换掉后还原；滚到最右边的记成「最右边」（在最后一列打字表格变宽时跟过去）；表格数量变了（删掉、粘贴了表格）就不还原，免得位置落到别的表格上。
- **对抗式检查**（三轮，每条再由一个反驳者复现）：确认并修了——短中文标签被挤成一个字一行、行内公式在 `=` 处断开、宽表格不滚就看不到滚动条、对齐行不生效（修之前就有）；统一最小宽度让成绩表需要滚动；有文字的链接被断在单词中间（改成按单元格里有没有网址判断，编辑器里的网址不是 `<a>`）；编辑器在滚过的宽表格里打字跳回最左边；放不下的表格里最后一列被挤成一个字一行；按顺序还原滚动位置在删掉 / 粘贴表格后落到别的表格上；7 个字的标签断成 6 + 1；最右边打字时新字藏在右边外面。驳回：1024 窗口下编辑器工具条的「图片」按钮压到右栏（修之前就有，和表格无关）等。
- **测试**：新 E2E `e2e/table-layout.spec.ts`：用户截图里的参数表 + 中文资源表（网址）+ 带对齐和公式的题号表 + 8 列宽表 + 十列成绩表 + 一个词的链接，在作业说明预览和编辑器、浅色和深色下按几何位置和对比度检查（看得清、代码 / 公式 / 短标签不拆开、长单元格不被挤窄、不伸出正文、放不下时有看得见的滚动条且滚到最右看得全、对齐、成绩表不滚动、链接不拆开）；编辑器里在滚到最右边的宽表格最后一格打字，表格还在最右边，⌘S 保存的文件里有打的字、没有 data- 标记。修复前这些检查都失败。
- **坑：调试时弹出的「有未保存的修改」**：在测试应用的编辑器里打了字没保存就关闭，主进程的未保存询问会作为系统对话框弹到用户屏幕上（测试窗口是隐藏的，对话框不是），用户看到一直弹窗、关不掉。`e2e/app.ts` 的 launchApp 现在在窗口隐藏时把这个询问一律回答「不保存」（真实应用不受影响）。另外：zsh 里没匹配到的通配符（如 `rm -rf test-results/tmp-*`）会让 `&&` 链中断，后面的 `export PATH` 没执行、用错了 Node 版本构建失败、测试跑的是旧构建；CDP 的 `Debugger.pause` 会停在下一段脚本上，之后再查页面有没有反应必然超时，不能当成「卡死」的证据。

---

## 2026-10-25 · 热更新 0.2.9：表格排版修复

- **内容**（main ae88e52）：上一条的表格修复（深色下偶数行看得清、表格里的代码 / 公式 / 短标签不拆开、宽表格在表格里横向滚动不被裁掉、对齐行生效、编辑器里打字不跳回最左边）。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1631 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.8（线上那份包）→ 0.2.9。检查脚本的表格内容和检查函数由 `e2e/table-layout.spec.ts` 生成（去掉类型注解），和 E2E 同一套检查。0.2.8 里深色下查出 105 个问题（偶数行对比度 1.2、`--model` 拆成 3 行、表格伸出正文 195px 等）；0.2.9 里作业说明和编辑器、浅色和深色都没有问题；编辑器里在滚到最右边的宽表格最后一格打字，表格还在最右边，⌘S 保存的文件里有打的字、没有 data- 标记；备忘录页正常；之后「已是最新」。检查脚本和 e2e/app.ts 一样，把「有未保存的修改」询问一律回答「不保存」，不会弹到屏幕上。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 8f89403e…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.9，同样的检查全部通过。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

## 2026-10-26 · 作业工作区里的终端（macOS）

- **需求**：在编辑器界面里直接打开终端操作。用户选的方案：macOS 自带的 `script` 提供伪终端（不用 node-pty 这类原生模块，安装包兼容指纹不变、能热更新；Windows 上不显示按钮）；面板在编辑区下面，从作业文件夹开始，用用户的登录 shell（`$SHELL -il`，读 .zprofile / .zshrc，conda、python 都在 PATH 里）；离开作业页面也在后台继续跑，用户结束或退出应用时才结束，退出前有程序在跑先问。
- **主进程**（`src/main/core/terminal.ts` + `src/main/api/terminal.ts`）：
  - 启动链：`/bin/sh -c '{ cat; kill -HUP 0; } | { script -q /dev/null /bin/sh -c "$SS_INIT"; echo "$SS_EXIT$?" >&2; kill -HUP 0; }'`，`detached` 成一个进程组。node 的子进程管道在 macOS 上是 socket，`script` 不接受（tcgetattr: Operation not supported on socket），所以前面接一个 `cat`。shell 退出 → 在 stderr 写出带随机标记的退出码 → 结束整组；用户结束 → 给整组发 SIGHUP；应用崩溃 / 被强制退出 → cat 读到输入结束，同样结束整组，不留孤儿进程。
  - 改大小：SS_INIT 先打出一行带随机标记的设备名（`$(tty)`，转给界面前去掉），之后用 `stty -f 设备 rows cols`（内核给前台程序发 SIGWINCH）；SS_INIT 在 exec shell 前 `unset` 掉自己的变量。
  - 每个作业一个终端（key = `课程/作业文件夹`，打开时检查确实是已添加课程里的作业文件夹）。输出每 12 ms 攒一批发给界面（带序号），留最近 400k 字符给重新打开面板时补上，超过时从换行 / 转义序列开头处截，不截断代理对。
  - 流量控制：面板开着时界面画完一批才确认（ack）；没确认的超过 1M 字符就暂停读，降到 250k 以下再读（不然 `yes` 这类程序让 xterm 丢数据、Ctrl+C 后旧输出还要滚好几秒）；收起面板 / 离开页面 / 窗口关掉（detach）时不等确认。
  - 「有程序在跑」：`ps -o stat=,comm= -t 设备`，除了会话首进程、shell 本身、`sh`、`gitstatusd` 之外都算（后台任务、Ctrl+Z 暂停的也算）。
  - shell 的环境去掉 `ELECTRON_*`、`SPRINGSENSE_*`、`NODE_OPTIONS`，以及热更新启动器加进 NODE_PATH 的安装包路径（`.asar`）；TERM=xterm-256color。
  - 退出：窗口关闭 / ⌘Q / 没有窗口时退出（macOS 上关了窗口应用和终端还在）都先问「终端里还有程序在运行」（结束并退出 / 取消）；和「有未保存的修改」一起时先问未保存、再问终端，第一次退出就能退出；will-quit 时结束所有终端。
- **界面**：`hooks/useTerminal.ts`（xterm.js 5.5 + fit 插件，打包进渲染进程；颜色取主题 token，浅色 / 深色各一套 ANSI 色）和展示组件 `TerminalPanel.tsx` 分开。顶栏「终端」按钮（窄于 1200px 只显示图标）、⌃` 切换；面板上方的拖动条调高度（方向键也行），高度随窗口变小重新限制；重新打开 / 结束 / 收起三个按钮；每个作业面板开没开在这次运行里记着。终端里按 Ctrl+S 不再触发编辑器的保存。
- **对抗式审查**（安全 / 生命周期 / 退出与热更新 / 界面 4 个方向，每条由反驳者复现，共 19 个代理）：15 条全部确认（去重后 12 处），都已修复并补测试——结束已被回收的终端时给可能被复用的进程号发信号（kill 前检查子进程已退出）；shell 环境带着 NODE_PATH 和启动用的 SS_* 变量；没有窗口时退出不问就结束程序；后台任务和暂停的程序不算「在跑」；截留输出时截断转义序列 / 代理对；面板收起时界面一直攒输出事件；**重新打开面板时 xterm 重放旧输出、再次回答旧的终端查询（如光标位置），回答被当成输入发给现在的程序**（重放期间不转发 xterm 产生的输入）；窗口变小时终端底部（提示符那行）被裁到窗口外；终端里的 Ctrl+S 也保存编辑器；1024 宽时「终端」按钮把作业标题挤没；没有流量控制；有未保存修改时第一次 ⌘Q 什么都不发生、之后的退出又跳过终端询问。
- **第二轮**（4 个方向各一个复查代理重放上一轮的每条 + 只看修复改动，新发现的每条一个反驳者）：上一轮 15 条都已修好（busy 不算只用 shell 内建命令的 sh / zsh 脚本——如 `while :; do :; done`——是故意的：提示符插件开的子 shell 不能算「在跑」，脚本一调用外部命令就算）。新确认 4 条，都已修复：
  - 打开到一半就收起面板 / 离开页面：回复回来时界面已经没了，主进程一直等这个界面确认，程序输出 1M 字后停住 → 过期的回复也发 detach，但之后又打开过的不发（主进程先处理了那次打开，再 detach 会把它的流量控制关掉；记每个作业最近一次打开的编号，跨 hook 实例）。
  - 截留丢掉了全屏程序开头的 `ESC[?1049h`：重新打开面板时 top / vim / less 被画在普通屏幕上，退出后最后一屏留着，方向键模式、鼠标也丢了 → 截掉的部分里记下每个 DEC 私有模式（备用屏幕、光标、方向键、鼠标、焦点、括号粘贴）和小键盘模式最后的状态（`ESC c` 清空），不是默认值的补在重放的最前面。
  - 「有未保存的修改」开着时又来了 ⌘Q：退出被终端那条分支拦下（询问还开着）、什么都没问；选「不保存」后在 prompting 还没复位时调 app.quit()，又被拦下，应用不退出，quitting 一直是 true，之后单纯 ⌘W 也会问终端、结束整个应用 → resolveUnsaved 和 confirmTerminals 一样，决定之后的动作放在 prompting 复位之后；重新加载时清掉问着时被拦下的退出。
  - 点「重新打开终端」后焦点留在同一个按钮上，它原地变成了「结束终端」：接着直接打字，空格就把刚开的终端结束了 → restart 把焦点放进终端；两个按钮用不同的 key。
  - 顺带（复查的小问题）：打开请求还没回来时敲的键先记着，接上、重放完后再发（重放期间仍然不转发：分不出是用户敲的还是 xterm 的自动回答）。测试里把主进程 invoke 处理表里的 'api' 换成晚 1 秒回复 terminal.open 的版本。
- **测试**：`tests/terminal.test.ts`（10 个：输入输出 / 中文 / 标记不显示 / 改大小 / Ctrl+C / busy、重新打开是同一个终端且序号对得上、退出码和结束整组、不给回收的进程号发信号、环境、后台和暂停的任务、截留、截掉的模式补在前面、流量控制、文件夹不存在）；E2E `e2e/terminal.spec.ts`（7 个：完整流程（含重新打开后直接打字）、重放不回答旧查询、打开到一半收起面板程序不停住（面板一挂上就在 MutationObserver 里再按 ⌃`，这时 IPC 回复不可能已经到）、打开请求没回来时打的字照样发出、未保存询问开着时退出、没有窗口时退出先问、未保存 + 终端第一次退出就退出）。第二轮的 5 处修复都做了反向检查：去掉修复对应的测试失败。完整 E2E 里一次 `appearance.spec.ts` 的「动态壁纸抢不走键盘焦点」差一次采样失败（17/20，要求 18），单独重跑 8 次都通过，和终端无关。
- **坑**：
  - 测试里等的标记不能原样出现在敲进去的命令里（回显出来的命令行也有它，等到的是回显、不是输出）：用 `echo BA""CK`、`print "END_" "OF_IT"` 拆开。截留测试就是这样在机器忙时偶尔失败的。
  - 重放查询的测试一开始用 `printf '\033[6n'; read -s`：xterm 5 ms 内就回答了，这时 `read -s` 还没关回显，回答被终端回显成 `^[[3;1R`，和修复无关、加不加修复都失败。在主进程记下每次 `terminal.write` 才看出重新打开后根本没有写入；改成先 `stty -echo -icanon min 0 time 10` 再问、`cat` 读走回答。去掉修复时这个测试失败、加上通过。
  - `pgrep -f 子串` 会匹配到发起检查的 shell 自己的命令行：用 `^命令$`。窗口关掉后不能用 `page.waitForTimeout`；`app.evaluate(() => app.quit())` 可能永远不返回，不等它、等 'close' 事件。
  - launchApp 也把「终端里还有程序在运行」一律回答「结束并退出」，测试应用不会把询问弹到用户屏幕上。
- 安装包兼容指纹没变（b039f553ede75315；xterm 在 devDependencies 里，打包进渲染进程），可以热更新。

---

## 2026-10-26 · 热更新 0.2.10：作业页面里的终端

- **内容**（main d8c533b）：上一条的终端（macOS）。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1717 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.9（线上那份包，作业页面还没有「终端」按钮）→ 0.2.10。不设 `SPRINGSENSE_TERMINAL_SHELL`、去掉 LANG（和从 Finder 打开一样），用真实的登录 shell（读了 .zshrc，conda base 生效）：面板标题「zsh · 2026-TEST/assignment-01」，从作业文件夹开始（`pwd -P` 和作业文件夹一致）、中文正常、是真正的终端、NODE_PATH 里没有安装包的路径（热更新启动器加进去的已去掉）、没有 ELECTRON_* / SPRINGSENSE_* / SS_* 变量、LANG 补成 en_US.UTF-8、TERM=xterm-256color、设备名标记不显示；Ctrl+C 中断 `sleep 30`；离开作业页面再回来输出还在；浅色 / 深色截图看过；之后「已是最新」；终端里跑着 `sleep 103` 时退出先问（「sleep 还在运行，退出后它们会被结束」），取消后窗口和 sleep 都还在，确认后应用退出、sleep 结束。没有控制台错误。
  - 检查脚本的坑：面板只有十几行，长路径的开头会滚出可见区域（`.xterm-rows` 只有看得见的行），所以在 shell 里比较路径、只输出一行；`clear` 之后第一行前面没有换行，匹配要用 `(?:^|\n)`。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 67cc0c03…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.10，同样的检查全部通过。
- 用户自己电脑上的应用：手动「检查更新」→「重启以更新」，或等下一次自动检查。

---

## 2026-10-27 · 本地打包 0.2.10 安装包

- **内容**：用户要一个最新的安装包。代码和线上热更新 0.2.10 相同（main 577aae5），**安装包版本从 0.2.0 改成 0.2.10**（`package.json` / `package-lock.json`）：不改的话新装的应用显示 0.2.0，再从线上把同样的代码热更新一遍。以后的热更新版本号要比 0.2.10 大（0.2.11 起）。安装包兼容指纹没变（b039f553ede75315），已经装了 0.2.0 的电脑照常热更新，不需要这个安装包。
- **输出到单独的目录** `release/0.2.10/`（`electron-builder --mac dmg --arm64 -c.directories.output=release/0.2.10`）：`release/mac-arm64/` 留着 0.2.0 的应用，热更新实测要用它模拟同学们电脑上的 0.2.0 → 新版本。`SpringSense Homework-0.2.10-arm64.dmg`，约 170 MB，sha256 d1e4e5c8…。没有上传到服务器。
- **检查**：DMG `hdiutil verify` 通过、带 Applications 快捷方式；应用 `codesign --verify --deep --strict` 通过（ad-hoc 签名）；Info.plist 和 app.asar 里的 package.json 都是 0.2.10，shell.json 指纹 b039f553ede75315，带终端的代码、内置 git 都在。挂载 DMG 直接运行里面的应用（隐藏窗口、临时数据目录）：设置页「当前版本 0.2.10（安装包自带）」、内置 Git 可选；对线上地址检查更新 →「已是最新版本」，没有下载热更新；添加课程、打开终端（作业文件夹、中文、真终端、环境里没有 NODE_PATH 和应用自己的变量）、退出时终端里的程序一起结束。打包版热更新 E2E（`e2e/hot-update.spec.ts`，本地签一个 0.2.11 测试包、用完删掉、不上传）：新安装包下载、校验、重启后运行 0.2.11，内置 git 照常可用。这个 E2E 原来写死了安装包 0.2.0 / 热更新 0.2.1，改成从 `package.json` 和更新包目录的 `latest.json` 读版本。
- **注意（装到已有的应用上时）**：没有开发者证书，每次打包的 ad-hoc 签名都不同，新装的应用读不到旧应用存在钥匙串里的密钥（见 0.2.2 那条）：GitHub Token、AI 的 Key 要重新导入 / 填写（设置页会提示「读不出来的 Token」），除非在系统弹窗里点了「允许」。课程、作业文件、草稿都不受影响。
- **坑**：`npx asar extract-file <asar> package.json` 会把文件解到**当前目录**；在项目根目录里跑、随后 `rm package.json` 删掉了项目自己的 package.json（打包已经在这之前完成，不受影响）。用 `git checkout -- package.json` 恢复、重新改版本号。以后解 asar 里的文件先 cd 到临时目录。

---

## 2026-10-27 · 发版仓库 SpringSense-Homework-Releases

- **用户的决定**：建一个公开的发版仓库放安装包（和 Cell-War / Cell-War-Releases 一样：源码仓库私有，发版仓库公开、没有源代码，同学不用加权限就能下载）。
- **仓库** https://github.com/Kevinnb66699/SpringSense-Homework-Releases ：`README.md`（下载、系统要求 macOS 13+ / Apple 芯片、第一次打开怎么放行、应用里的自动更新、重装后 Token / Key 要重新填）、`CHANGELOG.md`（0.2.0 到 0.2.10 每一版的改动，取自每次热更新的说明）。
- **Release v0.2.10**：附件 `SpringSense-Homework-0.2.10-arm64.dmg`（上一条打的安装包，改成不带空格的文件名：GitHub 会把附件名里的空格换成点），说明里附 SHA-256 d1e4e5c8…。
- **发布前检查**：解开 app.asar 和安装包资源目录、out/ 共 1381 个文件，查 `.env.local` 里的 DeepSeek Key、热更新签名私钥、GitHub Token / `sk-` 形式的 Key、`PRIVATE KEY`：都没有。
- **发布后检查**：不登录访问仓库是公开的；从 `releases/latest/download/…` 匿名下载（HTTP 200，169,974,151 字节，90 秒）回来的 dmg 和本地 SHA-256 一致。上传 170 MB 超过 10 分钟（`gh release create` 超过命令时限被放到后台，正常完成）。
- 主仓库 README 的「打包」里记了以后发安装包的步骤。

---

## 2026-10-27 · 免费 AI：服务器上的 DeepSeek 转发，同学不用自己配模型

- **用户的决定**：不设门槛，只限额（安装包是公开的，转发地址谁都能找到；花钱的上限靠全站每天的 token 额度）；模型固定用 flash（DeepSeek 现在的 `deepseek-flash` = DeepSeek-V4.1-Flash，会先思考）；额度「适中」：每台电脑每天 60 次、全站每天 500 万 token；Key 用 `.env.local` 里现有的那个。
- **服务器**（`server/ai-relay/`，部署脚本 `scripts/deploy-ai-relay.mjs`，说明见那里的 README）：Node 20 写的小服务，不依赖第三方包，只监听 `127.0.0.1:8742`，nginx 的 `location /ai/v1/` 转过来（站点里只加了一行 include，片段在 `/etc/nginx/snippets/`）。systemd 用 DynamicUser 跑，Key 在只有 root 能读的 `/etc/springsense-ai-relay.env`，计数在 `/var/lib/springsense-ai-relay/usage.json`。
  - 只放行 `/chat/completions`：固定模型，只放行文字消息和 `response_format` / `temperature` / `max_tokens`（1024–16384：思考也算在 max_tokens 里，应用「测试连接」发的 20 会只有思考没有回答），不支持流式，一次最多 15 万字、1 MB。回答里的思考过程去掉再传回去。
  - 限额：每台电脑（应用生成的随机编号 `ss-<32 位十六进制>`，放在 Authorization 里）每天 60 次；每个 IP 每天 2000 次、每分钟 60 次、200 万 token；全站每天 500 万 token；北京时间 0 点重置。同时最多 16 个请求在等 DeepSeek，加上正在读请求体的最多 32 个。
  - 记账：按 DeepSeek 返回的实际用量；正在进行的请求先按「输入字数 + max_tokens」占着；结果不明的（超时、连接中途断了、回答读到一半）按这个估计记上、不退次数；DeepSeek 直接报错的、请求没发出去的（连不上、证书不对、本地异常）不算、退回次数。应用断开了也不停掉 DeepSeek 那边，等它算完记实际用量。退出时等 10 秒，没结束的按估计记上再保存。额度配置只认纯数字，写错（`5,000,000`、`5M`）就不启动。
  - 只记次数和 token 数，不记内容；日志每个请求一行。
- **应用**：内置供应商「免费 AI」（`aiProvider.ts`：`RELAY_ID = 'free'`，地址 `https://homework.jiling.chat/ai/v1`，模型 deepseek-flash）。选的供应商没有能用的 Key（没填、重装后读不出来）时自动用它；也可以在设置里设为当前供应商。它的「Key」是这台电脑的随机编号（`deepseek.relayDevice`，第一次用时生成）。`chosenAiProvider`（设置里改 Key、模型针对的）和 `activeAiProvider`（实际用的）分开。设置页选中它时不显示 Key / 模型 / JSON 模式，显示说明，徽标「免费」。转发服务的说明（次数用完了等）原样显示；服务停了（nginx 的错误页）说「免费 AI 暂时不能用（502）…也可以在设置里填自己的 DeepSeek Key」。AI 检查第一次要同意发给「免费 AI（homework.jiling.chat，由它转给 DeepSeek）」。
  - **没有课程库的课程不自动发给免费 AI**：作业说明读的是同学自己的仓库（可能就是答案）。列表扫描时这些作业算「没配置 AI」（按规则识别）；后台队列发请求前再看一次（中途换成免费 AI 的不发）；「重新 AI 提取」拒绝并说明，卡片上这一项不可用。填了自己的 Key 照常。
  - 测试和 E2E 默认不用免费转发（`SPRINGSENSE_AI_RELAY_URL=off`，单元测试的 `aiRelayUrl` 默认 null），要测的用例指向本地起的真转发服务。
- **实测**：flash 识别一个作业约 2.4 秒、约 1800 token（500 万 token 一天大约够识别 2700 个作业）。DeepSeek 已经没有单独的 `deepseek-chat` 模型，它成了 flash 关掉思考的别名；用它加 JSON 模式试的一次回了坏掉的 JSON（`{"ok":\`\n}\`:true}`）。应用里 DeepSeek 官方的默认模型还是 deepseek-chat，自己填 Key 的同学可能受影响，另外处理。
- **对抗式审查**（4 个方向 + 每条一个反驳者，再加一轮只看修复的复查）：确认并修了——断开 / 超时的请求退回次数、记 0 token，能绕过全站上限（最要紧）；预占只算输入没算 max_tokens；一个 IP 换着编号刷能用完全站额度；请求体在限额检查前就读进内存；额度写错时悄悄失效；停止时计数保存得太早；连接阶段失败（证书、本地异常）被当成可能已计费；没有课程库的课程把同学自己的文件自动发出去（包括后台队列中途换供应商、手动「重新 AI 提取」两条路）；服务停了时提示不清楚；AI 检查的同意提示没说会转给 DeepSeek；部署脚本改 nginx 片段失败不还原、`--set-key` 冲掉额度设置、新版起不来没有回滚、出错时不清理临时目录。
- **测试**：`tests/aiRelay.test.ts`（14 个，真起 HTTP 服务、DeepSeek 换成假的）、`tests/aiFreeRelay.test.ts`（12 个）、`tests/aiCheck.test.ts` 加 1 个、E2E `e2e/free-ai.spec.ts`（本机起真的转发服务，没填 Key 的同学打开应用作业由 AI 识别，设置页显示「免费 AI」、测试连接、次数用完了的说明）。几处关键修复做了反向检查（去掉修复测试失败）。
- **部署**（2026-10-27）：`node scripts/deploy-ai-relay.mjs --set-key`。服务器上：服务 active、DynamicUser、约 44 MB 内存；Key 文件 600 root；站点配置只多一行 include（备份在 `/home/ubuntu/springsense-homework.nginx.*.bak`）；其他网站照常 200。公网实测：没有编号 401、流式 400、`deepseek-chat` + `max_tokens: 20` 被换成 flash 和 1024、1 秒返回 `{"ok":true}`、思考过程没传回来、用量 95 记进 usage.json。本地构建的应用（不填 Key）连线上转发：3 份作业都由 AI 识别（截止时间对）、估计用时、设置里「测试连接」成功；AI 检查的同意提示写着「免费 AI（homework.jiling.chat，由它转给 DeepSeek）」，同意后 2.9 秒出结果。
- **坑**：Playwright 把测试文件转成 CommonJS，静态 import `.mjs` 报 `exports is not defined in ES module scope`，要在 beforeAll 里动态 import。完整 E2E 里 `table-layout.spec.ts` 的「成绩表不该滚动」失败是环境原因：接了鼠标后 macOS 改用常驻滚动条（测试应用里量到 15px），正文窄了，成绩表多出 6px 要滚动；悬浮滚动条时通过。这条测试对常驻滚动条不稳，另外处理。
- 安装包兼容指纹没变（b039f553ede75315），应用这边要发热更新同学们才会用上免费 AI；转发服务已经在线。

---

## 2026-10-27 · 热更新 0.2.11：免费 AI

- **内容**（main f270b87）：上一条的免费 AI（没填 Key 时通过服务器上的转发用 DeepSeek）。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1720 KB。
- **从干净的导出构建**：发布时另一个会话正在同一个工作区里改代码（DeepSeek 官方默认模型），所以用 `git archive f270b87` 导出到 scratchpad，链上 node_modules、复制 Vditor 资源，在那里 `--dry-run` 和 `--no-build` 发布，不带工作区里没提交的改动。坑：导出里没有 `src/renderer/public/`，`cp -R .../vditor .../public/` 把 vditor 复制成了 public 本身（少了一层），编辑器资源没被排除，更新包变成 544 个文件、7468 KB；先建目录再复制后恢复成 12 个文件。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录，不设 `SPRINGSENSE_AI_RELAY_URL`，用线上的转发）：0.2.0 → 0.2.10（线上那份包：没填 Key 时设置显示「未配置」、卡片显示「配置 DeepSeek 后会自动提取…」、没有调用 AI）→ 0.2.11：作业由免费 AI 识别（缓存 source = ai，截止时间对，标题变成 AI 起的「运行终端脚本」）；设置显示「免费」「当前使用：免费 AI · deepseek-flash」、没有 Key 输入框、测试连接成功；AI 检查的同意提示写着「免费 AI（homework.jiling.chat，由它转给 DeepSeek）」，同意后 5.3 秒出结果；之后「已是最新」。
- **发布**：`--no-build` 用同一份导出的 `out/`，上传的包与实测的逐字节相同（sha256 024a9be8…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.11，同样的检查全部通过（AI 检查 3.3 秒）。转发服务当天累计 24 次请求、约 1.9 万 token（都是测试）。
- 发版仓库 SpringSense-Homework-Releases 的 CHANGELOG 补上了 0.2.11。

---

## 2026-10-27 · DeepSeek 官方的默认模型改成 deepseek-flash

- **背景**：DeepSeek 的 `/models` 现在只列出 `deepseek-flash`（DeepSeek-V4.1-Flash，会先思考）和 `deepseek-v4-pro`；`deepseek-chat` 不再列出，请求它回来的是关掉思考的 flash。上一条记录里用它加 JSON 模式试过一次，回了坏掉的 JSON（`{"ok":\`\n}\`:true}`）。应用里 DeepSeek 官方的默认模型还是 deepseek-chat，自己填了 Key、没改模型的同学可能遇到「返回的内容无法解析」。
- **实测**（`.env.local` 的 Key，共 10 个请求）：deepseek-chat + JSON 模式 6 次都能解析（「只回复 json」2 次、估计用时 1 次、按真实的提取提示词识别一份 README 3 次，截止时间都对）——**坏 JSON 没有复现**；但「只回复 json」两次都回了 `{"ok":\ntrue}`，在坏掉那次插入乱码的同一个位置多了换行，关掉思考的 JSON 输出不太稳。deepseek-flash 不限 max_tokens 时 3 次都正常（识别 README 1.1–1.5 秒，思考 26–203 token）；`max_tokens: 20` 时 20 个 token 全用在思考上，`finish_reason: length`、回答是空的，但 HTTP 200——旧的「测试连接」照样会说成功。
- **决定**：别名已经不在模型列表里（DeepSeek 哪天删掉它，所有还用默认值的同学都会失败），免费 AI 也一直用 flash，所以默认改成 deepseek-flash；虽然坏 JSON 没复现，也照样改。
- **改动**：
  - `config.ts` 默认模型 `deepseek-flash`。
  - `repairAiConfig`（启动时调用）：DeepSeek 官方的模型正好是 `deepseek-chat` 的换成现在的默认值（`defaultConfig().deepseek.model`），写回配置文件；别的模型（deepseek-v4-pro、deepseek-reasoner、自定义供应商里填的 deepseek-chat）是用户自己选的，不动。早期开发版本配置的还原在前，还原出来的 deepseek-chat 也一并换掉。模型变了，提取 / 估计的失败记录会因为供应商指纹变化作废（下次刷新重试）；提取结果的缓存不含模型，不会重新发请求。
  - `testDeepseek` 的 `max_tokens` 20 → 1024：flash 的思考也算在里面，给少了只有思考没有回答（提取、估计用时、AI 检查本来就不限 max_tokens）。
  - 设置页的界面文字里没有写模型名；`docs/UI设计提示词.md` 的「默认 deepseek-chat」、`docs/SPEC.md` 里 testDeepseek 的 max_tokens 跟着改了。
- **兼容**：热更新退回旧版本时，旧版本读到的是 deepseek-flash，提取照常（不限 max_tokens）；它的「测试连接」发 20 会只有思考没有回答，但 HTTP 200，仍显示成功。
- **测试**：`tests/aiProviders.test.ts` 加 1 个（重启后官方的 deepseek-chat 换成 flash 并写回文件、Key 不变、自定义供应商的 deepseek-chat 和官方的 v4-pro / reasoner 不动；去掉迁移这一行它和早期配置还原的那条都失败）；默认模型、testDeepseek 的 max_tokens 相关断言改成新值；E2E `ai-providers.spec.ts` 的默认模型改成 deepseek-flash（跑过，通过）。`npm run typecheck`、`npx vitest run`（810 通过）。
- 没有发热更新（等用户决定）。

---

## 2026-10-27 · 热更新 0.2.12：DeepSeek 官方默认模型换成 deepseek-flash

- **内容**（main 2e60f76，另一个会话做的）：DeepSeek 已经不再单独列出 `deepseek-chat`（它成了 flash 关掉思考的别名）。新配置默认 `deepseek-flash`；启动时把官方模型正好是 `deepseek-chat` 的配置换过去，别的模型不动；「测试连接」的 max_tokens 从 20 改成 1024（推理模型的思考也算在里面）。识别和估计用时的缓存键里没有模型名，换了模型不会把已经识别过的作业重新识别一遍（只清掉失败记录）。那个会话用真 Key 发了 10 个请求，之前那次坏 JSON 没有复现。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1720 KB。
- **构建**：和 0.2.11 一样从 `git archive 2e60f76` 的干净导出构建（先建 `src/renderer/public/` 再复制 Vditor 资源）。发布前在工作区跑过类型检查和 810 个单元测试。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录，免费 AI 用线上的转发）：0.2.0 → 0.2.11（线上那份包：config.json 和设置页里 DeepSeek 官方的模型都是 deepseek-chat，免费 AI 识别作业）→ 0.2.12：两处都变成 deepseek-flash；免费 AI 照常识别作业、测试连接成功；之后「已是最新」。
- **发布**：`--no-build` 用同一份导出的 `out/`，上传的包与实测的逐字节相同（sha256 a5dbca30…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.12，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.12。

---

## 2026-10-27 · 0.2.12 安装包，发到发版仓库

- **内容**：和线上热更新 0.2.12 同一份代码（main 2e60f76）。安装包版本从 0.2.10 改成 0.2.12（`package.json` / `package-lock.json`），装好显示「0.2.12（安装包自带）」、对线上「已是最新」；以后的热更新要比 0.2.12 大（0.2.13 起）。安装包兼容指纹没变（b039f553ede75315）。
- **打包**：`electron-builder --mac dmg --arm64 -c.directories.output=release/0.2.12`（`release/mac-arm64/` 还是 0.2.0，热更新实测要用它）。`SpringSense Homework-0.2.12-arm64.dmg`，169,978,356 字节，sha256 a223bce0…。
- **检查**：Info.plist 和 app.asar 里的 package.json 都是 0.2.12、指纹对；`codesign --verify --deep --strict`、`hdiutil verify` 通过；app.asar（解到 scratchpad 里，不在项目根目录）和安装包资源共 1101 个文件里没有 DeepSeek Key、签名私钥、GitHub Token。挂载 DMG 直接运行里面的应用：「0.2.12（安装包自带）」、内置 Git、对线上「已是最新」（没下载热更新）、添加课程、免费 AI（线上转发）识别作业和测试连接、DeepSeek 官方默认模型 deepseek-flash、终端（中文）都正常。打包版热更新 E2E：本地签 0.2.13 测试包（用完删掉、不上传），新安装包下载、校验、重启后运行 0.2.13，内置 git 照常。
- **发布**：发版仓库 [v0.2.12](https://github.com/Kevinnb66699/SpringSense-Homework-Releases/releases/tag/v0.2.12)（设为 Latest，v0.2.10 留着），附件 `SpringSense-Homework-0.2.12-arm64.dmg`，说明里写了比 0.2.10 安装包新增的（免费 AI、默认模型）、安装步骤、重装后 Token / Key 要重新填、SHA-256；CHANGELOG 的 0.2.12 下补了一行安装包。不登录从 `releases/latest/download/…` 下载回来（87 秒）SHA-256 一致。

---

## 2026-10-27 · 热更新 0.2.13：免费 AI 的说明写成 @fable fan 的服务器

- **内容**（main bdac9eb，用户要求）：设置里免费 AI 的说明从「通过 SpringSense 的服务器使用 DeepSeek」改成「通过 @fable fan 的服务器使用 DeepSeek」（`e2e/free-ai.spec.ts` 跟着改）。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1719 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录，免费 AI 用线上的转发）：0.2.0 → 0.2.12（线上那份包，说明是「SpringSense 的服务器」）→ 0.2.13：说明变成「@fable fan 的服务器」、不再出现 SpringSense；免费 AI 照常识别作业、测试连接成功；之后「已是最新」。
- **发布**：`--no-build` 用同一份 `out/`（工作区干净、没有别的会话在改），上传的包与实测的逐字节相同（sha256 06655c58…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.13，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.13（之前 0.2.11 和 v0.2.12 说明里的「SpringSense 的服务器」没改）。

---

## 2026-10-27 · 手动添加作业（一次性 / 每周循环）

- **需求**：手动加作业，可以每周循环；做完点「完成」结束这一期，下一期照样出来。**用户的决定**：放在看板上和课程作业一起（按截止时间排、受课程筛选影响，不属于任何课的只在「全部」里）；这一期的截止时间一过就出现下一期；过了截止时间没点完成的「已截止」和新的一期两张卡片并存（我的理解：每个作业进行中最多两张，再早没完成的进历史标「未完成」）；只做一次性和每周（每周可以选几天，每天各是一期）。
- **数据**：`userData/manual-assignments.json`（写法同备忘录：坏文件另存 .bak、写临时文件再改名、不认识的字段和以后的版本写的作业原样写回去）。只存作业本身（名称、说明、课、规则、`since`、`carried`、完成记录）；每一期怎么摆由共用的纯函数 `src/shared/manualAssignments.ts` 的 `manualCards` 按当前时间算——看板开着时到点自己换（这一期变「已截止」、下一期冒出来），不用等刷新。主进程 `core/manualAssignments.ts`，接口 `api.manual.*`，有变化发 `manual-assignments-changed`。
  - 期的标识（完成记录按它记）：每周的用**本机的日期时间**（`2026-10-29T21:00`），电脑换了时区「周四 21:00 那期」还是同一期；一次性的用截止时刻。
  - 改规则：从现在开始算新的期（以前的不补成「未完成」）；每周改每周时上一期没完成的照样留着（`carried`）；这一期提前完成了再改时间 / 延期，完成记录挪到新规则的第一期；一次性和每周互相改时完成记录换成新标识；改规则之前完成的期照样在历史里（不能撤销，撤销了就找不回来）。课后来移除了，修改时不改课照样能保存（弹窗里显示「已移除的课程」）。
- **截止提醒**：`reminders.ts` 的检查改成一个通用的列表（课程作业 + 手动作业的这一期）。手动的这一期没完成就按同样的提前量提醒，点通知打开看板（新的 `openBoard` → `open-board` 事件，顺便把看板换回「进行中」「全部」）；发之前再看一眼（等作业库的时候可能点了完成）；每周的这一期截止时醒来一次，下一期的提醒才排得上。课程作业的提醒行为不变（原来的 20 个测试照过）。
- **界面**：看板顶部「添加作业」；`ManualAssignmentCard`（样子沿用作业卡片：课程标签或「我的」、「每周四 21:00」、名称、说明、截止倒计时、「完成」/「已完成 · 时间 · 撤销」/「这一期没完成」）；`ManualAssignmentModal`（名称、属于哪门课、每周循环（星期几 + 时间）/ 一次性、说明，下面说下一期什么时候截止；填过东西点外面、按 Esc 不关）。没有课程但有手动作业时照常显示看板（不是首次使用引导）；读手动作业失败有提示和重试。完成后的提示可以撤销。
- **对抗式审查**（4 个方向 + 反驳者，再一轮只看修复）：确认并修了——改规则时已截止的那期和历史都没了；电脑换时区后完成过的又变成没完成；每周的期滚到下一期时提醒的定时器不醒（以后的期都不提醒，最要紧）；等作业库时点了完成还发「还没点完成」；课移除后改不了；热更新退回时以后的版本写的会被删；没课时只有引导、手动作业看不见但提醒照发；读失败不提示；弹窗点外面丢内容；一次性和每周互相改、提前完成后改规则又冒出来；以及几处小问题（提示文字、两张卡片读屏名字一样、未完成的期用了「已隐藏」的虚线框、点提醒还停在筛选过的看板）。
- **测试**：`tests/manualAssignments.test.ts`（20 个：每一期的截止时间和标签、卡片的状态（这一期 / 两张并存 / 历史 / 一次性）、保存和校验、改规则的各种情况、换时区、课移除、以后的版本、坏文件、提醒（按提前量、完成了不提醒、下一期重新提醒、3 周没有别的事件也一期不漏、等作业库时点了完成））；E2E `e2e/manual-assignments.spec.ts`（添加每周的、完成 / 撤销、已截止的一次性、按课程筛选、编辑、重启后还在、删除）。提醒的两处修复做了反向检查。
- 安装包兼容指纹没变（b039f553ede75315），可以热更新。

---

## 2026-10-27 · 热更新 0.2.14：添加作业（一次性 / 每周循环）

- **内容**（main da832f2）：上一条的手动添加作业。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1732 KB。工作区干净、没有别的会话在改，直接在工作区构建。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.13（线上那份包，看板上还没有「添加作业」）→ 0.2.14：「添加作业」里选后天那一天 21:00，卡片显示「每周四 21:00」；点「完成」后从进行中收起、历史里显示「已完成 · 时间」；`manual-assignments.json` 里 1 个作业、1 条完成记录；免费 AI 的说明还是「@fable fan 的服务器」；之后「已是最新」。
- **发布**：`--no-build` 用同一份 `out/`，上传的包与实测的逐字节相同（sha256 b27387e8…）。**线上复核**：打包版 0.2.0 按内置默认地址直接更新到 0.2.14，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.14。

---

## 2026-10-30 · 热更新 0.2.15：「添加作业」按钮统一样式

- **改了什么**（main bffce9e）：看板顶栏的「添加作业」原来是自己写的按钮，用蓝字，悬停时变成蓝底蓝框，和旁边被选中的「全部」筛选一模一样，像一个被选中的筛选项，深色主题下尤其刺眼。改用共用的 `Btn`（默认样式、`sm` 28px），和「从文件夹添加…」是同一种按钮：正文颜色的字、白底（深色是卡片底色）描边，悬停只把边框加深；删掉了 `DashboardFilters.module.css` 里的 `.add`。
- **程序点**：工具栏里的操作按钮一律用 `components/courses/Btn`，不要自己写；主色（蓝底 / 蓝框）只留给「选中」状态和每页唯一的主要操作（如「添加课程」「新建备忘」）。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口）：0.2.0 → 0.2.14（线上那份包）→ 0.2.15。浅色、深色主题下都读了按钮的颜色：0.2.14 里文字是 `--ss-primary-text`、悬停底色是 `--ss-primary-tint`（就是截图里那样）；0.2.15 里文字是 `--ss-text`、悬停底色不变、边框从 `--ss-border-strong` 变成 `--ss-border-hover`，不是主色。添加每周作业、完成这一期照旧可用；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 8d58dd8e…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.15，同样的检查全部通过。安装包兼容指纹没变（b039f553ede75315）。

---

## 2026-10-31 · 修 15 个 issue（#14–#28）

- **怎么做的**：先 10 个只读调查员把每个 issue 查到代码行，不清楚的地方问了用户；再 8 个包各在自己的 worktree 里实现，每包 2 个审查（正确性 / 是否符合决定）+ 1 个核实修复；合并后 5 个方向的整体审查 + 每条一个反驳者，确认的 9 条再修。合并在 `integrate-issues` 分支上解决冲突（ClassmatesModal、WorkspacePage、assignments.ts、useWorkspace 的 import）。安装包指纹不变（b039f553ede75315），可以热更新。单元测试 830 → 976，E2E 100 通过（20 个要真 GitHub 的跳过）。
- **#25 公式**：`$` 后面紧跟数字（`$0.107\text{ m/s}^2$`）原来不算行内公式，后面的 `$` 全配错对。编辑器和只读预览共用 `markdownMath.ts` 的 `inlineDigit: true`。代价（用户接受）：同一段里两个金额 `$5 和 $10` 会被当成公式，要写 `\$`。
- **#16 编辑器按键**（`editorKeys.ts`，捕获阶段在 Vditor 前面）：列表项里 Tab / Shift+Tab 任何位置都能缩进；代码 / 公式块里 Tab 插 4 个空格；普通段落里 Tab 不跳出编辑器；⌘B/I/D/G/K 三击选中的一行只作用在这一行，跨段落的不执行并提示（原来会把几段合成一段）；⇧⌘Z 重做；⌥⌘7/8/9 不再切出 IR 模式；⌘H、⌘M 还给 macOS。**坑**：Vditor 的快捷键只对 toolbar 配置里有的按钮生效（藏起来的也算），所以加了隐藏的 indent / outdent，headings / table 的 hotkey 设成空。
- **#26 超链接**（`markdownLinks.ts` 纯函数 + `openLink.ts` followLink + `shared/externalUrl.ts`）：编辑器里 ⌘+点击打开、普通点击照常编辑；只读预览直接点。网址 / mailto 用浏览器开（主进程原来只放 https，现在 http、mailto 也放，窗口导航照样一律拦）；相对路径在当前工作区打开文件（`/` 开头按仓库根目录，和 GitHub 一样）；`#标题` 滚到标题；打不开的给提示，不再没反应。同学的作业里：他文件夹里的文件在查看器里开，别的去 GitHub。
- **#27 刷新**：其实每次都重读了整个文件夹，只是没反馈。手动刷新转圈（至少 400ms）、提示「文件列表已刷新」、失败说原因；加了请求序号，旧的慢请求不会盖掉新的。
- **#19-2**（用户选：文件栏照常打开）：有改动的文件夹第一次打开时不再自动展开，橙点还在。
- **#20 / #21 / #23 .gitignore**（用户选根目录 .gitignore）：文件夹右键、根目录行、空白处右键「新建文件 / 新建文件夹」。右键「添加到 .gitignore」写仓库根目录 `.gitignore`（`/` 开头锚定、转义 `\ * ? [` 和末尾空格，文件夹加 `/`）；提交过的文件拒绝并说明；合并冲突中、或提交过的根 `.gitignore` 被删了时也拒绝。提交作业时：工作区里有没被忽略的 `.DS_Store` 才往根 `.gitignore` 加一行 `.DS_Store`；根 `.gitignore` 有改动时在提交面板里默认勾上（即使没开「显示作业文件夹外的改动」），**单独一个提交**和作业一起推上去；`.DS_Store`、Thumbs.db、desktop.ini 不出现在提交列表、不算课程卡片上的未提交数。克隆、同步时不写 `.gitignore`（会留下永久的未提交改动、挡住合并老师的更新）。
- **#15 同学作业读不到**（4 个原因都在真实 fork 上核实过）：① 大的 PDF / 照片被固定 120 秒总超时截断，现在是等响应头 30 秒 + 30 秒没数据才算失败 + 总共 10 分钟，图片 / PDF 先 prepare 再显示（转圈、中文错误、重试、在 GitHub 上查看），同一个文件只下载一次，不看了就取消；② 文件夹里提交了 `.venv`（8400 个文件）列不出来 / 真正的作业被挤出 500 个的名单：改成一层一层列，跳过 .venv / node_modules / __pycache__ 等；③ compare 接口最多 300 个文件，提交得多的同学后面的作业算没交：满 300 时改比顶层文件夹的 tree SHA；④ 超过 5MB 的文本（数据集 CSV）不再默认打开。文本读取有自己的 2 个名额，不占列文件夹 / compare 的 4 个。
- **#14**：同学作业查看器顶栏「放大查看 / 还原」，放大后正文 15px、宽 880px，记住上次的选择。
- **#22 从文件夹导入**：往下找两层（找到仓库就不再往里找；跳过 . 开头、node_modules、家目录下的 Library；不进指向文件夹的符号链接；超过 50 个仓库说明原因）。课程页空状态两张并列的卡片（粘贴链接 / 电脑上已有作业库），引导清单也提到两种方式，添加课程弹窗第一步把「已经有作业库」放到最上面。**安全**：下面第二层找到的仓库不跑 `git status`（解压来的别人的仓库 `.git/config` 里的过滤器会运行命令）；所有 git 命令加 `-c core.fsmonitor=false`。
- **#28 备忘录**改成清单：最下面一行直接打字，回车下一条；点文字原地改，自动保存；黄色圆圈勾选（新 token `--ss-memo-check`），勾了先留在原处，离开页面后进「已完成」；按创建顺序；每行的 ⓘ 里改说明、提醒时间、打开作业、删除；删除不问、给「撤销」。**坑**：输入法组字时的回车 / 退格要忽略，不然每次确认拼音都会新建一条。数据格式没变（0.2.15 照样能读）。
- **#18 手动作业推到作业库**：选了课程的手动作业有一个「作业库里的文件夹」（默认用名称，和老师的文件夹重名加 -2），第一次「打开」时建好（带 README.md）进普通工作区，用原来的提交并推送；卡片上显示提交状态（每周的只看这一期之后交的）；不能 AI 检查（没有老师的要求）。记录里多一个可选的 `folder`，0.2.15 会原样保留。
- **#19-1 logo**：用户之后在 Claude Design 里画。应用内 logo 只在 `src/renderer/src/ui/AppLogo.tsx`（+ `.module.css`）一处，替换步骤写在它旁边；运行时 Dock 图标留了接口（有图才设）。安装包图标等有图稿后随下一个安装包加（现在 Dock / 访达里是 Electron 默认图标）。
- **#19-3**：推送成功卡片「在 GitHub 上查看」打开作业文件夹，提交号点了打开这次提交；撤回成功的提示也有。`shared/githubUrl.ts` 顺带修了 SSH 别名（`git@github-school:o/r`）链接错成 `https://github-school/...`。**#19-4**：左下角用 `github.com/<用户名>.png` 显示头像，加载失败退回首字母。
- **#17 液态玻璃**：「玻璃效果」里加「材质：磨砂 / 液态」。液态 = backdrop-filter 模糊 + SVG 边缘折射（`LiquidGlassFilter.tsx`）+ 高光，只用在导航栏、顶栏、卡片；参数都是 `wallpaper.css` 里的 `--liquid-*`，留给用户在 Claude Design 里调。只在开了壁纸时生效（和原来一样）。
- **#24 温度**：应用早就发 temperature 0，但 deepseek-flash 默认先思考，思考模式下 DeepSeek 忽略温度；用户决定不关思考，在 issue 里解释。用户另外指出同一个作业的估时差 3 小时：实测（官方 API，74 次调用）原来的提示词同一个作业 3.5–11 小时，改成让模型按参照表列出「任务 × 数量 × 每个几分钟」、由应用相加后，差距缩到原来的 1/3–1/4，原来 3 次里有 1 次给不出数的也没了。估时整体略高 7–22%（参照表里的数字是旋钮）。`ESTIMATE_PROMPT_VERSION` **没有升**（已有的估时不变；想全部重估就把它改成 '2'），老的「估不出」记录会重估一次；「重新 AI 提取」不再等估时；估时超时 60 → 120 秒（新提示词慢一些，最长 33 秒）。
- **整体审查另外修的**：同学作业里的公式出错时，KaTeX 的错误信息原来被当 HTML 插进页面（`$\color{<img src=…>}x$` 能插图片、样式，泄露谁什么时候看了）——这个在 main 上就有；不受信任的预览改用 `untrustedMath.ts` 自己渲染，出错只显示源码文字。课程卡片上手动作业文件夹里的文件可以点开。
- **没做 / 留给用户**：logo 图稿；液态玻璃的视觉参数；备忘录黄色勾的深色模式没截图看过；⇧⌘Z、⌘H、⌘M 只在 E2E 里按了（不经过 macOS 菜单），要在真应用里按一次确认；同学 markdown 里嵌的大图片下载失败仍显示成裂图。

---

## 2026-10-31 · 热更新 0.2.16：15 个 issue 的修复

- **内容**（main 3dd19e9）：上一条的 15 个 issue。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1766 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.15（线上那份包，备忘录还是「新建备忘」按钮、没有输入框）→ 0.2.16：备忘录里直接打两条、各按回车，`memos.json` 里按输入顺序两条；作业说明里的 `$0.107\text{ m/s}^2$` 显示成公式（2 个 `.katex`，没有原样的 `$0.107`）；文件栏右键作业文件夹那一行有「新建文件 / 新建文件夹」；免费 AI 的说明照旧；之后「已是最新」。**坑**：检查脚本原来按标题「作业 1」找卡片，作业说明里加了公式后免费 AI 把标题认成「加速度与高度计算」，改成按文件夹名找卡片。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 9165fe96…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.16，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.16。
- 15 个 issue 都回复了改了什么（#24 解释了温度为什么不起作用、估时怎么改的；#15 请提的人再遇到时说是哪位同学哪个作业）并关闭。

---

## 2026-10-31 · 老师评语提示 + 新版本下载好了的弹窗

- **老师的评语是怎么来的**（看了用户的真实仓库）：老师把评语文件直接推到**学生的作业库**（origin）的作业文件夹里，不在课程库里；名字不统一：AIL / CSF 的 `REVIEW.md`、`review.md`，PHY1 的 `feedback.md`，Math1 的 `批改意见.md`。同步每次都 fetch origin，但只合并课程库，所以老师推的评语在学生下一次推送之前不在本地。
- **识别规则**（`src/main/core/feedback.ts`，只读 git）：在 `origin/<分支>` 上、课程库（`upstream/<分支>`）里没有的非合并提交（老师在课程库里的提交合并进来的不算，比如作业说明）；作者不是学生自己（提交身份、仓库的 git config、GitHub 用户名和两种 noreply 邮箱、作业库所在的账号）；文件名是 feedback / review(s) / 评语 / 反馈 / 批改 / 点评（可带编号），**或者**提交说明里提到 feedback / review / grading / 评语 / 评价 / 反馈 / 批改 / 点评 / 评分（用户要求文件名和提交说明结合）；文件现在还在 origin 上，版本按 blob。用户自己提交的 `AIL/assignment-3/REVIEWS.md` 不算。在用户的 5 门课上实测（只读）认出 7 份：上面 6 份 + Math1 的 `批改意见.md`。
- **提示**：同步（手动、定时、窗口切回来）获取完之后检查；有没提示过的新评语就弹一个窗（「老师给了新的评语」，每条「查看」），**每个版本只弹一次**（「提示过」和「看过」分开记，关了不看也不会每次刷新都弹）；作业卡片上（进行中、历史作业都有）没看过时标「新评语」，看过后留一个「评语」可以再打开。**查看**是只读窗口，显示 origin 上的那一版（不读、不改本地文件），Markdown 按不受信任的内容渲染（公式、表格照常），可以「打开作业」「在 GitHub 上查看」。状态存在 `userData/feedback.json`（坏了改名 `.bak`、不认识的字段保留；旧版本不读它）。**第一次检查**（升级后、新添加的课程）把已有的都记为看过、提示过，不弹。
- **坑**：git 输出的中文路径默认带引号转义（core.quotepath），grep 中文文件名会漏掉——一开始就是这样漏了 Math1 的 `批改意见.md`；`i18n.logOutputEncoding` 不是 UTF-8 时中文提交说明会乱，读的时候指定了编码。
- **顺带发现、没改**：老师在某个作业文件夹里推了评语提交，这个作业就算「已提交」（原来的规则：origin 上课程库没有的提交碰过这个文件夹）。通常评语在提交之后才来，影响不大。
- **新版本弹窗**（`hooks/useUpdatePrompt.ts` + `ui/UpdatePromptDialog.tsx`，挂在全局布局里）：新版本下载好（或需要新安装包）时弹一次：版本号、这次更新的说明、「稍后」/「重启以更新」（「下载新安装包」）。每个版本只弹一次（localStorage 记最近 20 个版本；存不了时这次运行里也只弹一次）；**正在看设置页时不弹**（那里本来就显示着同样的说明和按钮），也算弹过了。点「稍后」后顶栏的「重启以更新」还在。**对打包检查脚本的影响**：检查脚本在设置页里点「检查更新」，所以不会被弹窗挡住；以后要在别的页面等更新时，先关弹窗。
- **测试**：`tests/feedback.test.ts`（18 + 审查后补的）、渲染层 hook 测试、`e2e/teacher-feedback.spec.ts`（老师往 origin 推评语 → 刷新 → 弹窗 → 查看 → 卡片标记、不再弹、本地仓库没动）、`e2e/update-prompt.spec.ts`（发更新状态事件：弹一次、稍后、同一版本不再弹、设置页不弹、重开应用不弹、需要新安装包）。单元测试 1018 个、E2E 106 个通过。安装包指纹不变（b039f553ede75315）。

---

## 2026-10-31 · 热更新 0.2.17：老师评语提示 + 新版本弹窗

- **内容**（main a9f90ad）：上一条的两个功能。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1782 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.16（线上那份包，在 0.2.16 里添加课程）→ 0.2.17：第一次检查评语记下 `feedback.json`（没有评语，不弹）；「老师」（别的身份）往作业库的 bare 仓库推 `assignment-01/feedback.md`，点「刷新」→ 弹出「老师给了新的评语」→「查看」打开只读窗口（公式正常显示）→ `feedback.json` 记下看过；本地仓库没动（git status 干净、本地没有这个文件）；发一个「新版本 0.2.99 已下载好」的状态事件 → 弹出更新窗口，「稍后」关掉；免费 AI 的说明照旧；之后「已是最新」。检查脚本里学生没交过作业，老师推了评语后这个作业也进了「历史作业」（上一条说的原有规则）。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 45bcf4b0…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.17，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.17。

---

## 2026-10-31 · 界面动画 + ⌘J 开关终端

- **动画**（用户选了四处都加）：时长和缓动是 `theme/tokens.css` 里的 `--ss-motion-fast`（150ms）、`--ss-motion`（200ms）、`--ss-ease`，留给用户在 Claude Design 里调；系统开了「减少动态效果」时两个时长都是 0，什么都不动。
  - **文件栏、右侧面板**：外层框的宽度在面板宽和 41px 收起条之间平滑变化（`overflow: clip`），里面的面板保持原宽度、贴着移动的边，所以看起来是滑进滑出，不会被挤扁；收起条最后淡入。`hooks/useOpenMotion.ts` 记哪个面板在动：**只有展开 / 收起时才有过渡，拖动改宽度时没有**，动画中不能拖；等 transitionend，另有定时器兜底，不会卡在「正在动」。
  - **终端**：外层框的高度动画，里面的终端一直是完整高度（滑动时 xterm 不改大小）；侧边面板动画期间终端不跟着每一帧重新 fit，结束时只 fit 一次（不然一次收起会让 shell 收到 13 次改大小）。收起终端照旧只是不显示，shell 在后台继续跑。
  - **文件树**：箭头转动；点击或 → 键展开文件夹时新出现的行淡入、滑入；超过 100 行的文件夹不做动画。收起是瞬间的（树是一整列行，做退出动画要临时留假行，会影响方向键和数行数的测试）。
  - **页面**：切换页面时内容淡入、上移 4px（antd 弹窗在内容区外面，只有它自己的动画）；开了壁纸时只移动不淡入（透明度小于 1 时毛玻璃会失效、结束时突然出现）。**卡片**：作业卡片、手动作业卡片、课程卡片悬停时上浮 1px 加阴影（只用 transform，不挤动别的）；备忘录的行在一张卡片里，不做。
- **⌘J 开关终端**（用户选：和 VS Code 的「切换面板」一样）：⌘J（Mac 以外是 Ctrl+J）和原来的 ⌃\` 都能开关终端，在窗口捕获阶段处理并拦下，Markdown 编辑器、代码编辑器、终端、文件树里都能用，不会被编辑器当成输入；**Vditor 原来 ⌘J 是插入任务列表，把这个快捷键关掉了**（按钮还在，和标题、表格一样）。另外 ⌃J 在终端外也能开关终端，**终端里的 ⌃J 照旧给 shell**（换行）。按钮提示随状态变：「在作业文件夹里打开终端（⌘J 或 ⌃\`）」/「收起终端（⌘J 或 ⌃\`）」。焦点：收起终端、展开收起面板后焦点回到原来的位置，不会掉到页面上。
- **测试**：`e2e/motion.spec.ts`（6 个：卡片悬停和页面淡入；⌘J 从 Markdown 编辑器 / 终端 / 代码编辑器开关终端且内容不变；面板最终宽度、拖动没有过渡、侧边面板收起时终端只 fit 一次；减少动态效果时都是 0s；文件树展开动画行数、方向键不受影响、大文件夹不动画；焦点回去）。`e2e/terminal.spec.ts` 里「打开到一半就收起面板」那条开了减少动态效果（不然 200ms 的收起动画会让它测不到原来的竞态）。单元测试 1018 个；E2E 112 个，主分支上连跑两遍都通过。安装包指纹不变（b039f553ede75315）。
- **没人在真屏幕上看过**：截图是隐藏窗口里把动画停在一半截的；时长、缓动可以在 tokens 里调。

---

## 2026-10-31 · 热更新 0.2.18：界面动画 + ⌘J 开关终端

- **内容**（main e02f40d）：上一条的动画和 ⌘J。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1786 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.17（线上那份包，还没有 `--ss-motion`）→ 0.2.18：`--ss-motion` 是 200ms；作业页面里按 ⌘J 打开终端（用的是本机真实的 shell，高度 240），再按一次收起；「收起文件栏」「展开文件栏」放完动画后宽度 244 → 41 → 244；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 a575ac1a…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.18，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.18。

---

## 2026-10-31 · E2E 并行跑：5 分钟 → 50 秒

- **原来**：`playwright.config.ts` 里 `workers: 1`，34 个测试文件一个一个跑，每个测试都启动自己的 Electron 应用，全部（112 个，另 20 个要真 GitHub 的跳过）约 5 分钟。所有测试加起来 288 秒，最慢的一个 15 秒。
- **现在**：`workers: '50%'`（用一半 CPU 核；这台 18 核的 Mac 上 9 个），每个测试本来就用自己的临时数据目录、本地服务器用随机端口，可以并行。同一个文件里的测试仍按顺序在一个 worker 里跑（有的文件里几个测试共用一个应用，不能开 fullyParallel）。实测：6 个 worker 62–68 秒，10 个 51 秒，`50%` 连跑三遍 49–52 秒，全部通过。排查问题时要一个一个跑：`npx playwright test --workers=1`。
- **并行压出来的一个真问题**（已修）：备忘录 ⓘ 弹层里，日期面板开着时按 Esc 只关面板、再按一下关弹层。面板开没开原来靠 antd 的 `onOpenChange` 记，但 antd **晚一帧**才通知「关上了」；机器忙的时候面板已经不见了，状态还是开着，第二下 Esc 就被忽略。改成由弹层控制面板开关（`open={pickerOpen}`），面板关上时状态一定已经是 false。用户快速按两下 Esc 也会碰到，所以是改应用、不是改测试；随下一个热更新发出去。

---

## 2026-11-01 · 窄窗口不再叠按钮；标签页记住；拖动排序

- **顶栏重叠**（用户截图：窗口窄时「编辑中」状态钉在终端 / Finder 按钮下面，新版本提示盖在它们上面）：顶栏是一个 container（`ui/AppLayout.module.css` 里写了完整的收起顺序），按页面和有没有新版本提示分别收：新版本提示先变成「图标 + 版本号」，终端 / 在 Finder 中打开只留图标，「上次刷新」「正在同步」藏起来，最后新版本提示和刷新只留图标；作业标题最先省略（至少留 8 个字）、截止时间和状态胶囊再省略，省略的都有悬停全文；课程标签最长 10 个字。其它页面（看板、备忘录、课程、外观、设置）1024 宽也放得下，不收。`e2e/header-layout.spec.ts` 在每个页面、1024–1491 的 8 个宽度、长课程名 / 长标题 / 120 个未提交文件 / 冲突 / 新版本提示下，检查顶栏每一项互不重叠、不出顶栏、省略的有提示、按钮点得到。阈值按常见内容量好的像素值，用户在 Claude Design 里改了字号、间距后要重调（常见内容的测试会在标题被省略时报错提醒）。
- **编辑器工具条重叠**（审查时发现，同一类问题）：1024 宽时编辑区只有约 370px，「表格」「图片」伸到右栏上。编辑区是 container：窄于 660px 藏起「粘贴或拖入的图片会存到 assets/」，窄于 460px 只留图标（按钮有名字和悬停提示），再窄就折到第二行。`e2e/editor-toolbar.spec.ts` 检查四种窗口 / 面板宽度下工具条按钮都在编辑区里、互不重叠。
- **标签页记住**（「只要没有大退软件，同一作业中已经打开过的文件不要自动关闭」）：主进程内存里按「课程 / 作业文件夹」记打开的标签、顺序和当前标签（`src/main/api/tabs.ts`，不写磁盘），离开作业再回来、看别的作业、关窗口再打开（macOS 应用还在）、页面重新加载都还在；⌘Q、重启更新后就没了。回来时从磁盘重新读内容（离开时没保存的照旧先自动保存 / 询问），已经删掉的文件安静地去掉；从课程卡片等带着某个文件进来时，这个文件在记住的标签之上打开；没记住的标签才默认打开作业说明。全部关掉再进来就是作业说明。
- **拖动排序**：顶部标签可以左右拖（移动 5px 才算拖，点一下照样切换，× 照样关闭，Esc 取消），拖的时候有一条插入线，标签栏滚动时也能拖；新顺序就是记住的顺序。
- **E2E 并行后压出来的备忘录 Esc 问题，这次修到根上了**：上一版让弹层控制日期面板开关还不够。加了日志才看清：测试连按两下 Esc 只隔 6ms，antd 晚一帧（机器忙时约 8ms）才通知「面板关上了」，第二下 Esc 时弹层还以为面板开着。现在关面板的那一下 Esc 在捕获阶段马上把面板记为关上，并记住这个事件，免得同一下 Esc 在冒泡阶段（React 已经重新渲染）连弹层一起关。16 个 worker 压测 96 次全过（之前 48 次失败 2 次）。**坑**：在捕获阶段 setState，React 会在冒泡阶段之前就重新渲染，冒泡阶段的处理函数看到的是新状态。
- 单元测试 1031 个；E2E 130 个（另 20 个要真 GitHub 的跳过），并行连跑两遍都通过，每遍约 66 秒。安装包指纹不变（b039f553ede75315）。

---

## 2026-11-01 · 热更新 0.2.19：窄窗口不叠按钮、标签页记住、拖动排序

- **内容**（main 868b1ac）：上一条的改动。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1792 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.18（线上那份包）→ 0.2.19：窗口调到最窄 1024、顶栏有新版本提示时，作业页面顶栏 10 项互不重叠（终端、Finder、新版本提示都收成图标）；作业里打开 notes.md、把它的标签拖到 README.md 前面，回看板再进来，顺序还是 notes.md、README.md，当前标签还是 notes.md；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 52a6f54c…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.19，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.19。

---

## 2026-11-01 · 备忘录插图片 + 第一次打勾问要不要自动排序

- **图片**（用户选：直接显示在列表里这一行下面）：在一行的标题里粘贴图片、把图片文件拖到这一行上，或点这一行上的「添加图片」（ⓘ 里也有）选文件；缩略图一排显示在这一行下面（完成的变淡），点开看大图、可以「删除这张图片」（不问、给撤销）。文件只存在这台电脑上：`userData/memo-images/<备忘 id>/<随机名>.<类型>`，备忘记录多一个可选的 `images`（文件名列表）。主进程看文件头认类型（PNG / JPG / GIF / WebP），HEIC 说明要先导出成 JPEG；每张最多 20 MB、每条最多 20 张。图片走已有的 `hwfile://memo/<id>/<名字>`：只有这条备忘存在、列着这个文件名、名字符合格式、不是符号链接才给，CSP 不用改。
- **删除 + 撤销**改成真正恢复原来那条（新的 `api.memos.restore`：同一个 id、原来的位置、图片、提醒状态、「打开作业」）：主进程在内存里留 60 秒，图片文件这段时间不删。原来的撤销是在最后新建一条，带不回图片和「打开作业」。启动时清理：备忘已经不在的图片文件夹、备忘没列的文件删掉；memos.json 读不了（坏了、改名成 .bak）时不清理，免得误删。
- **自动排序**（用户选：自动排序 = 勾了马上移到列表最下面、不收起；不排序 = 现在这样）：第一次打勾弹「完成的备忘要自动排到最下面吗？」，选了就记住（`config.json` 的 `memoAutoSort`，没有 = 还没问过）；不选关掉就照现在的样子、下次打勾再问。备忘录右上角「完成的自动排到最下面」开关以后可以改。自动排序时完成的排在「新建备忘…」那一行下面、照样看得到，最近完成的在前（备忘多一个可选的 `doneAt`，旧的按 `updatedAt`）；移动有 200ms 的滑动（减少动态效果时没有），焦点跟着这一条的勾选框。
- **退回旧版本**：0.2.15–0.2.19 的 memos.ts / config.ts 读写时都保留不认识的字段（`images`、`doneAt`、`memoAutoSort`），用 git show 取出旧代码实测过；旧版本删掉的备忘留下的图片，回到新版本启动时清掉。
- **没在真机上试过**：真的从 Finder 拖、截图后 ⌘V、Excel 复制带图的单元格（测试用的是合成的粘贴 / 拖放事件）；缩略图用的是原图（没生成小图），一条备忘 20 张大图会比较占内存。
- 单元测试 1058 个；E2E 134 个（另 20 个要真 GitHub 的跳过），并行连跑两遍都通过；备忘录相关 E2E 12 个 worker 压测 144 次全过。安装包指纹不变（b039f553ede75315）。

---

## 2026-11-01 · 热更新 0.2.20：备忘录插图片 + 自动排序

- **内容**（main bbc8d58）：上一条的两个功能。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1806 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.19（线上那份包，备忘录还没有「添加图片」和排序开关）→ 0.2.20：新建一条备忘，「添加图片」选一张 PNG（主进程的选文件对话框换成假的）→ 缩略图出现在这一行下面、真的读到了图，`memos.json` 里这条有 `images`、文件在 `userData/memo-images/<id>/`；第一次打勾弹「完成的备忘要自动排到最下面吗？」，选「自动排序」→ `config.json` 里 `memoAutoSort: true`，开关打开；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 7036ba63…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.20，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.20。

---

## 2026-11-02 · Shift+Enter 换行（行末两个空格）+ 编辑器滚过末尾

- **Shift+Enter**（用户选：存成行末两个空格的硬换行，GitHub 上也换行）：段落、列表项、引用里 Shift+Enter 在光标处换行，下一行紧接着、不空一行，存成 `第一行␣␣\n第二行`。代码、公式、HTML 块里照旧（普通换行）；表格单元格里照 Vditor 原来的 `<br />`；标题里不换（`#` 标题只能一行，提示一下）；段落开头不换。在粗体、斜体、链接文字里直接换；在行内代码、行内公式里挪到它前后。输入法选字时不管。⌘Z / ⇧⌘Z 能撤销、重做。连按两下 Shift+Enter：两个空格的写法里只有空格的一行就是空行，会变成分段（测试里固定了这个行为）。
- **顺带修了一个一直都有、会丢内容的问题**：Vditor 带的 Lute 把硬换行显示成 `<br>`，转回 Markdown 时却写成软换行——**只要改了文件里任何一处再保存，整个文件里行末两个空格、反斜杠的换行都变成普通换行**（GitHub 上连成一行）；列表项里有子列表时连两行的字都拼在一起（`- li␣␣\n  next\n  - sub` → `- linext`）。修法（`components/workspace/markdownBreaks.ts`，只在渲染层）：编辑器准备好后换掉它那个 Lute 实例上的两个函数——重画段落前把 `<br>` 先写成两个空格加换行；转回 Markdown 时 `<br>` 写成两个空格，打开时就有的那一行保留原来的结尾（两个空格、三个空格、反斜杠），没改的行逐字节不变。依赖 Vditor 内部的 `vditor.vditor.lute`、`ir.preventInput`、`undo.recordFirstPosition`（vditor 固定在 3.11.3，在安装包指纹里，升级时要重新核对）。
- **用真实文件核对过**（只读）：用户 5 门课和应用数据里的 480 个 .md，「打开再不改直接转回 Markdown」：原来的 Lute 原样保留 161 个，现在 163 个；变好 2 个（PHY1 的 ANSWER.md，有硬换行），**变差 0 个**。
- **发现但没改（原来就有）**：其余 317 个文件即使不改内容，Lute 转回 Markdown 时也会改格式——改了文件里任何一处再保存，整个文件就按它的格式重排：表格对齐重排（最多，约 7600 行）、指向中文文件名的链接被百分号编码（`[链式法则](链式法则.md)` → `%E9%93%BE…`）、嵌套列表和列表里的代码丢缩进（会改结构）、`- [ ]` 后面多一个空格等。真正修好要「只重写改了的段落、别处保留原文」，是单独的一件事。
- **滚过末尾**（用户截图对比 Cursor）：Markdown 编辑器和代码编辑器滚到底时，最后一行停在上面、下面是空白（Markdown：`.vditor-ir` 设成 size container，底部留白 `calc(100cqh - 96px)`；代码：CodeMirror 的 `scrollPastEnd()`，只在能编辑时）。只读的查看（版本历史、同学的作业）不加。
- 单元测试 1095 个（`tests/ui/markdownBreaks.test.ts` 37 个，用打包的 lute 跑往返）；E2E 152 个（另 20 个要真 GitHub 的跳过），并行连跑两遍都通过；editor-keys 12 个 worker 压测 240 次全过。安装包指纹不变（b039f553ede75315）。

---

## 2026-11-02 · 热更新 0.2.21：Shift+Enter 换行、保留硬换行、滚过末尾

- **内容**（main c62acfc）：上一条的改动。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1815 KB。另一个会话（「Markdown 编辑器只重写改了的段落」）和这里共用工作区、正在改代码，所以**从 `git archive c62acfc` 导出的干净目录构建、发布**（node_modules 用符号链接，先建 src/renderer/public 再拷 vditor），不会把它没提交的改动带进更新包。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.20（线上那份包）→ 0.2.21。0.2.20 里在 `before.md` 改了另一段再 ⌘S，原来 `第一行␣␣\n第二行` 变成了 `第一行\n第二行`（老问题，确认检查脚本测得到）；0.2.21 里在 `notes.md` 同样改另一段、再 Shift+Enter 写一行，保存后是 `第一行␣␣\n第二行\n\n另一段新␣␣\n下一行`；编辑区底部留白 525px（滚过末尾）；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`（用导出目录里实测的那份 out/），上传的包与实测的逐字节相同（sha256 ca6f9598…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.21，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.21。

---

## 2026-11-02 · 保存时只重写改了的块，别的块逐字节保留原文

- **问题**（原来就有，上一条记过）：Vditor 取内容 / 保存时让 Lute 把整个编辑区转回 Markdown，格式全按 Lute 的来——改一个字再保存，整个文件的表格重新对齐（真实文件里约 7600 行）、指向中文文件名的链接被百分号编码（`[链式法则](链式法则.md)` → `%E9…`）、嵌套列表和列表里的代码丢缩进、`- [ ]` 后面多一个空格、`[x]` 变 `[X]`、单行的 `$$…$$` 拆成三行、YAML 头后面的空行没了。用户 5 门课和应用数据里的 .md 有 317/480 个「打开不改直接转回」就会变。
- **做法**（`components/workspace/markdownBlocks.ts`，只在渲染层，`MarkdownEditor` 的取内容 `current()` 和 `input` 回调改用它；原来「内容回到打开时的样子就报告原文」的判断也在里面）：
  - **记下每个顶层块是原文的哪几行**（第一次改内容时才找，只打开看的文件不花时间）：Lute 画原文得到顶层块；从上一块后面第一个非空行开始取几行单独让 Lute 画，画出来和整篇里那一块一样就是它（先试 Lute 转出的这一块的行数 ±3，再一行一行往下试，有次数上限）。坑：标题的 id 整篇统一编号（不比 id）；不在开头的 `---` 单独画会被当成 YAML 头（前面垫一段字再画）；引用式链接 `[字][标签]` 单独画不出链接（把文件里的 `[标签]: 地址` 垫在后面一起画）。
  - **取内容**：编辑区的顶层块各自转 Markdown（按 HTML 缓存，没变的块不重复转），和打开时的按文字对齐（去掉前后相同的，中间找最长公共子序列）；没变的写原文，变了的写 **Lute 在整篇里转出的那一段**（改了的块的写法和以前完全一样）；块和块之间的空行照原文；加的块旁边原文没有空行（标题紧接着段落）时用 Lute 的空行；原文是 `\r\n` 换行的，放进去的也换成 `\r\n`（不然一个文件里两种换行）。
  - **拼完让 Lute 再读一遍核对**：每一块要和编辑区里的一样，或者和以前的做法（整篇用 Lute 的）再读一遍的一样（Lute 自己有的块再读一遍就变：列表项里代码块后面接着字的，整篇转时多一个空行）；不一样先把改了的块前后的空行换成 Lute 的再试，还不行整篇用 Lute 的——**内容不会丢**，最坏就是以前的样子。例：段落改成列表后，下面原来缩进两格的段落会被并进列表，这时退回整篇 Lute。
  - **分块的坑**：Lute 画的 HTML 块预览是原样的 HTML，标签不一定配对（中间空了行的 `<details>`、Slidev 的 `<template>`、多出来的 `</div>`），按标签数层级会切错——预览正好是前面的代码去掉转义时整段跳过，结束标签只结束同名元素。整篇转出的 Markdown 里找每一块的位置时，个别块（上面那种列表）整篇转和单独转不一样：用前后两块夹出来。
- **用真实文件核对**（只读，用户 5 门课和应用数据里现在的 487 个 .md）：全部 487 个每一块都对上了原文的位置；绕过「没改就是原文」的捷径、一块一块拼出来，485 个和原文逐字节相同，剩下 2 个是空文件（Lute 把空文件转成一个换行；应用里没改时走捷径，仍是原文）。每个文件改第一 / 中间 / 最后一段、改列表、删一段、加一段、改表格一格共 3800 次（段落 1137、列表 652、表格 301、删 855、加 855），全部只动了那一块（删 / 加一段时只动它和旁边一个空行）；其中 16 次改的块 Lute 自己再读一遍就变（上面那种列表），按「和以前保存的再读一遍一样」通过。
- **性能**：每次取内容多一遍 Lute 解析（核对用）；第一次改内容时找位置。作业文件取一次内容（含第一次找位置）中位数 16 ms、95% 96 ms；最大的 219 KB 文件（solidcraft 的 ATTRIBUTION.md）约 0.6 s。
- **独立评审**（另开一个代理读代码、对 40 种写法随机改了约 7.5 万次，和整篇 Lute 保存的比字）：没找到会丢内容、丢修改的情况；找到的 3 个都是「退回以前的样子」，已修：有脚注的文件（脚注 `[^1]` 单独画没有内容、编号，把文件里的脚注定义也垫在后面）、预览被 Lute 过滤过的 HTML 块（`onclick` 去掉、`open` 写成 `open=""`，用全局的 `Lute.Sanitize` 再比一次）、`\r\n` 文件没对上的结尾少了 `\r`。
- **测试**：`tests/ui/markdownBlocks.test.ts` 30 个（打包的 lute 跑：表格、中文链接、嵌套列表和列表里的代码、任务列表、公式、硬换行、YAML 头、HTML 块、引用式链接、脚注、\r\n、退回整篇的情况）；`e2e/markdown-blocks.spec.ts` 4 个（真编辑器里打字 / 改表格一格 / 打了又删，看保存的文件）。单元测试共 1125 个；E2E 156 个（另 20 个要真 GitHub 的跳过），并行跑约 1.2 分钟全过。安装包指纹不变（b039f553ede75315），可以热更新（下一个版本 ≥ 0.2.22，还没发）。
- 依赖 Vditor 内部的 `vditor.vditor.ir.element`（IR 模式下 `getValue()` 转的就是它的 innerHTML）和 Lute 的 IR DOM 结构（`data-block="0"` 的顶层块、HTML 块的 `vditor-ir__preview`），升级 Vditor 时要重跑 `tests/ui/markdownBlocks.test.ts`。

---

## 2026-11-02 · Markdown 编辑器查找和替换

- **用法**（照 VS Code）：⌘F 在编辑区右上角打开查找栏（选中一行里的字会预填），⌥⌘F 连替换一起打开，左边的箭头展开 / 收起替换；输入就找（80ms），显示「3/12」「无结果」；Enter / ⇧Enter 下一个 / 上一个（到头绕回），也有 ↑↓ 按钮；Aa 区分大小写、.* 正则（写错了显示「正则表达式有误」，`$1`、`$&`、`$<名字>` 分组替换）；输入法选字时的回车不管；Esc 关上、焦点回编辑区并选中当前那处。「替换」换当前这处并跳到下一处，「全部替换」显示「已替换 n 处」；**一次 ⌘Z 撤回一次替换或整个全部替换**。最多 9999 处。
- **找哪些字**：看得到、能改的字——段落、标题、列表、引用、表格，代码块 / 公式块 / HTML 块的源码、行内公式；不找藏起来的标记（`**`、`#`、链接网址、```）和渲染出来的预览（KaTeX、HTML 预览）。可以跨行内格式（「普通**粗体**」里找「通粗」），不跨块（Shift+Enter 的换行也算块的边界）；跨格式替换时新字放在开头，标记保留，某个粗体 / 链接里的字全被换掉时整个去掉，不留空的 `****`。
- **怎么做的**：高亮用 CSS Custom Highlight API（`CSS.highlights`，不碰编辑区的 DOM、不进撤销）；替换时直接改匹配到的字，再让 Vditor 把这些块按打字后的方式重画一次（`insertValue('', true)`），记一步撤销。用到 Vditor 内部的 `ir.preventInput`、`ir.processTimeoutId`、`undo.addToUndoStack`、`undo.ir.undoStack`（vditor 固定在 3.11.3，升级时要重新核对）。文件：`findReplace.ts`（纯逻辑）、`vditorFind.ts`（驱动 Vditor）、`hooks/useFindReplace.ts`、`FindBar.tsx`；MarkdownEditor.tsx 只加了 5 行。
- **代码编辑器**：CodeMirror 自带的查找面板改成中文（`codeSearch.ts`，EditorState.phrases），放在上面，深色下能看清；⌘F 每次都选中查找框，⌥⌘F 焦点进替换框。
- **和「只重写改了的块」（另一个会话同时做的 markdownBlocks.ts）合在一起验证过**：全部替换跨三段后保存，三段都写进文件，对不齐的表格、指向中文文件名的链接、硬换行一个字节不变（`e2e/find-replace.spec.ts` 里加了这一条）。
- 单元测试 1161 个；E2E 170 个（另 20 个要真 GitHub 的跳过），并行连跑两遍都通过；find-replace 12 个 worker 压测 156 次全过。安装包指纹不变（b039f553ede75315）。

---

## 2026-11-02 · 热更新 0.2.22：查找替换、只重写改了的块

- **内容**（main b605763）：Markdown 查找和替换（上一条）+ 另一个会话做的「保存时只重写改了的块」（b2fd70c，devlog 3bbb3c8）。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1832 KB。这次工作区干净、别的会话都闲着，直接在工作区构建。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.21（线上那份包）→ 0.2.22。0.2.21 里在 `before.md` 只改最后一段再保存，没改的表格被重新对齐成 `| 列 | 值 |`、还多了一个空行（老问题，确认检查脚本测得到）；0.2.22 里同样改 `blocks.md` 的最后一段，表格、指向中文文件名的链接一个字节不变；⌥⌘F 找 apple 显示「1/2」，换成 pear「全部替换」显示「已替换 2 处」，保存后只有这两处变了；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 ca96b960…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.22，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.22。

---

## 2026-11-02 · 查找替换的动画 + 项目规则 6「动画」

- **新规则**（用户：「后续加功能也要把动画做好」）：写进 `CLAUDE.md` 的项目规则 6（5a5a701）——新加或改动界面时一起做好动画，只用 tokens 里的 `--ss-motion-fast` / `--ss-motion` / `--ss-ease`，减少动态效果时为 0，关闭等动画放完再卸载，E2E 测最终状态和减少动态效果时为 0。写在 CLAUDE.md 而不是只记在记忆里，是因为每个会话和子代理都会读它。
- **Markdown 查找栏**：打开时从右上角淡入、下移 6px、略微放大（0.98→1），关闭反过来；关的时候先留着（inert）等动画放完再卸载，焦点马上回编辑区。替换那一行展开 / 收起是高度 0↔auto（`interpolate-size: allow-keywords`）加淡入淡出，箭头转 90°；收的时候 inert、输入框点不进去。**坑**：先试了 `grid-template-rows: 0fr→1fr`，因为查找栏是 flex 项目，Chrome 会再按定高排一次，查找那一行在动画中途往下挪约 7px，所以没用。
- **跳到下一处**：编辑区平滑滚过去（减少动态效果时直接到），滚完当前这处亮一下再回来（CSS Custom Highlight 不能用 transition：在编辑区上注册一个 `@property --ss-find-pulse` 做动画，`::highlight(ss-md-find-current)` 的颜色跟着它混）。滚动中按 Esc、往回跳、切标签都不会把当前这处留在屏幕外。状态文字变红有过渡，「已替换 n 处」淡入。按钮的悬停、按下、禁用都有过渡。
- **代码编辑器的查找面板**：打开时面板那一条长出来、面板下滑淡入；关闭时 CodeMirror 已经把面板的 DOM 删了，在下一次绘制前把它放回一个不能操作的副本里放完关闭动画再删（不改 CodeMirror）；快速开关不跳。
- 用到的 JS 时长都从 tokens 读（`useOpenMotion.ts` 里的 `motionMs()` / 新的 `motionEase()`）；平滑滚动的时长是 Chrome 自己的。
- 单元测试 1164 个；E2E 180 个（另 20 个要真 GitHub 的跳过），并行连跑两遍都通过；find-replace 12 个 worker 压测 288 次全过。安装包指纹不变（b039f553ede75315）。

---

## 2026-11-02 · 热更新 0.2.23：查找替换的动画

- **内容**（main b5b8731）：上一条的查找栏、代码编辑器查找面板的动画。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1836 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.22（线上那份包）→ 0.2.23。0.2.22 里 ⌘F 打开查找栏时没有在放的动画，Esc 后马上没了；0.2.23 里刚打开时有 7 个动画在放，Esc 后马上还在（放关闭动画）、0.6 秒后没了；减少动态效果时没有动画、Esc 马上没了；免费 AI 的说明照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 38adaaf0…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.23，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.23。

---

## 2026-11-03 · 刷新时也合并作业库（老师的评语）+ 每个文件的阅读进度

- **问题**（用户）：老师把评语直接推到学生的作业库（origin），应用刷新时只 fetch origin、只合并课程库，本地 main 和 origin 分叉，学生在终端里 `git pull` 时 git 2.50 停下来问「分叉了，要 merge 还是 rebase」，或者冲突。原来只有推送被拒时（pushWithRetry）才合并 origin。
- **修法**（用户同意的方案）：`doSync` 获取完先 `mergeIncoming(…, 'origin')` 再合并课程库——能快进就快进，两边都有新提交才有合并提交，**不 rebase**；origin 冲突时这次不合并课程库。定时刷新照课程库的规矩不打扰（`mergeWouldDisturb` 改成按来源：没提交的修改碰到同一个文件、预演会冲突就先不合并），课程卡片显示「作业库有 N 个新提交」（提示「作业库里有新的提交（比如老师的评语），刷新时合并」，淡入淡出），手动刷新、打开窗口时合并。每个课程仓库在 `git config --get pull.rebase` 没设时设 `pull.rebase=false`（仓库自己的配置，添加课程和每次刷新时检查；学生自己设过的不改，全局配置不动），终端里 `git pull` 就直接合并。
- **审查后修的要点**：刷新带来的 origin 冲突解决后**不自动推送**（原来 origin 冲突只来自推送被拒，解决后会推；现在刷新时的冲突记 `refresh: true`，解决后不推，免得替学生推送没让推的提交）；合并进来的老师的评语提交不算「我的提交」、不能撤回（不然撤回会删掉评语）；编辑器里有没保存的修改、老师又改了同一个文件时手动刷新不合并（不然下次保存会盖掉老师的批注）；AI 检查不把合并进来的老师评语当成学生写的；冲突页、提示、「立即同步」的说明改成也说作业库。
- **阅读进度**（用户：大退之前保留每个文件的阅读进度）：主进程内存里按「课程 / 文件路径」记（`src/main/api/positions.ts`，不写磁盘，每门课最近 200 个文件），和标签页一样：切标签、关了标签再开、回看板再进来、看别的作业、关窗口再打开、页面重新加载都在，⌘Q、重启更新后没了。Markdown 编辑器和作业说明预览按「视野顶上的那一块 + 像素偏移」记，恢复时直接跳过去（不平滑滚动），公式、图片还在排版时每帧对一次，用户一滚动 / 点 / 按键就停；代码编辑器按像素滚动，在隐藏的标签里建的编辑器滚好之前不显示（不闪一下文件开头）；光标不抢焦点——Chromium 里在可编辑区域放选区会抢焦点，所以先存着，下次焦点进编辑器（不是点进去的）时再放；图片的缩放和位置、视频 / 音频的播放位置也记。PDF 的页数没法记（在 Chromium 自带的阅读器里，应用读不到）。文件改名跟着走，删掉的忘掉；磁盘上内容变了按比例恢复、光标夹到结尾。
- 单元测试 1208 个；E2E 197 个（另 20 个要真 GitHub 的跳过），并行连跑两遍都通过；阅读进度 E2E 8 个 worker 压测 104 次全过。安装包指纹不变（b039f553ede75315）。**都没在看得见的窗口里看过**（测试都是隐藏窗口）。

---

## 2026-11-03 · 热更新 0.2.24：刷新时合并作业库 + 阅读进度

- **内容**（main 183f6ca）：上一条的两个改动。安装包兼容指纹没变（b039f553ede75315），更新包 12 个文件、1846 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.23（线上那份包）→ 0.2.24。0.2.23 里「老师」往作业库推评语、刷新后本地没有这个文件，仓库没设 `pull.rebase`（老问题）；0.2.24 里刷新后 `feedback.md` 出现在本地、本地 HEAD 和 `origin/main` 是同一个提交、仓库自己的 `pull.rebase=false`、在课程仓库里跑 `git pull` 正常退出；阅读进度：long.md 滚到 2400px，切到 README 再回来是 2400，回看板再进来还是 2400；免费 AI 的说明照旧；之后「已是最新」。**检查脚本的坑**：老师在作业文件夹里推了评语之后这个作业算「已提交」、跑到「历史作业」里，按卡片打开作业时要先在当前分类里等，没有再换分类（卡片还没加载出来就换分类会换错）。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 3be0138b…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.24，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.24。

---

## 2026-11-06 · 修 issue #29–#37：五个 bug + 加粗遇标点、菜单栏图标、公式兜底、源码 + 预览、分栏

分五个包在各自的 worktree 里做，每个包做完审查一遍再修，然后合进 main（d1f1018）。决定都是用户定的或按调查的推荐（`#29` 的细节、`#36` 的细节没再问，按推荐做）。

- **#30 复制按钮没用**：`navigator.clipboard.writeText` 在 Chromium 里要 `clipboard-sanitized-write` 权限，被 `denyPermissions()` 全拒了，按钮还照样显示「已复制」。现在只给主窗口这一项（子 frame——壁纸、PDF——还是什么都没有，读剪贴板照样拒）；按钮用新的 `hooks/useCopyText.ts`，真写进去了才「已复制」，失败显示「复制失败」。E2E `clipboard.spec.ts` 用的是真的系统剪贴板，串行跑，跑完把用户原来的内容放回去。
- **#31 PDF 打不开（工具栏出来了、内容空白）**：0.2.0 加的子 frame 跳转限制把 Chromium 自带 PDF 阅读器（扩展 `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/`）给自己的内容 frame 换数据流地址的那一步拦了。现在只放行「目标地址和父 frame 都是这个扩展」的跳转（纯函数 `src/main/pdfViewer.ts`），别的照旧拦（壁纸的加固不变）。E2E 新增 `pdfLoaded` 真看 PDF 画出来了。
- **#32 提示条挡住整行按钮**：用户纠正——问题不是提示条的位置，而是整行都点不了。antd 6.6.6 的 `.ant-message-list-content` 是整行宽的透明条、接点击，提示上方还有 16px 的悬停桥（`::after`）。两者都改成 `pointer-events: none`，只有提示框本身接点击，位置不变（top 68）。规则 6：减少动态效果时 antd 的动画用 `token.motion = false` 整体关掉。**坑**：运行中切换 antd 的 motion 会把整个界面拆了重建（antd 的 MotionWrapper 第一次和父级不一样时才包一层 provider），编辑器、面板都重来；解决办法是 ThemeRoot 外面固定再包一层 motion 和启动时相反的 ConfigProvider。依赖 antd 内部的类名，升级 antd 要重查。
- **#33 手动作业卡片只能点「打开」**：标题换成和课程卡片一样的整卡按钮（`.open::after` 盖住整张卡），点卡片 = 点「打开」（第一次照样建文件夹）；「打开」按钮留着（建文件夹时转圈）；底部按钮、⋯、新评语标签、「每周循环」的提示浮在上面照样能点。
- **#34 长链接撑破卡片**：卡片 `.body` 加 `overflow-wrap: anywhere`（标题、说明、备注、要求、失败行都继承），AI 检查面板也加了。链接不变成可点的。
- **#35 加粗被标点打断**（用户选「两个都做」）：
  - **应用里放宽**：Lute 没有开关，CSP 又不让 eval，只能改 Lute 的源文件。`scripts/lute-cjk.mjs` 在 postinstall 和构建时从 `node_modules/vditor/.../lute.min.js` 生成打过补丁的副本到 `src/renderer/public/lute/`（已加进 .gitignore），进热更新包（`renderer/vditor` 不进）。补丁只改 scanDelims 的左右侧判断：开头的 ** 后面是标点时，前面是中日韩文字也能开；结尾的 ** 前面是标点时，后面是中日韩文字也能关。英文完全按 CommonMark。目标代码片段找不到或不止一处时构建、`npm install` 故意报错（升级 Vditor 时要重查补丁）。Vditor 的 addScript 看到 id 为 `vditorLuteScript` 的脚本就不再加载、但也不等它加载完，所以 `components/workspace/lute.ts` 先加载我们的、等它好了再建编辑器、调 md2html；文件没了就退回原版 Lute。Lute 是木兰 PSL v2，带上了 LICENSE。热更新包大约多 0.58 MB（gzip，+31%）。
  - **⌘B / ⌘I / ⌘D、「加粗」按钮写出哪里都能显示的写法**：`markdownEmphasis.ts` 的 `emphasisSpan`——GitHub 上不算加粗时把两头的标点挪到记号外面（`「**重点**」内容`、`**重点**：说明`），本来就能显示的不动，只选中了标点不加、给提示，旁边挨着别的 * _ ~ 时也挪。合并时「源码 + 预览」模式的加粗也用了同一条规则。
  - **代价**（用户真实文件只读扫描，4308 个文件）：812 个段落从显示星号变成加粗；21 个段落变差（都是 Cell War PRD 备份里同一段 `**…降至****≤****0**` 这种连着的加粗）；嵌套加粗 `**…；**同日…**。**` 等坏写法配对变了。打字打出来的、以前写的 `**重点：**说明` 在应用里是加粗、在 GitHub 上还是星号（文件不改）。
- **#36 苹果小组件**：真的小组件要原生 Swift 扩展、新安装包、可能还要开发者账号，先做菜单栏图标（用户选的）。`src/main/core/upcoming.ts`（纯函数 `summarizeUpcoming`：24 小时内截止、没交、没隐藏、没归档的，加上手动作业这一期没完成的）+ `src/main/tray.ts`：菜单栏图标旁边显示数量（0 时不显示数字），点开列出最近 5 个（标题、课程、剩余时间，点了打开作业），然后是「打开 SpringSense Homework」「立即刷新」「退出」；Dock 角标同一个数（Electron 要有通知权限才显示角标）。只在 macOS 上。刷新完、作业 / 课程 / 手动作业变了（合并成 5 秒一次）、到下一个时间点（最多 15 分钟）、电脑醒来时重算。设置的「截止提醒」里有两个开关，默认都开。占位图标是个简单的钟（`trayIcon.ts`，data URL 的模板图），以后用户在 Claude Design 里画了再换。测试模式下不建真的 Tray，状态放在 `globalThis.__ssTray`。**没在真的菜单栏里看过**（测试都不建真的图标），发热更新前要用打包版实际看一次。
- **#37 KaTeX 换 LaTeX**：用户问能不能先 KaTeX、再换成 MathJax 的结果——全部换不划算（自带的 MathJax 3.1.2 缺 63+ 个 KaTeX 有的命令，慢 13–50 倍，换的时候版面会跳），所以只换 KaTeX 画不出来的：KaTeX 先画，报错的（`.vditor-reset--error`，原文在 `data-math`）等 MathJax 加载好后换成它的 SVG（`components/workspace/mathFallback.ts`），第一次遇到报错才用 `<script src>` 加载安装包里的 MathJax，不 eval。不开右键菜单、不要 html 包（`\href` `\style` 等），每个公式前 `texReset`，`\newcommand` / `\def` / `\DeclareMathOperator` / `\definecolor` / `\unicode[字体]` 的定义每个公式前清掉（只在一个公式里有效，和 KaTeX 一样；依赖 MathJax 3.1.2 的内部结构，找不到时兜底关掉、只留 KaTeX 的报错）。换上时淡入一次（切回标签不再放），减少动态效果时为 0；表格的框线照 MathJax 的样式补上。自己的文件、作业说明、文件历史、老师的评语都换（`MarkdownPreview` 的 `mathFallback`）；同学的内容只用 KaTeX、不变。另外在 `markdownMath.ts` 加了兼容宏：`\mbox`、`\displaylines`、`\require`（忽略）、`\label`（忽略）、`\DeclareMathOperator`。
- **#29 分栏 + 源码 / 预览**（都按推荐）：
  - **源码 + 预览**：自己做的（左边 CodeMirror 原文、右边实时预览、按段落双向同步滚动，对不上时按比例），不用 Vditor 的 sv 模式（实测会改写 451 个真实 md 里的 216 个，保存逻辑也只认即时渲染）。「即时渲染 | 源码 + 预览」一个开关管所有 Markdown 标签，记在本机（localStorage `ss.workspace.markdown`：模式、预览开关、左右比例）；工具条照旧（标题 / 加粗 / 列表 / 公式 / 表格往原文里插记号，图片选择 / 粘贴 / 拖入存到 assets/），⇧↵ 是行末两个空格 + 换行；保存逐字节就是打的；编辑区窄于约 560px 时预览放到下面。切换模式前把 Vditor 还没交出来的输入取出来，未保存的修改、阅读进度都在；撤销历史不跨模式。预览按顶层块增量更新（`previewPatch.ts`）。
  - **分栏**：最多左右两栏，两边都能开标签、都能编辑；一个文件只在一栏里（「在右边打开」是挪过去）。标签右键菜单、拖到右半边、标签栏末尾的拆分按钮、⌘\\、文件树右键都能分；右栏空了自动合回去；窗口太窄时先自动收起右侧面板（第一次有提示），还不够再收文件树。分栏和标签页一样按作业记在主进程内存里（`main/api/tabs.ts`，旧格式照样认）。挪标签不重建编辑器（所有编辑器还在同一个容器里，用 CSS grid 排到左右）。**坑**：分栏动画的 200ms 里标签栏在滚，antd 的右键菜单遇到祖先滚动会马上关，E2E 等动画放完再右键。
- **测试**：单元测试 1316 个（另 4 个跳过）；E2E 242 个（另 20 个要真 GitHub 的跳过），合并后并行连跑两遍都通过。安装包指纹不变（b039f553ede75315）。**都没在看得见的窗口里看过**（测试都是隐藏窗口）。
- **苹果小组件（以后）**：在调研要改哪些地方——小组件本身要随新安装包发，最大的未知数是 ad-hoc 签名的小组件在同学电脑上会不会出现、沙盒里的小组件怎么读到数据（没有 Team ID 用不了 App Group）。

---

## 2026-11-06 · 热更新 0.2.25：issue #29–#37

- **内容**（main 4864754）：上一条的全部改动。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2468 KB（比 0.2.24 多约 0.6 MB，主要是打过补丁的 Lute）。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.24（线上那份包）→ 0.2.25。0.2.24 里 PDF 打不开、`**「重点」**` 显示成星号、multline 公式是 KaTeX 的报错；0.2.25 里 PDF 画出来了、「重点」「重点：」加粗、multline 换成了 MathJax 的 SVG（MathJax 从安装包的 vditor 目录加载，热更新目录里也找得到）、E=mc² 还是 KaTeX、热更新目录里有 `renderer/lute/lute.min.js`；「源码 + 预览」能切过去再切回来；菜单栏图标（测试状态）数字是 1（5 小时后截止的手动作业）；免费 AI 的说明照旧；之后「已是最新」。**真的菜单栏图标**：关掉截止提醒、不用测试模式打开一次，主进程没有「建菜单栏图标失败」的报错；但这台电脑上的进程没有屏幕录制和辅助功能权限，截图是黑的，所以**图标长什么样没亲眼看过**，要用户更新后看一眼。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 968e82df…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.25，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.25。

---

## 2026-11-07 · 菜单栏图标（设计 H）：嫩芽模板图

按 `docs/UI设计提示词.md` 的 H 节设计 macOS 菜单栏图标，换掉 #36 时放的占位钟。

**做了什么**：
- 画布新页「H · 菜单栏图标」给了 3 个方向：A 嫩芽（logo 单色版：直茎、两片实心叶、地面线）、B 表盘里的嫩芽（叶子当 10 点 10 分的指针）、C 勾 + 嫩芽。每个方向都有浅色 / 深色菜单栏示意（和电池、Wi-Fi、聚焦、控制中心、时间排一起，带数字 2）和 1x / 2x 放大像素图。用户选了 **A**。
- 交付：`design/handoff/menubar/A-sprout/`（`trayTemplate.svg` 单一 path、黑色填充、viewBox 0 0 16 16；`trayTemplate.png` 16×16、`trayTemplate@2x.png` 32×32）。B、C 也留在同目录备查。
- 程序：`src/main/trayIcon.ts` 换成 A 的两张 data URL；`tests/tray.test.ts` 加了图稿检查（尺寸、只有黑色 + 透明度、四周留空：1x 1px、2x 2px）。

**关键点 / 坑**：
- 图标由 `design/tools/menubar_icons.py` 生成：几何按 16pt 写，横竖边落在 0.5pt 格上（@2x 整像素清楚，1x 是一实一半），线宽 1.5pt；自带 nonzero 超采样光栅化，所有填充子路径顺时针、挖空逆时针，单个 path 里叠加不会出洞。改图后重跑脚本，再按 `trayIcon.ts` 开头的步骤换 data URL。
- 圆圈 + 右上角斜伸出去的叶子很像♂，B 改成叶子在表盘里；两片叶子从表盘顶上长出来又像兔耳朵 / 闹钟铃。
- Design 画布新版规定 HTML 里不能内嵌 `data:` 图片：PNG 先作为素材上传，用返回的 `/_blob/<id>` 地址。
- **没在真的菜单栏里看过**（这台电脑没给屏幕录制权限）；还没发热更新，下一个版本 ≥ 0.2.26。工作区里还有别的会话没提交的热更新改动（`src/boot/hot.ts`、`updater.ts`、`index.ts` 和两个测试），发布时要从干净的 `git archive` 导出打包。

---

## 2026-11-07 · 应用开着时多启动几次，热更新版本被记成坏版本（热更新能修的部分）

- **问题**（调研小组件时发现，打包版实测复现）：启动器（`src/boot`，随安装包、不能热更新）在应用代码申请单实例锁**之前**就给热更新版本记一次启动（`chooseBundle` 写 `hot/state.json` 的 booting），拿不到锁的第二个实例马上退出、不会报告界面就绪，记的次数就留在那里：
  1. 应用开着时再启动 3 次（终端里、从 dmg 里再开一份）→ 第 3 次时次数到了上限，正在用的版本被记成坏版本，下次启动回到安装包自带的 0.2.0 代码，更新器也不再装回这个版本。
  2. **更容易碰到的**：第一个实例启动后 90 秒内只要多启动一次，第一个实例的看门狗（`watchBoot`）看到 booting 还在，以为自己没启动成功，记坏版本并重启回 0.2.0。0.2.25 上实测：多启动一次，95 秒后应用被重启、0.2.25 进了 bad。
  - 正常点 Dock、双击 /Applications 里的应用不会新开进程，碰不到；装了两份（dmg 里一份、应用程序里一份）或从终端启动会碰到。
- **修法**（都在热更新的代码里）：
  - 拿不到锁的实例退出前调 `undoBootAttempt`（`src/boot/hot.ts`）退回自己那一次（只在 booting 是自己这个版本时减一）；拿到锁的实例绝不退回（不然启动就出错的版本永远退不回去，有测试守着）。
  - 第一个实例在 `second-instance` 时，已经报告过就绪的话再确认一次（`updater.reconfirm()`）：几个实例同时启动、读写 state.json 互相覆盖时剩下的次数，或者那份安装包指纹不同、启动器直接把正在用的版本记坏的情况，都由它改回来。
  - `confirmBoot` 把这个版本从 bad 里去掉：界面已经正常显示过就说明能启动（真的启动失败的路径都在确认之前就 `app.exit` 了）。
  - `writeState` 的临时文件按进程分开（`state.json.<pid>.tmp`），热更新这一侧不会和别的进程互相把写了一半的文件改名过去。
- **实测**（打包版 0.2.0 → 本地测试包，没发布）：顺序多启动 3 次，每次之后 booting 都是 null，95 秒后第一个实例还在、没有坏版本；同时启动 4 次也一样干净（0.2.25 同样操作会留下 booting）。审查（2 个角度）确认真的启动失败还会退回：启动时同步报错由启动器的 catch 记坏、界面一直不显示时第二个实例来过也照样在 90 秒后退回（有测试）。
- **热更新修不了、要等新安装包**：启动器应该先申请单实例锁再选版本、写状态。现在同一毫秒级里同时启动好几次时，几个启动器（安装包里的旧代码）共用 `state.json.tmp`，其中一个改名失败就弹「主进程 JavaScript 出错」的系统对话框（打包版实测 4 个同时启动有 1 个卡在 NSAlert；0.2.25 也一样，不是这次改出来的）。下次发安装包时一起改启动器。
- 单元测试 1325 个（新加 7 个，去掉修复后都会失败）；E2E 242 个通过。安装包指纹不变（b039f553ede75315）。
- 另外把菜单栏图标的设计提示词加进了 `docs/UI设计提示词.md`（H 节），拿到图稿后换 `src/main/trayIcon.ts` 里的两个 data URL。

---

## 2026-11-07 · 热更新 0.2.26：嫩芽菜单栏图标 + 多启动不再退回旧版本

- **内容**（main 4cf2c86）：用户在设计稿里选定的嫩芽菜单栏图标（8797446）和上一条的启动次数修复。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2469 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.25（线上那份包）→ 0.2.26。0.2.25 里应用开着时多启动一次，state.json 留下 `booting {0.2.25, 1}`（老问题）；0.2.26 里多启动 3 次，每次之后都是 `{active: 0.2.26, bad: [], booting: null}`，第一个实例过了看门狗的 90 秒（等到 95 秒）还在、版本没被记坏；PDF、加粗、MathJax、源码 + 预览、菜单栏图标的数字（测试状态）照旧；免费 AI 的说明照旧；之后「已是最新」。真的菜单栏图标长什么样仍然没亲眼看过（这台电脑上的进程没有屏幕录制权限）。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 243b15bd…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.26，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.26。

---

## 2026-11-07 · Mac 桌面小组件：调研完，用户决定往后放

- **决定**（用户）：先不做，往后放。下面是调研结论，以后捡起来时从这里开始（调研原始材料和原型在会话的临时目录里，会被清掉）。
- **为什么不能像菜单栏图标一样直接热更新**：小组件只能是 Swift / SwiftUI 写的应用扩展（`.appex`），由系统的 `chronod` 加载，系统只认装在某个已登记应用的 `Contents/PlugIns/` 里的。热更新的文件在 `userData/hot/<版本>/`，进不了 `.app`；往 `/Applications/SpringSense Homework.app` 里写会破坏签名（重签后 cdhash 变，钥匙串照样读不出 Token / Key），macOS 13 起还有「App 管理」保护。点击打开作业要的链接协议也在 `Info.plist` 里。
- **实测确认的**（macOS 26.4，只有命令行工具）：
  - 不装 Xcode 能编：`swiftc -sdk <CLT 的 MacOSX.sdk> -target arm64-apple-macos14.0 -O -parse-as-library -application-extension … -framework WidgetKit -framework SwiftUI -Xlinker -e -Xlinker _NSExtensionMain`；`@main` 放在 `WidgetBundle` 上；入口必须是 `_NSExtensionMain`（苹果自己的和别人发布的小组件都是，用默认 `_main` 时进程一启动就退出）。Info.plist：`CFBundlePackageType XPC!`、`NSExtension.NSExtensionPointIdentifier = com.apple.widgetkit-extension`、`LSMinimumSystemVersion 14.0`。appex 约 190 KB。没有 `actool`（图标、颜色写在代码里）；可点的按钮、可配置的小组件要 Xcode 生成 App Intents 元数据。
  - 必须开沙盒。App Group 在 ad-hoc 签名下不行（containermanagerd 日志：组 ID 要以 Team ID 开头）。可行的数据方案：主进程写 `userData/widget/upcoming.json`，小组件用 `com.apple.security.temporary-exception.files.home-relative-path.read-only` = `/Library/Application Support/SpringSense Homework/widget/` 读（沙盒里 `NSHomeDirectory()` 是容器，要用 `getpwuid` 拿真的家目录）。实测能读、换签名后照样能读。
  - electron-builder 26.15.3：`mac.extraFiles` 放进 `PlugIns/`，`afterPack` 里先 `codesign --force --sign - --entitlements widget.entitlements <appex>`，electron-builder 会跳过 PlugIns 不再签，外层签名把它当嵌套代码封进去，`codesign --verify --deep --strict` 通过。`mac.protocols` 生成 `CFBundleURLTypes`。安装包兼容指纹不变（不要动 `SHELL_API`）。
  - Electron 不注册协议时，用「按应用名打开」的链接也能收到 `open-url`（实测）；小组件的点击是不是这样传，没验证。
  - 刷新：系统每天给 40–70 次，约 15–60 分钟一次；倒计时用 `Text(date, style: .relative)` 由系统实时走。Electron 没法直接调 `WidgetCenter.reloadAllTimelines`（只有 Swift 接口）。
- **没验证、只能真机测的**：ad-hoc 签名的小组件在同学电脑上（浏览器下载 dmg → 拖进应用程序 →「仍要打开」→ 打开一次）会不会出现、能不能画出来——这是决定性的一步；系统还从没真的启动过我们的小组件（日志里有一句含义不明的「purging instead because we shouldn't cache it」）；换了签名不同的新安装包后已放好的小组件可能变灰，要 `killall chronod`（苹果论坛 853030）；macOS 13 只能在通知中心。
- **三条路线**：
  - A 新安装包（推荐）：小组件放进应用，发 0.3.0；每人重装一次、重填 Token 和 Key；验证通过后约 5–7 天。可以顺便把启动器「先抢单实例锁再选版本」的修复一起发。
  - B 热更新下发一个独立的「SpringSense Widget.app」（zip 放在 `out/main`，`ditto -x -k --noqtn` 解压到本机后 `lsregister -f` / `pluginkit -a` 登记）：不用重装，每次热更新约多 60 KB，解压后签名有效；但没有先例证明系统会认放在「应用程序」外面的宿主，列表里名字是「SpringSense Widget」，点击要转交主应用（**只能用打开正在运行的那份的方式，不能 `open -n` / `--args`**，不然会撞上启动次数的问题），以后替换可能弹「App 管理」、主应用删了会留下孤儿。
  - C 开发者账号（99 美元/年）：App Group、公证、不用「仍要打开」、换安装包不用重填密钥，都变成标准做法；要开 hardened runtime，整个应用重测。
- **以后捡起来的第一步**：做验证包，A 和 B 一起测——在用户和一位同学（最好 macOS 15 / 26）的电脑上看能不能出现、能不能显示、点了能不能打开、换签名后会不会变灰。B 通过就走 B；只有 A 通过走 A 或 C；都不行就是 ad-hoc 的限制，只能 C。

---

## 2026-11-07 · 设置里的 GitHub 账号卡片显示 GitHub 头像

- **需求**（用户截图）：设置 → GitHub 账号「已连接 @…」前面的圆圈只有首字母，改成和导航栏左下角一样的 GitHub 头像。
- **做法**：导航栏头像的加载逻辑（加载失败的地址记下来，换了账号自动重载，网络恢复、回到窗口时再试一次；加载出来之前透明，看到首字母）抽成 `hooks/useAvatarImage.ts`，导航栏（`ui/AppLayout.tsx`）和账号卡片（`GithubSection.tsx`）共用。卡片的头像是 40px，`githubAvatarUrl(login, 80)` 按 2 倍屏取 80（加了可选的 size 参数，默认还是 64）。只在连上 Token 时显示。
- **动画**（规则 6）：两处的头像加载出来时都用 `--ss-motion` 淡入（导航栏原来是直接出现）；减少动态效果时是 0。
- E2E `account-avatar.spec.ts` 加了一个：离线时卡片上是首字母、网络恢复后头像淡入、地址是 size=80、减少动态效果时两处过渡都是 0。单元测试 1325 个、E2E 243 个通过。没发热更新。

---

## 2026-11-07 · 热更新 0.2.27：设置里的账号卡片显示 GitHub 头像

- **内容**（main 56e40b8）：上一条的头像改动。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2469 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录，往 config.json 写了一个不会被验证的 Token，login 用用户自己的 Kevinnb66699，头像真的从 github.com 加载）：0.2.0 → 0.2.26（线上那份包）→ 0.2.27。0.2.26 里设置的账号卡片只有「K」；0.2.27 里卡片是 GitHub 头像（size=80，加载出来、不透明），导航栏左下角的照旧；多启动 3 次状态干净；PDF、加粗、MathJax、源码 + 预览、菜单栏图标数字照旧；之后「已是最新」。截图里两处都是真头像。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 738b84cc…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.27，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.27。

---

## 2026-11-07 · #38 文件栏拖动移动文件（多选、重名、撤销、拖到编辑区打开）

- **需求**（issue #38，zMr2010）：侧栏拖动文件来移动它所在的目录。用户定的：文件和文件夹都能拖，**加多选**（⌘ 点选、⇧ 连选、⇧↑↓、Esc 清掉）一起拖；重名时像访达一样问「替换 / 保留两者 / 取消」；移完弹「已移到「X」 撤销」，不事先确认；拖着停在收起的文件夹上会展开；文件拖到编辑区直接打开。
- **主进程**（`src/main/core/fileMove.ts`，`api.files.move / undoMove / finishMove`）：整批在一个工作区锁里做。每个路径都重新检查：必须在作业文件夹里，路径上不能经过符号链接，不能动 `.git`；文件夹不能放进自己或子文件夹；已经在目标文件夹里的不动；同一批里两个同名的不能进同一个文件夹。重名由磁盘判断（macOS 上只差大小写也算），没回答的重名一个都不移、把列表返回去问。「保留两者」照访达命名（`keepBothName`，在 `src/shared/fileMove.ts`）。「替换」先把原来的挪到 `userData/move-held/<id>/…`（跨盘时复制再删），撤销时连它一起放回；提示关掉（没点撤销）、10 分钟后、退出时（最多等 5 秒）、下次启动时把这些放进废纸篓，**从不直接删除**。中途失败时报告哪个失败、哪些没移，已经移了的照样能撤销。
- **界面**（逻辑在 hooks：`treeMove.ts` 纯函数、`useTreeDrag`、`useTreeMove`、`useTreeFileDrop`）：HTML5 拖放，用自己的数据类型 `application/x-springsense-tree-items`，所以从 Finder 拖进来照样是复制。拖进编辑区：没分栏时左半边在当前栏打开、右半边「在右边打开」，分栏时放在哪栏开在哪栏；几个文件都打开，只拖了文件夹给个提示。移动前先把编辑器里没交出来的输入收好、等正在进行的保存结束：**没保存的修改跟着走、保存到新位置**；阅读进度、展开的文件夹、提交面板都跟着；移过去的项选中并滚到看得见。被替换的文件如果开着标签，会先保存再一起挪走、关掉标签（审查发现：不关的话两个标签指着同一个路径，保存会盖掉移过去的文件），撤销时再回来。
- **取消的意思**：重名对话框里「取消」= 这一项留在原处，别的照常移（配合「对所有冲突都这样」）；对话框在多项时会说明。要改成「取消 = 整批都不移」是小改动。
- **动画**（规则 6）：拖放目标高亮、选中高亮、到新位置的行淡入、编辑区的拖放提示层（换半边时也有过渡）、对话框和换到下一个重名时的淡入，都只用 motion tokens；提示层先淡出再卸载；减少动态效果时全是 0。
- **已知的**：已经提交过的文件移走后，原位置还显示一行「已删除」（和重命名一样，git 看到的是删除 + 新文件），这种行不能拖。没被 E2E 覆盖：拖到树的上下边缘时自动滚动（只有速度函数的单元测试）、多选拖动时跟着鼠标的「N 项」标签、退出 / 启动时清理被替换的文件（只有单元测试）。
- 两轮审查（正确性 / 体验）共 13 条，修了 13 条（「取消 = 整批停止」留给用户定）。单元测试 1372 个、E2E 254 个，合并后并行连跑两遍都通过；新 spec 压测 105 次全过。安装包指纹不变。截图看过重名对话框。没发热更新。

---

## 2026-11-07 · 「复制」后 SSH 公钥换行错位

- **问题**（用户截图）：设置里点了公钥旁边的「复制」，按钮变成「✓ 已复制」比「复制」宽，同一行里公钥那一格被挤窄，折行的位置变了；1.6 秒后变回来又跳一次。
- **修法**：新的 `ui/CopyLabel.tsx`：三种字（复制 / 已复制 / 复制失败）叠在同一格（`inline-grid` 的同一格）里，按钮按最长的那个定宽，只显示现在这个，换的时候用 `--ss-motion-fast` 淡入淡出（减少动态效果时为 0）；别的字 `aria-hidden`，按钮的名字还是现在这个字。SSH 公钥和错误详情的「复制」都用它。
- E2E `clipboard.spec.ts`：复制前后按钮宽度、公钥那一格的宽高都不变（量布局宽度 `offsetWidth`，弹窗打开动画的缩放不算），换字的过渡在减少动态效果时为 0；改回旧代码时这条会失败。单元测试 1372 个、E2E 254 个通过。

---

## 2026-11-07 · 文件栏的撤销 / 重做（⌘Z / ⇧⌘Z），删除不再确认

- **需求**（用户：「删除的撤销也要支持 cmd-z 和 cmd-shift-z」）。用户定的：像访达一样，文件栏里的**所有**文件操作都能 ⌘Z 撤销、⇧⌘Z 重做——移动（多选、替换、保留两者）、删除（一项和「删除 N 项」）、重命名、新建文件 / 文件夹、从 Finder 拖进来 / ⌘V 粘贴的；删除不再问「确定删除？」，删完弹「已移到废纸篓 撤销」；退出应用前都能撤销，最近 20 步；只在焦点在文件栏里时管用（编辑器里 ⌘Z 照旧撤销文字）。
- **主进程**（新 `src/main/core/fileHistory.ts`）：按作业（`课程/作业文件夹`）记在主进程内存里（和打开的标签一样：页面重新加载还在，退出就没了），最近 20 步，新操作清掉重做。每一步记成「从 a 挪到 b」的一串，a、b 是仓库里的路径或这一步自己的暂存位置（`userData/move-held/<id>/…`，沿用 #38 的）：删除就是挪进暂存，撤销新建 / 导入也是挪进暂存，重做再放回来（内容还在）。暂存的东西**只在这一步被丢掉时**才进废纸篓：超出 20 步、重做被清掉、退出应用（等最多 5 秒）、崩溃后下次启动——从不直接删除。#38 原来「提示关掉就把被替换的放进废纸篓」改掉了（`finishMove` / `undoMove` / 10 分钟期限都去掉），不然之后 ⌘Z 就撤销不了了。每次撤销 / 重做都在工作区锁里重新检查路径（在作业文件夹里、路径上没有符号链接、不是 .git），还比对 dev:inode：别的程序换掉了的就不动。**从不覆盖**：目标位置被占了、东西已经不在了，就做能做的、用中文说清楚哪些没做，这几步从历史里拿掉（不会卡住）。
- **界面**（`hooks/useFileUndo.ts`）：先 `tabs.settle`（要挪走的文件有没保存的修改先存好），撤销 / 重做后关掉被拿走的标签、改掉被挪走的标签和阅读进度、刷新提交面板；刷新文件树，展开、选中、淡入受影响的项并滚到看得见，提示「已撤销：移动「笔记.md」」/「已重做：删除 3 项」。连按几次按顺序做；删除 / 移动还在进行时按的 ⌘Z 等它做完。提示里的「撤销」用同一份历史：只在它还是最近一步时撤销它，不然提示用 ⌘Z 一步一步撤。文件树在自己的滚动区域上接 ⌘Z / ⇧⌘Z 并 preventDefault，菜单「编辑 → 撤销」的角色拿不到（Electron 在 macOS 上先把按键给页面）。删除、撤销、重做之后，焦点回到文件栏里。要拿走的行先用 `--ss-motion-fast` 淡出再做，回来的行淡入；减少动态效果时都是 0。
- **审查**（两轮共 12 条，修了 10 条）：撤销删除失败时暂存的东西会马上进废纸篓（改成留着、说清楚）；撤销 / 重做拿走了选中的文件夹后「新建」还建在它里面；重命名、新建文件夹、重名对话框之后焦点掉到 body 上导致 ⌘Z 没反应；Finder 拖进来还在复制时按 ⌘Z；按住 ⌘Z 自动重复等。
- **已知的**：删掉的东西退出时才从 `userData/move-held` 进废纸篓，所以在废纸篓里「放回原处」会放回应用的数据文件夹，不是作业文件夹（以前删除是直接从作业文件夹进废纸篓）。别的程序用「原子保存」改过的文件（换了 inode）不再算同一个，撤销会提示「已经被换掉了」而不动它。菜单「编辑 → 撤销」没在看得见的窗口里用真键盘试过（测试都是直接把按键发给页面）。
- E2E 新 `file-undo.spec.ts` 10 个（删除不确认、撤销 / ⌘Z / ⇧⌘Z、多项删除算一步、替换的移动、重命名、新建、Finder 拖入、粘贴、连续撤销、编辑器里的 ⌘Z 只撤销文字、有没保存修改的文件删了再撤销修改还在、页面重新加载后还能撤销、20 步上限、减少动态效果）；测试里把 `shell.trashItem` 换成移到临时文件夹，不往真的废纸篓里放东西。单元测试 1400 个、E2E 264 个，合并后并行连跑两遍都通过。安装包指纹不变。没发热更新。

---

## 2026-11-07 · 热更新 0.2.28：文件栏拖动移动（#38）+ 撤销 / 重做 + 「复制」不再挤乱公钥

- **内容**（main 9400800）：#38 拖动移动（多选、重名对话框、拖到编辑区打开）、文件栏 ⌘Z / ⇧⌘Z 撤销重做（删除不再确认）、「复制」按钮定宽。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2489 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.27（线上那份包）→ 0.2.28。0.2.27 里删除文件先弹「把「long.md」移到废纸篓？」（老样子）；0.2.28 里把 before.md 拖到 notes 上就移过去，文件栏里 ⌘Z 撤销、⇧⌘Z 重做、再 ⌘Z 撤销都对；删除 long.md 不弹确认、文件先放在 move-held 里（1 个），点「撤销」放回来，⇧⌘Z 再删、⌘Z 再放回来，最后 move-held 里什么都没有（退出时不往真的废纸篓里放东西）；头像、多启动 3 次、PDF、加粗、MathJax、源码 + 预览、菜单栏图标数字照旧；之后「已是最新」。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 0d51d7bb…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.28，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.28。

---

## 2026-11-07 · ⇧↵ 后新行的字删掉，整行跟着没了（列表、段落）

- **问题**（用户）：列表里按 ⇧↵ 换行，在新行打一个字再退格，这一行就没了，光标跳回上一行末尾，接着打的字跑到上一行，保存后换行也丢了。实测不只列表：段落、有序 / 任务列表的最后，都一样；在一项中间 ⇧↵ 的没问题。
- **原因**：⇧↵ 在一行最后时 DOM 是 `para one<br><br>`（第二个 <br> 撑着空的新行）；删掉新行上的字后 Chrome 留下的也对，但 Vditor 马上用 Lute 重画这一块（`SpinVditorIRDOM`，我们的 keepHardBreaks 补丁在前面），Lute 把一段最后的硬换行丢掉，只剩一个 `<br>`——一段最后单独一个 <br> 显示不出新的一行。Lute 在表格格子里本来就会补上这个占位的 <br>，段落、列表里不会。
- **修法**（只改 `markdownBreaks.ts`）：`keepEmptyLine(html)` 接在重画后面：光标标记 `<wbr>` 紧跟在 <br> 后面、到这一行结尾什么都没有时，补回一个占位的 <br>（和 ⇧↵ 在一行最后时一模一样）；表格格子、代码、预览里不动。在同一次同步重画里做，不闪；Vditor 的撤销快照里也有它。一个修法管了所有删法（退格、⌦、⌥⌫、⌘⌫、删选中的、剪切），输入法结束、查找替换把第二行整个换成空的时也一样。再按一次退格把换行删掉、接回上一行，保存没有多余的空格；离开这一行、保存时和以前 ⇧↵ 后什么都没打一样（不留空行）。
- **审查**（2 条）：查找替换把硬换行后面的一整行换成空的，屏幕上留着一个永远不消失的空行——已修。
- **顺手修的**：文件栏 ⌘Z 撤销重命名后马上 ⇧⌘Z 偶尔没反应（E2E `file-undo.spec.ts` 在满负荷时偶尔失败，压测 6 次失败 1 次）。原因：有焦点的那一行被撤销拿走，焦点掉到 <body> 上，文件树重新读好、把焦点放回来之前按的键不算文件栏的。新的 `hooks/useTreeHistoryKeys.ts`：最后一次焦点在文件栏里、之后没点过文件栏外面、焦点也没进别处时，焦点在 <body> 上按的 ⌘Z / ⇧⌘Z 照样算文件栏的。E2E 加了一个（去掉修法会失败），压测 88 次全过。`reading-position.spec.ts:133` 在两个工作流同时跑 E2E 时失败过一次，压测 78 次没复现，没动。
- **另外发现、还没修**：任务列表（`- [ ] …`）里改了任何一项再保存，这一个列表的每一项都存成 `- [ ]  …`（两个空格）：Lute 重画任务项时在勾选框后面写了两个空格。GitHub 上显示一样，但每次保存都多出无关的改动。
- 单元测试 1405 个、E2E 269 个通过。安装包指纹不变。没发热更新。

---

## 2026-11-07 · 行首 `$$`：接着打字才变公式块，挪光标就是行内公式

- **需求**（用户）：行首打 `$$` 现在马上补成公式块；改成「打了 `$$` 接着打字才补全，否则不补全」，因为可能想先打两个 `$`、再回到中间写行内公式。用户定的：`$$` 留着没动就离开时变成空公式块。
- **原来的样子**（实测）：行首 `$$` 马上变成公式块；`$$` 后按 ← 想回到中间，光标跳出公式块、回到**上一行末尾**，接着打的字跑到上一行，下面留个空公式块。
- **现在**（新模块 `components/workspace/markdownDollars.ts`，`MarkdownEditor.tsx` 只改了 22 行）：行首打 `$$` 先是两个普通的 `$`（这一段标 `data-math-pending`）；接着打字（任何字、空格、回车、⇧↵、Tab）就照原来的路子变成公式块、字在块里，和以前一样；挪光标（←→、Home、点鼠标）就不补全，`$` 中间打字是行内公式 `$x$`（KaTeX）；`$$` 还单独在一行时离开这一段、编辑器失去焦点（焦点还在应用里时）、换标签、⌘S，变成空公式块。存文件时取内容的那一步（`closeDollarLines`）把还在等的行换成空公式块，**存下来的文件里从不会有单独一行 `$$`**（不然重新打开时它后面整篇都被当成公式）。列表项、引用、任务项里一样。
- **做法要点**：`holdDollars` 包在 Lute 的 `SpinVditorIRDOM` 外面（在 keepHardBreaks 之后）：光标紧跟在刚打的、单独一行的 `$$` 后面时，重画前把两个 `$` 换成 Lute 不动的占位字符（U+FFFC），重画后再换回来。`watchDollars` 在 Vditor 和 editorKeys 之前听按键：接着打字就关掉暂停、让 Vditor 自己转换（结果和以前一模一样）；selectionchange（光标离开）、focusout、⌘S 只转换这一段，光标留在原来的地方。撤销：⌘Z 先回到还在等的 `$$`，再回到打 `$$` 之前；转换不单独占一步。
- **审查**（5 条，修了 4 条）：整篇或整个容器重画时把还在等的 `$$` 当成没闭合的公式块、吞掉后面整篇（高，已修）；输入法标点、粘贴等不经过按键的字跟在等着的 `$$` 后面时存出单独一行 `$$…`（已修）；切走再回到标签时光标被放进公式块隐藏的 `$$` 标记里（高，已修）；⇧↵ 的段落里改另一行时新公式块里留下 `<wbr>`（已修）。没改：在已经有字的一行开头打 `$$`（如在 bbb 前面）照旧马上变成包着 bbb 的公式块（和以前一样）。
- **已知的、和以前一样的**：工具条「公式」按钮在 `$$` 还在等时点可能多出一个空公式块；行内公式 `$x$` 里的字全删掉剩 `$$` 时照旧存成单独一行（不是这次的情况）；Lute 自己重画整个列表时会把 `- $$` 下面的子列表并进公式块；任务项里打 `$$x` 块里会多一个乱码字符（Lute 的老问题）。
- E2E 新 `math-dollars.spec.ts`（每种情况都看存下来的文件，行内 `$x$` 渲染成行内 KaTeX，旧的 ← 问题没了，撤销），单元测试 `tests/ui/markdownDollars.test.ts`（真的 Lute）。合并后单元测试 1440 个、E2E 287 个，并行连跑两遍都通过。安装包指纹不变。没发热更新。

---

## 2026-11-08 · 任务列表存成两个空格、#39 公式块前后打不了字、评语窗口关闭没有动画

- **任务列表**（`markdownTasks.ts`，`keepTaskMarkers` 包在 Lute 的 `VditorIRDOM2Md` 外面）：原因在 Lute 把编辑区转回 Markdown 这一步——打开时「- [ ] task」画成 `<input type="checkbox"> task`，分隔的空格进了这一项的文字里；转回去时 Lute 写「[ ]」再自己加一个空格、再接上本来就以空格开头的文字，所以改了列表里任何一项再保存，整个列表每一项都是两个空格（还把勾上的都写成大写 [X]）。现在转换前把勾选框后面的空格换成私用字符 U+E001 做标记，转换后只在这些位置写一个空格；原文件里有同样文字的项照原来的空格和 x/X（没动的项一个字节都不变，真实文件里勾上的都是小写 [x]）；文件里本来就有 U+E001 时不管、照旧。审查修了：以标题开头的任务项（「- [ ] # 第一题」）被拆成两行、代码块里像任务的行影响真任务、同样文字的几项互相影响。只读模拟用户真实文件里的 262 次改动：只改一行的从 12 次变成 218 次（剩下的是 Lute 重写整个列表的别的格式化，和勾选框无关）。
- **#39 公式块**（zMr2010：列表里引用中的 `$$asdfasdf$$` 两边打不了字，只能切到源码模式）：一行的 `$$…$$` 是公式块，在列表项、引用里是最后（最前）一样东西时，光标根本到不了它外面，点公式左右、按方向键、回车都进到公式里。用户定的：点公式左边 / 右边（或上面 / 下面）、在公式第一行按 ↑（最前面按 ←）/ 最后一行按 ↓（最后面按 →），光标到块外面——旁边有一行就到那一行，没有就在同一个容器里（同一个列表项、引用里，不是新的列表项、不出引用）新建一个空行（`p[data-math-gap]`，离开时没打字就拿掉、保存时不算）；点在公式的字上照旧编辑公式（`markdownMathCaret.ts`）。保存：原来写成一行的 `$$…$$` 没改就逐字节不变，改了还是一行写成 `$$…$$`，多行的照旧多行；不再在列表里的引用末尾多写一行空的 `>`（`markdownMathLines.ts`：打开时扫原文标出一行的公式块，Lute 重画时带着这个标记，`keepSourceBlocks` 之后把它们改回一行）。只读扫描真实文件：44 个有 `$$` 的文件原样保存逐字节不变，316 个一行公式改了还是一行。审查（9 条）修了：列表项开头的公式前新建的行里回车再打字会把公式内容删掉（高）、新建的行上 ⌦ / 退格把公式变成普通文字或删掉外面的引用、点文档下面的空白处光标进了最后一个列表项、留下的标记吞掉下一次工具条操作等。没改：代码块、HTML 块（代码块没有这个问题；HTML 块点预览旁边也会进源码，需要另外的规则）；引用里公式旁边普通段落的 ↑↓（和以前一样）。
- **评语窗口没有关闭动画**（用户）：「老师的评语」窗口、「老师的评语」列表、「老师给了新的评语」三个弹窗都是 `{open && <Modal open …/>}`，一关就整个拿掉，antd 的关闭动画来不及放。新的 `hooks/useClosingModal.ts`：关的时候留着、把 `open={false}` 交给 Modal 放完关闭动画，内容停在关之前的样子（不然动画里会变成「这份评语已经不在了」），`afterClose` 时才拿掉；减少动态效果时 antd 不放动画，马上没了。E2E：点了关闭，弹窗还在、有 `*-leave`、内容不变，然后没了；减少动态效果时开关都没有动画。去掉修法这条会失败。直接在 main 上改的（用户新定的做法）。
- 合并后单元测试 1508 个、E2E 366 个，main 上连跑两遍都通过。安装包指纹不变。

---

## 2026-11-08 · 热更新 0.2.29：编辑器的几处修复、行首 `$$`、#39、评语窗口动画

- **内容**（main 7dc1d73）：⇧↵ 新行删字后整行没了、文件栏 ⌘Z 焦点、行首 `$$` 接着打字才变公式块、任务列表两个空格、#39 公式块前后打字和一行 `$$…$$`、评语窗口关闭动画。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2509 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.28（线上那份包）→ 0.2.29。0.2.28 里改任务列表一项后存成「- [ ]  task oneZ\n- [X]  task two」、⇧↵ 新行打字再退格再打字存成「para oneY」；0.2.29 里分别是「- [ ] task oneZ\n- [x] task two」、「para one  \nY」，行首 `$$` 按 ← 再打字存成 `$x$`，列表里引用中公式块右边点一下打字存成「   > $$asdfasdf$$\n   >\n   > X」（公式还是一行）；文件栏拖动 / ⌘Z、多启动、PDF、加粗、MathJax、源码 + 预览、菜单栏图标数字照旧；之后「已是最新」。**坑**：那时 GitHub 的头像地址很不稳（502、20 秒超时），应用按设计显示首字母、要等回到窗口才重试；检查脚本改成先发一次 focus 让它重试，GitHub 慢（> 5 秒）或不给时这一项记「跳过」（头像这次没改）。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 ff7d71f4…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.29，同样的检查全部通过（这次头像也加载出来了）。
- 发版仓库的 CHANGELOG 补上了 0.2.29。

---

## 2026-11-08 · 菜单栏图标每次更新后都跑到最后

- **问题**（用户）：每次（热）更新后，菜单栏的图标都排到最后，之前拖好的位置没了。
- **原因**（实测确认）：macOS 把用户 ⌘ 拖好的菜单栏图标位置记在应用自己的偏好设置里（`NSStatusItem Preferred Position Item-0`，别的应用如微信、Tailscale 都有），我们的 `com.springsense.homework` 里一直没有。退出时 `deadlineTray.stop()` 调 `render()` → `tray.destroy()`，也就是自己 `removeStatusItem`，macOS 就把这个位置删掉了；热更新要重启，所以每次更新后图标都是「新的」，排到最后。实验（开发版 Electron，偏好在 `com.github.Electron`）：先写进位置 300，开应用、正常退出——修之前退出后这个键没了，修之后还在。
- **修法**（`src/main/tray.ts`）：`stop()`（只在退出时调）只停计时器、清掉 Dock 角标，不再自己拿掉菜单栏图标，进程退出时它自己就没了。设置里关掉「菜单栏图标」时照旧拿掉。单元测试改成：退出时不 destroy、之后不再重算。
- **注意**：以前每次退出都把位置删了，所以更新到这一版后要把图标再 ⌘ 拖到想要的位置一次，之后就记住了。
- 单元测试 1508 个、E2E 366 个通过。直接在 main 上改的。没发热更新。

---

## 2026-11-08 · 热更新 0.2.30：菜单栏图标记住位置

- **内容**（main cfaa798）：退出时不再自己拿掉菜单栏图标（见上一条）。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2509 KB。
- **本地实测**（`--dry-run`，打包版 0.2.0，隐藏窗口、临时数据目录）：0.2.0 → 0.2.29（线上那份包）→ 0.2.30，前几版的功能都照旧（编辑器四项、文件栏拖动 / ⌘Z / 删除撤销、头像、多启动、PDF、加粗、MathJax、源码 + 预览、菜单栏图标数字），之后「已是最新」。图标位置本身用开发版 Electron 实验验过（退出后位置还在）。**坑**：会话的临时目录被清掉过，之前的检查脚本和发版仓库的克隆都没了，这次重写了检查脚本、重新克隆了发版仓库。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 25c8bb9e…）。**线上复核**：0.2.0 按默认地址直接更新到 0.2.30，同样的检查全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.30。

---

## 2026-11-08 · 发布检查脚本放进仓库：`npm run release:check`

- **为什么**（用户同意）：以前每次发热更新的打包实测脚本都写在会话的临时目录里（hotNNN/check.cjs），临时目录被清掉过一次，只能重写。现在放进仓库：`scripts/check-hot-update.cjs`，`package.json` 加了 `release:check`（不参与构建，安装包指纹不变）。
- **用法**（发布步骤）：
  1. `npm run release:hot -- --version x.y.z --dry-run --out /tmp/hot-x.y.z --notes "…"`：只生成更新包。
  2. `npm run release:check -- /tmp/hot-x.y.z`：本地实测。自动下载线上现在的版本当「上一版」，用 `release/mac-arm64` 里的 0.2.0 打包版、隐藏窗口、临时数据目录，本机起更新服务：0.2.0 → 线上的版本 → 这个更新包。
  3. `npm run release:hot -- --version x.y.z --no-build --notes "…"`：发布，比对上传的包和实测的那份 sha256。
  4. `npm run release:check -- live`：线上复核，0.2.0 按默认地址直接更新到线上最新。
- **查的东西**：更新后的版本和 hot/state.json；免费 AI 的说明；设置里账号卡片的 GitHub 头像（`CHECK_GITHUB_LOGIN`，默认 Kevinnb66699；GitHub 慢或不给时只要求地址对、记「跳过」）；应用开着时多启动 3 次状态干净；菜单栏图标数字（测试状态）；PDF 画出来、中文标点旁的加粗、MathJax 兜底；文件栏拖进文件夹、⌘Z / ⇧⌘Z、删除不确认、撤销后暂存清空；编辑器四项（任务列表一个空格、⇧↵ 新行退格、行首 `$$` ←、#39 公式右边）按字节比对存下来的文件；源码 + 预览切换；最后「已是最新」。最后一行打印 `[check] 全部通过：…` 或 `[check] 失败：…`（带截图路径），完整结果是标准输出的 JSON。临时文件都在系统临时目录，不碰你自己的应用数据。以后加了新功能，把要实测的那一项加进这个脚本。
- 试过：本地模式 0.2.0 → 0.2.30（自动下载）→ 0.2.31（只生成、没发布的测试包）全部通过；线上模式 0.2.0 → 0.2.30 全部通过。

---

## 2026-11-08 · 「即时渲染 | 源码 + 预览」切换加上滑动动画

- **问题**（用户截图）：切换编辑模式时选中的底色没有动画。原因：换模式时每个 Markdown 标签的编辑区（连同工具条）整个换成新的编辑器，旧的复制一份淡出（`useMarkdownMode.ts` 的 crossFade）；新工具条上的开关一挂上就已经选中新模式，旧的跟着复制品淡出——看起来只是闪一下。
- **修法**：选中的底色单独一块（`.modeThumb`，`MarkdownToolbar.tsx`），位置和宽度由新的 `hooks/useSegmentThumb.ts` 量按钮写进来，`transform` / `width` 用 `--ss-motion` / `--ss-ease` 过渡（减少动态效果时为 0）。新挂上的开关从原来那一格滑到新的一格；淡出的复制品里不显示这个开关（`[data-md-switch]` visibility hidden），只看到底色滑过去。宽度变了（工具条窄了只剩图标、没在看的标签显示出来）直接放到位、不滑。
- **坑**：每个打开的 Markdown 标签都有一个开关，换模式时一起换新的。第一版把「上次选中的是哪一格」记在一个共用的地方，先挂上的（多半是没在看的标签）就把它改成了新的，看得见的那个读到「没变」就不滑。改成记「这一次从哪一格换到哪一格、什么时候」，500 毫秒内挂上的开关都从原来那一格滑过来；看不见（宽度 0）的直接放到位。
- E2E（`markdown-source.spec.ts`）：点了之后新工具条上的底色在过渡、淡出层里的开关看不见、最后和选中的按钮对齐，减少动态效果时过渡是 0；去掉滑动这条会失败；整个文件压测 3 遍 48 个全过。单元测试 1508 个、E2E 367 个通过。直接在 main 上改的。没发热更新。

---

## 2026-11-08 · 热更新 0.2.31：编辑模式切换的滑动动画

- **内容**（main 12a0fec）：「即时渲染 | 源码 + 预览」选中的底色滑过去（上一条）。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2510 KB。第一次按新的发布步骤走（`npm run release:check`）。
- **本地实测**：`npm run release:check -- <dry-run 目录>`，0.2.0 → 0.2.30（自动下载的线上那份）→ 0.2.31，全部通过。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 df5ae75d…）。**线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.31 全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.31。

---

## 2026-11-08 · 和 Typora 对比后修的 12 个编辑器 bug

- **背景**：用户让对比我们的 Markdown 编辑器和 Typora。调研（自己的功能清单、Typora 官方文档、在真实应用里实测 230 个操作）找出一批会丢内容 / 存错的 bug 和缺的功能。用户：「我们不用做的和typora一模一样，我们只想要一个好用的markdown编辑器，先把这些bug修复了吧」。用户定的：⌘U 暂时保留（还是 Vditor 的代码块）；撤销的粒度不变，只修丢字；光标在词中间按 ⌘B / ⌘I 加在整个词上；长文档卡顿查一下、便宜的就修。四组并行（各自的 worktree，只跑相关的 spec，审查只读改动），合并后 main 上全量 E2E 连跑两遍。
- **撤销**（`markdownUndo.ts`，包住 Vditor undo 的 addToUndoStack / undo / redo / recordFirstPosition）：打字后 0.8 秒内按 ⌘Z 会把还没记下的这一段和上一段一起撤掉、⇧⌘Z 找不回——现在撤销 / 重做前先把没记下的输入记成一步；刚打开就打字时第一次修改撤销不了——现在第一次改动前先把打开时的样子记成最底下一步。Vditor 自己记第一步光标时会拆文本节点、动选区，改成在复制出来的编辑区上记（顺带修好了：打开 0.8 秒后第一个键是表格格子里的 ⇧↵ 时换行丢了）。撤销后打字再马上 ⇧⌘Z 不再盖掉新打的字。
- **表格**（`markdownTables.ts`）：格子里打 `|` 删字、整行错位——现在存成 `\|`（Lute 把行内代码里的 `\|` 存丢的老问题也一起好了）；往格子里粘贴多行——用 `<br />` 连起来留在格子里（行内代码、公式原文里用空格），带块的 HTML 粘成纯文字；Tab / ⇧Tab 会选中下一格的全部内容——现在光标放到下一格文字最后；新建的表格前面多一个空行（`markdownBlocks.ts` 把两个以上的空行收成一个）；格子里打了 `|` 再退格会留下一个用户没打的反斜杠（审查发现，已修）。
- **按键和块**（`editorFormat.ts`、`editorKeys.ts`）：代码块（还有公式块、HTML 块）开头按退格会删掉 ``` 和语言、代码变成一段——现在有内容的块开头退格什么都不删，空块退格删掉块；标题开头按回车留下空的 `## `——现在在标题上面插一个空段落，标题不变；空的子列表项按回车把整个列表变松散——现在往外缩一级；光标在词中间按 ⌘B / ⌘I 插入空的 `****` 并存进文件——现在加在整个词上（连续的汉字算一个词），在空白处插的空记号没打字就离开时去掉；⌘K 后打 / 粘贴网址变成 `https://https://…`——现在选中占位的 `https://`，选中的文字本身是网址时直接当链接地址；「源码 + 预览」里也加了 ⌘K。工具条的「加粗」按钮和 ⌘B 用同一套规则。审查修了：Setext 标题下面的 `===` 被当成开头的 `#`、Windows 的 Ctrl+Backspace。
- **粘贴、字体、卡顿**（`markdownPaste.ts`、`markdownPerf.ts`）：从飞书 / Google 文档粘贴整段变粗体、`**` 跑到单独一段——现在粘贴前先按样式把 HTML 整理好（`font-weight:normal` 的外层去掉，粗体 / 斜体 / 删除线按样式认，跨段的加粗拆到每一段，标点用 ⌘B 同样的规则挪到外面），按回车再粘贴几段时不多留一个空行。自定义字体打开后正文变成代码字体代码字号——`wallpaper.css` 的选择器不再匹配编辑区的根 `pre.vditor-reset`；Markdown 正文用界面字体和字号、代码用代码字体（`--md-font` 等变量，设置关着时和以前一样），审查后补了公式 / HTML 预览和大字号时标题比正文小的问题。长文档（5000 行、76 KB、有公式表格代码）打字：每个键 p50 约 110 毫秒（每个键都是长任务）→ 约 39 毫秒、几乎没有长任务。原因：编辑框是 `container-type: size`（只为了 scroll-past-end 的高度），每次排版都重算整篇的样式（改成 ResizeObserver 写 `--ss-ir-height`）；Vditor 每个键都重建一次不显示的大纲（看不见时跳过）；表格观察器每次读 186 个表格的 scrollLeft（只读滚动过的、只重标变了的）。
- **还没做、报告了的**（卡顿）：每次停顿时 Vditor 把整篇转回 Markdown + 我们的保存检查，5000 行文档里一次约 0.35 秒（第一次约 0.65 秒），要改成空闲时算，约 1–2 天；Vditor 自己每个键约 6.5 毫秒的强制排版，要改 Vditor，约 1 天；阅读进度每次移动光标从头数一遍（约 1.7 毫秒），约 2 小时。另外：新加的表格前 Lute 还会多写一个空行的情况、HTML 段落里的 `<br>` 粘贴后成了软换行（和以前一样）。
- 合并后单元测试 1556 个、E2E 446 个，main 上连跑两遍都通过。安装包指纹不变。没发热更新。

---

## 2026-11-08 · 热更新 0.2.32：12 个编辑器 bug

- **内容**（main 407a2a9）：上一条的 12 个修复（撤销、表格、按键和块、粘贴、自定义字体、长文档卡顿）。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2532 KB。
- **本地实测**：`npm run release:check -- <dry-run 目录>`，0.2.0 → 0.2.31 → 0.2.32 全部通过。检查脚本加了三项（表格格子里打 `p|q` 存成 `xp\|q`、光标在词中间 ⌘B 存成 `one **two** three`、代码块开头退格 ```` ```py ```` 还在），提交在 `scripts/check-hot-update.cjs`。
- **发布**：`--no-build`，上传的包与实测的逐字节相同（sha256 2dd20640…）。**线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.32 全部通过。
- 发版仓库的 CHANGELOG 补上了 0.2.32。

---

## 2026-11-08 · 液态玻璃：三块分开、留 8px、不画分隔边框

- **用户要的**：液态玻璃下导航栏、顶栏、页面底板贴得太紧，「两个栏之间留点白」「开了液态玻璃就不用边框了」；默认显示（不开壁纸、磨砂）一点不动。
- **做法**（`wallpaper.css`，main 516068f）：导航栏或顶栏选了液态时（`html[data-wallpaper=true]:is([data-liquid~=rail],[data-liquid~=header])`），外壳 `padding` / `gap` 和顶栏 `margin-bottom` 都是 `--liquid-gap`（8px），三块的 `border` 去掉（液态自己的亮边留着）。坑：外壳 `.app` 是 `height:100%` 且没有全局 `box-sizing`，加 padding 会撑出窗口 16px——液态时加 `box-sizing:border-box`。切换材质时间距用 motion tokens 过渡（壁纸开着时外壳 `gap:0` 起步，`normal` 不能过渡）。
- `e2e/appearance.spec.ts` 液态用例：磨砂时间距 0、边框 1px；液态时四边、三块之间都是 8px、边框 0、底边不撑出窗口；换回磨砂和原来一样；减少动态效果时过渡 0。用户看截图后确认「可以」。

---

## 2026-11-09 · issue #40 作业广场、#41 AI 一键订正、#42 使用指南

- **用户定的**（先问清楚再做）：#40 作业广场放在 GitHub 公开仓库（`Kevinnb66699/SpringSense-Homework-Plaza`，还没建，发布前再问用户），异议由发布的人或管理员通过；#41 放在「AI 检查」面板里；#42 做功能介绍页 + 第一次打开的引导（老用户也弹一次）+ 界面上的小「?」，入口是顶栏右边的「?」（不进导航栏）。三个包各在自己的 worktree 里做（只跑相关 spec），各自审查只读改动再修；合并后四个方向的整体审查 + 每个方向一个反驳者，确认 13 条（2 条中等），一个代理在 worktree 里全修了；main 上全量 E2E 连跑两遍都通过（463 个，20 个照常跳过），单元测试 1652 个。安装包指纹不变（b039f553ede75315），package.json 没动，可以热更新。没发热更新、没回复 issue。
- **#40 作业广场**（`src/shared/plaza.ts` 纯逻辑、`src/main/core/plaza.ts` 网络 / 缓存 / 操作、`api.plaza.*`、`store/plaza.ts`、`hooks/usePlazaPage.ts`、`hooks/usePlazaActions.ts`、`components/plaza/*`、导航栏「作业广场」`/plaza?item=N`）：
  - 一条作业 = 一个 issue：正文给人看的 Markdown + 隐藏块 `<!-- springsense-plaza v1 {json} -->`（课程键、名称、说明、时间安排、updatedAt；JSON 里 `<` `>` `&` 转义，内容关不掉注释）；评论 = 讨论；异议 / 决定 = 带各自隐藏块的评论。全部严格校验（长度沿用 MANUAL_TITLE_MAX / MANUAL_NOTE_MAX），坏的忽略；App 里发的评论去掉隐藏块（多层嵌套也去），冒充不了异议 / 决定。说明在 GitHub 上放进比里面反引号更长的代码块里（没有 HTML、不会 @ 人）。标题前加 `[2026-CSF]`：没有推送权限的人加不了 label。
  - 课程键 = 上游仓库名（没有上游时用自己作业库的名字，fork 默认同名），不分大小写。
  - 谁能做什么：看和拉取不要 Token；发布、评论、提异议要（fine-grained Token 写不了别人的公开仓库，GitHub 回 403 后才提示）。通过 / 拒绝 / 修改 / 删除 = issue 作者或对广场仓库有 push 权限的人；决定评论只认作者或 OWNER / MEMBER / COLLABORATOR。通过时比对打开时看到的内容（seen），被改过就不通过。
  - 拉取 = 建一个带 `plaza: {repo, number, updatedAt, changedAt?}` 的手动作业（可选字段，旧版本照样读写）；之后读广场时（有链接的副本时刷新后也读）跟着改，完成记录保留，卡片上 3 天内写「已按作业广场更新」。自己的作业被删（在别处关掉）后看到时取消链接，可以重新发布；别人的副本只是不再跟着改。
  - **坑**：没 Token 时 GitHub 每 IP 每小时 60 次，**不带 Authorization 的 304 也算次数**（文档写的），学校同一个出口 IP 的人共用——没 Token 时列表 / 详情 5 分钟内复用、同时的读合并、详情先用列表里那份；有 Token 时 30 秒 / 15 秒。GitHub 写后读有几秒延迟：自己刚写的内容在本地叠加一会儿。发布超时 / 回包坏了：记下发出去的块，下次先在列表里找同一条再决定发不发（不发重复的）。强制重读失败时，通过 / 修改 / 异议不用旧缓存继续。
  - `tests/live/plaza.live.test.ts`（`E2E_GITHUB=1`）只写 `Kevinnb66699/homework-app-test`、用完关掉，还没跑过。
- **#41 AI 一键订正**（`src/shared/aiFix.ts`、`store/aiFix.ts`、`hooks/useAiFix.ts`、`components/workspace/AiFixSection.tsx`）：和 AI 检查同样的输入、上限和「第一次发给某个供应商前确认」，有检查结果时一起发；AI 回 JSON `{file, find, replace, reason}`，本地校验：文件必须是发过去且能改的（先按完整路径对，对不上不挪到同名文件上）、原文在当前内容里恰好出现一次，最多 30 处，其余计数说明。每处显示原来 → 订正后（可以改），「应用」时按当前内容重新定位，变了就提示「内容已经变了，没法应用」；文件开着时改在编辑器里（⌘Z 能撤），没开时写盘。笔记本、二进制不订正。**坑**：即时渲染里 setValue 会让整块经过 Lute 重排——`markdownBlocks.ts` 的 keepSourceBlocks 加了 `rebase(text, html)`，应用后把基准换成应用后的原文（最多记 50 个旧状态），未动的块和 ⌘Z 都逐字节一样；动 Vditor 时重跑 `tests/ui/markdownBlocks.test.ts` 和 `e2e/ai-fix.spec.ts`。
- **#42 使用指南**（`src/renderer/src/guide/*` 内容是数据、`components/guide/*`、`pages/GuidePage.tsx` `/guide`）：顶栏「?」= 当前页说明 + 快捷键 + 「打开完整使用指南」；指南按模块写全部功能、快捷键表、搜索（每一句都对着代码核过）；引导 12 步（找导航栏按钮文字 / aria-label，找不到的跳过；顺序和导航栏一致），开始放时就记 `guideTourSeen`（可选字段），老用户也放一次；有弹窗时先停、关了从那一步接着放；没有课程的新用户先做首次使用清单，看板出来了再放；指南里「重新看一遍引导」。小「?」提示约 15 处（共用 HelpHint，不放在 label 里面，免得改了控件的读屏名字）。E2E 默认 `SPRINGSENSE_NO_TOUR=1`（`e2e/app.ts`），`release:check` 多一次不关引导的启动检查引导出来、跳过后能点。
- **顶栏的「?」占了约 44px**：工作区顶栏同时有更新提示和「N 门课需要处理」时（最挤）截止日期会被截掉一截（1280 时 −19px）。用户选「提前收起按钮文字」：新的容器名 `app-header-packed`（`.header` 里有 `[data-refresh-problems]` 时），每一级都提前约 44px——更新提示 1534、「上次刷新」和「门课需要处理」1394、终端 / 在 Finder 中打开 1314、刷新只留图标和间距收紧 1164 以下（窗口宽度）。用加「?」之前的构建量过：之前 1024 以上每个宽度都放得下（1024 本来就截），现在也一样。`header-layout.spec.ts` 补了这种情况的检查，WIDTHS 加了 1165、1315、1395、1535。
- **用户看过演示后**（独立的演示数据目录 + 本机假 GitHub + 免费 AI）：引导弹窗的按钮改成和「添加作业」等弹窗一样的 antd Button（主题高度 34px），打开时焦点放在卡片上（Enter = 下一步，Tab 进按钮），「下一步」不再一直亮着焦点光圈（main 4e28f79）。用户确认「可以」。
- **待用户决定 / 看**：建广场仓库（公开、开 issues）；管理员关掉的作业，作者能不能重新发布（现在能）；没 Token 时 5 分钟才看到别人的新评论（除非点「刷新广场」）；三个功能的界面只在测试截图里看过。

---

## 2026-11-09 · 建好作业广场仓库；对真 GitHub 测了一遍

- **仓库**（用户同意后用 gh 建的）：https://github.com/Kevinnb66699/SpringSense-Homework-Plaza ，公开、开 issues，关了 wiki 和 projects；README 说明每个 issue 是一条作业、要在应用里发布和修改（正文最后的隐藏块别在网页上改）、发布评论要 classic Token（`public_repo` 或 `repo`；fine-grained 写不了）。不带 Token 读仓库和 issues 都是 200，应用自己的代码（`listPlaza`，默认仓库常量）读到 `state: 'ok'`、0 条。
- **真 GitHub 冒烟测试**（`E2E_GITHUB=1 … tests/live/plaza.live.test.ts`，只写私有测试仓库 homework-app-test，跑完把 issue 关掉）：第一次失败——发布后马上读列表没有刚发的那条。**坑**：GitHub 的 issue 列表在新建后几秒内可能还没有它；之前只有「列表已经读过」时才把刚发的放进去，之后一次新的读取（或「刷新广场」）又把它冲掉了。改成 `published` 记着这次运行里刚发布的：列表里还没有时放在最前面，读到了 / 删掉了 / 过了一分钟就不记了（`core/plaza.ts`，单元测试已确认旧代码会失败）。再跑一次真 GitHub 测试通过，测试仓库里没留下开着的 issue。
- 全量 E2E 一次 `memo-sort.spec.ts`「长的列表里自动排序：用键盘打勾…」失败，单独连跑 5 次都过、再跑全量 463 个全过——只在满负荷时偶尔失败，和这次改动无关，记一下。

---

## 2026-11-09 · 热更新 0.2.33：作业广场、AI 一键订正、使用指南、液态玻璃间距

- **内容**（main bfea66b）：#40 作业广场、#41 AI 一键订正、#42 使用指南（顶栏「?」、指南页、第一次打开的引导、小「?」提示）、液态玻璃三块分开留 8px、顶栏最挤时提前收起、引导弹窗用 antd 按钮、刚发布的作业等 GitHub 列表跟上。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2611 KB。发布前扫过更新包：没有 DeepSeek Key、GitHub Token、私钥。
- **检查脚本**（`scripts/check-hot-update.cjs`）：最后多开一次应用、GitHub 接口用真的（前面为了离线指到 127.0.0.1:9），进「作业广场」要读到真仓库（空的时候「作业广场上还没有作业」），「还没开放」「读不出来」「次数用完」都算失败；只读不发。第一次把这一步放在中间、用的还是 127.0.0.1:9，页面显示「无法连接 GitHub」——是检查脚本的问题，挪到最后单独启动后通过。引导检查（guide 包加的）照常：0.2.33 第一次启动出引导、跳过后记下。
- **本地实测**：`npm run release:check -- <dry-run 目录>`，0.2.0 → 0.2.32（线上）→ 0.2.33 全部通过。
- **发布**：`--no-build`；和实测的那份比，manifest 只有 publishedAt 不同，文件列表和更新包逐字节相同（`bundles/0.2.33.ssb` sha256 e58468c3…，服务器上下载回来也一样）。
- **线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.33（线上）全部通过（作业广场读到真仓库、0 条）。发版仓库的 CHANGELOG 补上了 0.2.33。
- issue #40、#41、#42 回复（怎么用、作业广场仓库地址、Token 要求）并关闭（用户同意）。现在没有开着的 issue。
- **安装包**：用户要把线上安装包也更新到 0.2.33；启动器这次不改（用户选的），应用图标用户在 Claude Design 里画（提示词 `docs/UI设计提示词.md` 的 I 节），拿到图标后再打安装包、发到发版仓库。

---

## 2026-11-09 · 0.2.33 安装包，发到发版仓库

- **内容**：和线上热更新 0.2.33 同一份代码。安装包版本从 0.2.12 改成 0.2.33（`package.json` / `package-lock.json`），以后的热更新要比 0.2.33 大。用户定的：启动器这次不改（同时启动多次偶尔弹错的问题留着）；应用图标保持 Electron 默认的（「现在默认的 icon 还挺好看的，暂时保留不变」），图标提示词留在 `docs/UI设计提示词.md` 的 I 节备用。安装包兼容指纹没变（b039f553ede75315）。
- **打包**：`electron-builder --mac dmg --arm64 -c.directories.output=release/0.2.33`（`release/mac-arm64/` 还是 0.2.0，release:check 要用它）。`SpringSense Homework-0.2.33-arm64.dmg`，170,902,196 字节，sha256 cfef7408…。
- **检查**：Info.plist 和 app.asar 里的 package.json 都是 0.2.33、`out/main/shell.json` 指纹对；`codesign --verify --deep --strict`、`hdiutil verify` 通过；app.asar（解到 scratchpad）和安装包资源共 814 个文件里没有 DeepSeek Key、签名私钥、GitHub Token。挂载 DMG 直接运行里面的应用（独立数据目录）：「0.2.33（安装包自带）」、对线上「已是最新」（没下载热更新）、内置 git 2.53.0、免费 AI 的说明、作业广场读到真仓库；本地签了一个 0.2.34 测试包（用完删掉、没上传），新安装包下载、校验、重启后运行 0.2.34。
- **发布**：发版仓库 [v0.2.33](https://github.com/Kevinnb66699/SpringSense-Homework-Releases/releases/tag/v0.2.33)（Latest，v0.2.12、v0.2.10 留着），附件 `SpringSense-Homework-0.2.33-arm64.dmg`，说明里写了比 0.2.12 安装包新增的、安装步骤、重装后 Token / Key 要重新填、SHA-256；CHANGELOG 的 0.2.33 下补了一行安装包。不登录从 `releases/latest/download/…` 下载回来（93 秒）SHA-256 一致。

---

## 2026-11-09 · 作业广场：只留一个「刷新」；没选课的作业也能发布

- **用户反馈**：作业广场页上顶栏「刷新」和工具条「刷新广场」两个按钮令人费解；没有本地文件夹的作业为什么不能发布到作业广场。用户同意按建议改（main 584cc73，没发热更新）。
- **一个刷新**：去掉「刷新广场」；顶栏「刷新」（还有定时自动刷新）一开始，作业广场页就马上重新读（不等课程同步完）。**坑**：只看 `state.running` 由假变真会漏——刷新很快结束时两个事件可能在 React 渲染前一起到，effect 只看到最后的 false。改成 refresh store 里数「开始了几次」（`started`，在 setState 里同步算），页面看到它变了就重读（`hooks/usePlazaPage.ts`）。出错时的「重试」照旧。
- **没选课也能发布**：真正的要求是「属于哪门课」（作业广场按课程分，同学们按课程找、拉到对应的课上），不是文件夹——文件夹本来就是第一次点「打开」才建。现在：卡片「…」里每个没发布过的作业都有「发布到作业广场」；没选课（或课认不出课程代号）的先弹「发布到作业广场」选一门课（只设上课程、不建文件夹，`hooks/usePublishToPlaza.ts` + `components/plaza/PlazaPublishCourseModal.tsx`），再发布。「添加作业」里「同时发布到作业广场」一直显示，没选课时勾不了并说明原因；文件夹的说明写清楚「不会马上建，不点「打开」就不建」。使用指南、顶栏「?」的作业广场说明跟着改。
- **测试**：`e2e/plaza.spec.ts` 改用顶栏「刷新」、检查没有「刷新广场」；新加没选课的作业从「…」发布（选课弹窗、发布后本地设上课程、没建文件夹）；`tests/rendererHooks.test.ts` 加 `started` 计数。截图坑：隐藏窗口里 antd 弹窗刚打开时还在出现动画的起点（看不见），截图前等 `.ant-modal` 没有 appear / enter 的类。全量 E2E 463 个通过，单元测试 1654 个。

---

## 2026-11-09 · 没有课程库的科目也能发布到作业广场（自己填科目名）

- **用户**：「有些作业就是没有专门的课程库啊，这种作业也应该可以发布到作业广场」。问了怎么分类，用户选「自己填科目名」（不是统一放「其他」、也不是管理员定科目表）。main 2005de4，没发热更新。
- **数据**：作业广场一条作业的科目（隐藏块的 `course`）现在是课程库的仓库名（如 2026-CSF），或者自己填的科目名（`plazaSubject`：去掉两头空白后 1–20 个字，不能有方括号——标题前是 `[科目]`、尖括号、斜杠、换行和控制字符；`validPlazaKey`）。正文里「**课程**」改成「**科目**」。`publishToPlaza(ctx, id, { subject })`：属于某门课的照旧用那门课，不属于任何课的必须给合格的 subject。拉取填了科目名的作业：没有对应的课，作业不属于任何课。
- **界面**：卡片「…」→「发布到作业广场」对不属于任何课的作业弹 `PlazaPublishModal`：「我的课程 | 其他科目」，选课 = 给作业设上课程（不建文件夹），其他科目 = 填科目名（AutoComplete 提示作业广场上已有的、不是自己课的科目，`usePlazaSubjects`，没读过列表时读一次）。「添加作业」：不属于任何课时勾「同时发布到作业广场」，下面展开「科目名」（必填，不合格时「添加」点不了）；选了课就收起。作业广场页的筛选：自己的课在前，然后是作业广场上有作业的所有别的科目（别人的课、自己填的科目名），作业多的在前——以前别的课只在「全部」里。
- **兼容**：0.2.33 读作业广场时科目只认仓库名的格式，填了科目名（如「语文」）的作业在 0.2.33 里不显示，热更新到下一版后就有了。
- **测试**：单元测试加科目名校验、发布要科目名、填科目名发布 / 拉取；`e2e/plaza.spec.ts` 加「其他科目」填「语文」发布（`[语文]` 时「发布」点不了）、「添加作业」里科目名展开 / 收起、「语文 1」「CSF 1」筛选。全量 E2E 463 个通过，单元测试 1656 个。

---

## 2026-11-09 · 热更新 0.2.34：作业广场只留一个刷新、没有课程库的作业也能发布

- **内容**（main 25e6509）：上面两条——作业广场页去掉「刷新广场」、顶栏「刷新」一起重读；不属于任何课的作业发布时选自己的一门课或填科目名（如 语文），作业广场按所有有作业的科目筛选。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2613 KB。
- **扫密钥的坑**：这台电脑的 `grep` 是 ugrep，`(RSA |EC |)` 这种空的分支直接报错（之前 0.2.33 安装包那次报错被 `2>/dev/null` 吞了，只有逐字查 Key / Token 的那几步真的跑了）。改成 `(RSA |EC )?` 后重扫了 0.2.34 更新包、0.2.33 的 app.asar 和安装包资源，都没有私钥、Token、Key；先用样例确认过这个正则能匹配。
- **本地实测**：`npm run release:check -- <dry-run 目录>`，0.2.0 → 0.2.33（线上）→ 0.2.34 全部通过。
- **发布**：`--no-build`；manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.34.ssb` sha256 d51446e5…，服务器上下载回来也一样）。
- **线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.34（线上）全部通过。发版仓库的 CHANGELOG 补上了 0.2.34。

---

## 2026-11-09 · 液态玻璃改成 macOS 26 那种（「常规」）

- **用户**：「液态玻璃的效果感觉不明显」→「能不能做成 macOS 26 的那种玻璃效果？」→ 先做样张 → 选「常规」（另一个是「清透」）。main 4568038，没发热更新。
- **为什么以前看不出来**（网格壁纸实测）：先模糊（默认 6px）再折射，糊了的东西弯了也看不出；磨砂的底色约 75% 不透明（`glassBackground`：浅色 floor .45 + 55%）把后面盖住；折射本身是从模糊的 8 位渐变求梯度得来的，不模糊时线是一抖一抖的，不是透镜。
- **系统自带的玻璃用不了**：macOS 26 的玻璃只能折射窗口后面的桌面，我们的壁纸画在应用里，只能在 Chromium 里自己画（`backdrop-filter` + SVG 滤镜）。
- **做法**：
  - 透镜：每块液态玻璃按自己的大小和圆角一个 SVG 滤镜（`hooks/useLiquidLens.ts` 做，写在元素的 `--liquid-lens` 上；算法在 `components/wallpaper/liquidLens.ts`）。位移图用圆角矩形的距离场：离边 26px 以内按圆弧往里取（最边上 22px），中间不动；方向按圆角至少 26px 算（直角也没有斜的接缝）；红绿蓝三层力度差 ±7%（边上一点色散）。位移图最长边 640px（滤镜里拉伸回去），大小按半像素取整（小数宽度的卡片也对得上）。
  - 先弯再模糊：`backdrop-filter: var(--liquid-lens,) blur(背景模糊 × 35%) saturate(1.6) brightness(1.04 / 深色 .92)`；底色清透得多（`liquidBackground`：浅色 floor .12、深色 .30，加不透明度的 25%；默认时约 24% / 40%）。滑块照样起作用。
  - 高光：上沿内侧高光、下沿一点反光、内侧柔光、投影；导航栏、顶栏用 `::after` 画左上来的渐变亮边（卡片不画）。换材质时底色、高光淡入淡出，亮边淡入（motion tokens）。顶栏的进度条放到亮边上面。
  - 透镜滤镜什么时候重做：玻璃大小停止变化 150ms 后（展开收起、拖窗口的过程中不算中间的大小），圆角变了（滑块、预设，ThemeRoot 重写 data-liquid 时重新挑）；页面变了重新找玻璃（MutationObserver 节流 150ms，编辑器 / 终端 / 滤镜自己的变动不算；没有液态时不看）；没人用的滤镜删掉。
- **效果和性能**：用用户自己的视频壁纸截帧，应用里和样张一致（浅色、深色）；视频壁纸播放时看板和外观页（5 个透镜滤镜）都是 60 帧视频、120 帧刷新，没有掉帧。磨砂和不开壁纸时完全不变。
- **审查**（一个代理只读改动）：圆角变了透镜没跟着重做（中）、尺寸连续变化时每 120ms 全尺寸重算位移图（高，估计）都修了；另外修了小数大小、直角的斜接缝、自己触发 MutationObserver、亮边盖住进度条、换材质没过渡。
- **顺带**：`header-layout.spec.ts` 里「一般内容」那个用例跟跑测试的时刻有关——倒计时的小时是两位数时，1024 宽、有更新提示的工作区顶栏放不下日期（加「?」后只剩约 6px）。顶栏最窄这一档左边的间距收紧到 6px（0980db3），测试把截止时间定成总是两位数的小时。

---

## 2026-11-09 · 热更新 0.2.35：macOS 26 那种液态玻璃

- **内容**（main 0de2744）：上一条的液态玻璃（「常规」）和顶栏最窄时日期被截的修复。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2618 KB；扫过没有私钥、Token、Key。
- **检查脚本**：`release:check` 最后多开一次应用，写一张网格壁纸、玻璃材质选液态，要求导航栏和顶栏都有按自己大小做的透镜滤镜（`ss-lens-…`，三层位移），模糊接在透镜后面。
- **本地实测**：0.2.0 → 0.2.34（线上）→ 0.2.35 全部通过（透镜 `ss-lens-1184x56r14` / `ss-lens-72x772r14`；真的作业广场上已经有 4 条作业了）。
- **发布**：`--no-build`；manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.35.ssb` sha256 b9d85cad…，服务器上下载回来也一样）。
- **线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.35（线上）全部通过（液态玻璃的透镜也在）。发版仓库的 CHANGELOG 补上了 0.2.35。

---

## 2026-11-10 · issue #43：亮色模式导航栏看不见字（液态玻璃自动变色）、自定义 CSS

- **issue #43**（zMr2010，只有标题）：「亮色模式导航栏看不见字，并且可以考虑开放 CSS 让用户自定义主题」。复现：0.2.35 的液态玻璃底色很淡（浅色约 24%），亮色模式 + 深色壁纸时导航栏、顶栏的灰字几乎看不见（磨砂没问题）——是上一版液态玻璃引入的。用户先要样张，比了 A 压亮背景＋光晕 / B 自动变色 / C 底色加深，选 B。自定义 CSS 选「外观里加『自定义 CSS』」。
- **自动变色**（main 1c69e59）：每 2 秒（窗口看得见时；玻璃刚出现、大小刚变也量一次）主进程截一张窗口缩小到 320 宽（`ctx.shell.captureWindow`，`webContents.capturePage`，不存盘），`shared/backdrop.ts` 只量每块液态玻璃边上往里 3–10px 那一圈（留白，没有字和输入框）的亮度中位数，按玻璃自己的底色倒推后面的壁纸多亮；暗于 0.40 变深、亮于 0.52 变浅，中间保持（不闪）。和应用的深浅相反时在这块玻璃上写 `data-glass-tone`：换另一套底色（`--glass-*-liquid-bg-light/-dark`）、高光，以及字、边框、悬停、按钮底色（值同 tokens.css 另一套主题）；强调色、主题色板不换，和应用一样时不写。**坑**：继承来的 `color` 是外面按应用深浅算好的值，翻转的玻璃要自己 `color: var(--ss-text)`。对网页、场景壁纸也有效（量的是画出来的结果）。浅色主题 + 用户的壁纸时导航栏下半段在头发的暗处，整条导航栏会变深色、字变白（比原来清楚）。
- **自定义 CSS**（工作流在 worktree 里做、审查 8 条全修，main 7864ebf）：外观壁纸 →「自定义 CSS」页（字体后面）：CodeMirror 的 CSS 编辑器（`@codemirror/lang-css` 加在 devDependencies，指纹不变），300ms 后实时生效（`<style id="ss-custom-css">` 在所有样式后面），开关、恢复默认（撤销提示）、导入 / 导出 .css、主题变量列表（tokens.css 的 `--ss-*`、各区域玻璃变量，带说明和当前值、可搜索，点一下插入；跟着深浅变的插进 `:root[data-theme=…]`）；200KB 上限；存在 userData 的 `custom-theme.css` + `custom-theme.json`（旧版本不读）。退路：macOS 上完全退出后按住 ⌥ 打开应用，这次不加载（主进程启动时 `osascript` 读 `NSEvent.modifierFlags` 的 0x80000，约 60ms；`SPRINGSENSE_SAFE_CSS`，E2E 默认 0），页里可以「这次也加载」；Windows 的说明是删掉 %APPDATA% 里的文件。**安全**：CSP 允许 `img-src https:`，粘贴的 CSS 可能用属性选择器 + `url(https://…)` 把输入框里打的字（Token、Key）发出去——自定义 CSS 里不许出现外网地址（url()/src()/字符串里的 http(s)/ftp/file/ws(s)/`//`，先解码转义），只认 data:、blob:、hwfile:、sswallpaper: 和相对地址。还没保存的修改在 ⌘Q 时会等它存好。
- **测试**：单元测试 1711 个，E2E 473 个，合并后 main 上连跑两遍都通过。安装包指纹不变。没发热更新、issue 还没回复。
- **待用户看 / 定**：真的按住 ⌥ 打开应用（自动化测不了按住键）；插入变量时带 `!important`、恢复默认用撤销提示而不是确认；外观页底部的「恢复默认外观」「导出 / 导入外观预设」现在不带自定义 CSS。

---

## 2026-11-10 · 热更新 0.2.36：液态玻璃自动变色、自定义 CSS（issue #43）

- **内容**（main 8b9a5fa）：上一条的两件事。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2640 KB；扫过没有私钥、Token、Key。
- **检查脚本**：最后那一次启动（网格壁纸是深色、浅色主题、液态）再要求导航栏自动变成深色的样子、没选中的导航文字够亮（亮度 ≥ 0.6，实测 0.74）；启动前在 userData 写好 custom-theme.css（`--ss-primary` 改成红色），要求启动后用上了。
- **本地实测**：0.2.0 → 0.2.35（线上）→ 0.2.36 全部通过。
- **发布**：`--no-build`；manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.36.ssb` sha256 44b49d75…，服务器上下载回来也一样）。
- **线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.36（线上）全部通过（自动变色、自定义 CSS 都在）。发版仓库的 CHANGELOG 补上了 0.2.36。
- issue #43 回复并关闭（用户同意）。**没注意到**：提 issue 的人在回复前一个半小时补了一条评论「默认液态玻璃，鼠标悬停在导航栏上的时候加深底色」，回复里没回应，已经告诉用户、等用户决定。

---

## 2026-11-10 · 热更新 0.2.37：鼠标停在液态导航栏上底色加深（#43 作者补充）

- **内容**（main 8a335ca）：issue #43 的作者在评论里补充「默认液态玻璃，鼠标悬停在导航栏上的时候加深底色」（第一次回复时漏看了），用户要加上。玻璃选液态时，鼠标停在导航栏上，底色按 `LIQUID_HOVER_DEEPEN = .45` 加深（把剩下透明的部分盖掉 45%：默认浅色约 24% → 58%、深色约 40% → 67%；自动换成浅色 / 深色的样子也各自加深），移开恢复，跟着原有的 background-color 过渡（motion tokens）。ThemeRoot 多设 `--glass-*-liquid-bg-hover` / `-light-hover` / `-dark-hover`（自定义 CSS 的变量列表里也列了导航栏的这三个）。只有导航栏。
- **检查脚本**：最后那次启动里把鼠标移到导航栏上，要求底色不透明度明显变大（实测 0.306 → 0.667）。
- **本地实测**：0.2.0 → 0.2.36（线上）→ 0.2.37 全部通过。**发布**：`--no-build`，更新包逐字节相同（`bundles/0.2.37.ssb` sha256 dae4b282…）。安装包指纹没变。
- **线上复核**：0.2.0 → 0.2.37（线上）全部通过（悬停加深 0.337 → 0.667）。发版仓库的 CHANGELOG 补上了 0.2.37；在 #43 补了一条回复（说明加上了，并为第一次漏看道歉），issue 保持关闭。
- 全量 E2E 时 `editor-groups.spec.ts` 的 ⌘F 用例失败一次，单独跑 10 个全过——满负荷时偶尔失败，和这次无关。


---

## 2026-11-10 · issues #44–#47：作业广场按北京时间、删评论；表格加删行列；内置 Claude 主题和主题工坊

用户的决定：#44 按北京时间；#45 表格上方的小工具条 + 右键菜单 + 修好快捷键；#46 把 zMr2010 的主题做成内置主题 + 做「主题工坊」，**不去掉原来的配色系统**；#47 自己的评论能删 + 管理员能删所有。三个包在各自的 worktree 里做（每包实现 → 对抗审查 → 修），合并到 main 没有冲突。

- **#44 北京时间**（`src/shared/manualAssignments.ts`、`src/shared/plaza.ts`、`core/plaza.ts`）：每周的手动作业可以带 `schedule.tz`（IANA 时区名），按那个时区算每一期（只用 Intl，跨夏令时也对）。作业广场的块里不写 tz，每周的星期和时间一律是北京时间：拉取 / 跟随时本地副本加 `tz: Asia/Shanghai`（`manualSchedule`）；发布时按下一期截止那一刻的时差换算成北京时间（`plazaSchedule`，星期可能变），本地那份也换成北京时间、完成记录跟着换 key。以前拉取 / 发布的副本（本地时间）在下次读广场时，星期和时间还和广场一致的自动换成北京时间（`zoneManualCopies`），本地改过的不动。显示：不在北京时间的电脑上卡片写「每周四 21:00（北京）」、悬停看本地时间；广场写「（北京时间）」，详情的倒计时改用北京时间（以前错用了本地时间），并写「在这台电脑上是每周四 05:00」。**坑**：热更新回滚到旧版本时旧版本会忽略 tz（按本地时间算）——接受；有夏令时的地区发布者的本地墙上时间会随夏令时差一小时（以北京时间为准，按设计）。
- **#47 删评论**：规则在 `canDeleteComment` / `withdrawsObjection` / `deleteCommentDenied`（shared/plaza.ts）：自己的评论能删、自己没处理的异议能撤回；管理员（广场仓库有 push 权限）能删所有；已经处理的异议和处理结果只有管理员能删。`deletePlazaComment` 删前先重读讨论（读不到最新的就不删，免得撤回一条刚被处理的异议），DELETE 404 / 410 当作已删、403 给中文提示；删掉的在 60 秒内即使 GitHub 还返回也藏起来。`githubSend` 支持 DELETE。删掉的那一行折叠淡出（`hooks/useLeavingRows.ts`，motion tokens）。plaza.spec 整个在 `TZ=America/Los_Angeles` 下跑。
- **#45 表格**（`components/workspace/tableActions.ts`、`hooks/useTableTools.ts`、`TableTools.tsx`）：即时渲染模式里光标在表格里时，表格上方浮一条工具条（上方 / 下方插入行、左 / 右插入列、删除行 / 列、三种对齐），格子里右键是同样的菜单，快捷键是 Vditor 自带的（⌘= ⇧⌘F ⇧⌘= ⇧⌘G ⌘- ⇧⌘- ⇧⌘L/C/R）。所有操作都是给编辑器发 Vditor 自己的快捷键，所以撤销、保存、我们的表格补丁照常；之后再修 Vditor 的毛病：表格只有表头时「上方插入行」会抛错并存坏、新格子 `align="null"`、光标在空格子或粗体里时对齐改到第 0 列、删最后一列删掉整张表。表头和最后一列不能删（按钮变灰并说明原因，aria-disabled 不是 disabled，提示还能看到）。**应用菜单换成自己的**（`src/main/appMenu.ts`）：去掉 Zoom In / Zoom Out / Actual Size（以前 ⌘+ / ⌘- 被窗口缩放抢走）和安装版里的 Reload / DevTools，菜单项还是 Electron 的英文。**坑**：Playwright 的按键到不了原生菜单，真实键盘经过菜单的那条路没法自动测——请用户手按一下 ⌘= / ⌘-。
- **#46 内置主题 + 主题工坊**：zMr2010 的 SpringSense-theme.css 原样放进 `theme/builtinThemes/claude.css`（只加了写明作者和 issue 的文件头，没带字体），「自定义 CSS」页最上面「内置主题」卡片「套用」（换掉编辑器里的 CSS、打开启用、8 秒撤销）。主题工坊是「外观壁纸」里单独一个页签：一个主题 = 公开仓库 `Kevinnb66699/SpringSense-Homework-Themes`（测试用 `SPRINGSENSE_THEMES_REPO`）里的一个 issue，正文里是介绍和 CSS 代码块 + 隐藏块 `<!-- springsense-theme v1 {…} -->`（带字节数，网页上改过正文就对不上、不显示）；CSS ≤ 60 KB，发布、套用、保存时都查外网地址。浏览 / 套用不要 Token，发布 / 👍 / 更新 / 删除要；作者和管理员能改删。套用工坊里的主题先试用 15 秒，不点「保留」自动退回（审查发现：一个坏主题能把界面弄得点不了，撤销提示也救不回来）。不开这个页签不发任何 GitHub 请求。仓库还**没建**，没建时显示「主题工坊还没开放」。合并时把主题工坊自己的 `githubDelete` 并进了 `githubSend(…, 'DELETE', …)`。
- **检查脚本**（release:check）：编辑器里多一步——tbl.md 光标放在 y 后面、点工具条「下方插入行」、打 z，要求存下来多一行 `|  | z |`；用真 GitHub 接口的那次启动多读一次主题工坊（读得出来，没开放也算过）；最后那次启动套用「Claude 风格」，要求 `--ss-primary` 变成 #d97757、卡片显示「使用中」。
- **测试**：单元测试 1765 个，两遍都过；E2E 第一遍 494 个全过（20 个跳过），第二遍只有 `editor-groups.spec.ts` 的 ⌘F 用例失败一次（0.2.37 时满负荷下也失败过同一个；整个文件单独连跑 5 遍 50/50 通过）。表格包提醒要在全量里确认的 find-replace、markdown-links 两遍都过。安装包指纹不变（b039f553ede75315）。没发热更新、issue 还没回复。
- **待用户看 / 定**：建主题工坊仓库（公开、开 issues、README 写上别在网页上改主题正文）；真的按 ⌘= / ⌘- 试一下表格快捷键和窗口不再缩放；Claude 主题深色下只改导航栏、顶栏和 Markdown（强调色和应用其余的蓝色并存，是作者的设计，没改）。

---

## 2026-11-10 · 热更新 0.2.38：issues #44–#47

- **内容**（main 2c36396）：上一条的四件事（作业广场按北京时间、删评论、表格工具条 / 右键菜单 / 快捷键和新的应用菜单、内置 Claude 主题和主题工坊）。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2689 KB；扫过没有私钥、Token、Key。
- **坑**：更新说明以「-」开头时 `--notes "$(cat …)"` 会被 parseArgs 当成选项报错，要写成 `--notes="$(cat …)"`。
- **本地实测**：0.2.0 → 0.2.37（线上）→ 0.2.38 全部通过，包括新加的三步（表格工具条「下方插入行」后存下来多一行 `|  | z |`、套用「Claude 风格」后 `--ss-primary` 是 #d97757、用真 GitHub 接口读主题工坊）。
- **发布**：`--no-build`；manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.38.ssb` sha256 8fa3ea1b…，服务器上下载回来也一样）。
- **线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.38（线上）全部通过。发版仓库的 CHANGELOG 补上了 0.2.38。
- **主题工坊的仓库还没建**：用户同意建，但自动模式不让我建公开仓库（被拦下），要用户自己建或放行；建好之前应用里显示「主题工坊还没开放」，检查脚本也按「没开放」算通过。
- **补记（同一天）**：用户自己建好了主题工坊仓库 `Kevinnb66699/SpringSense-Homework-Themes`（公开、开 issues、关 wiki / projects，README 说明在应用里发布、别在网页上改正文、不能引用网上地址、60 KB、要 classic Token）。检查脚本改成「还没开放」算失败；`release:check -- live` 再跑一遍全部通过，主题工坊读到「还没有主题」。#44、#45、#47 先回复关闭（回复前让 4 个 agent 对着代码核对过：#44 选项叫「每周循环」、补上详情倒计时的修复；#45 工具条是图标按钮；#47 补上谁不能删什么），#46 等仓库建好后回复（说明保留了原来的配色、以及配色和自定义 CSS 怎么一起用）并关闭。
- **补记（2026-11-11）**：用户在表格里用真键盘按了 ⌘= / ⌘-（经过 macOS 原生菜单那条路，自动化测不了），效果没问题。

---

## 2026-11-12 · issues #48、#49：课程默认截止时间、Mermaid 实时渲染；分栏时焦点被抢回、双击图片关不掉

用户的决定：#48 规则「发布后 N 天 HH:MM」和「发布后的下一个周X HH:MM」两种都能选；只补 README 里没找到截止时间的（单个作业手动设的永远优先）；「课程管理 → 编辑」和「修改截止时间」里的勾选两处都能设。#49 即时渲染里像公式块：平时只显示图，光标进去显示原文 + 下面实时的图。两个包各在自己的 worktree 里做（实现 → 三个角度看 diff 的审查 → 先核实再修），合并没有冲突。

- **#48 课程默认截止时间**（`src/shared/courseDeadline.ts` 规则计算、`src/main/core/courseDeadlines.ts` 存取、`components/courses/DefaultDeadlineField.tsx`、`DeadlineModal.tsx`）：
  - 截止时间的来源顺序：单个作业手动设的（包括新的「这个作业没有截止时间」，即 override.deadline = null）→ AI / 规则从 README 里找到的 → 课程默认（新的 deadlineSource 'course'，卡片上标「课程默认」，悬停写出规则，如「2026-CSF 的默认：发布后 7 天 08:00」）。
  - 「发布」= 课程库里这个文件夹最早的非合并提交（publishedAt）；北京时间按固定 +8 算，机器在哪个时区结果都一样。正好在规则时间发布的，「下一个周X」算下一周。
  - 存在新的顶层配置 `courseDeadlines`（按 Course.id），**不放进 overrides**（旧版本的 setOverride 会把不认识的字段丢掉）；旧版本不认识它、原样留着（回滚后卡片回到「未注明截止时间」，再更新就回来）；removeCourse、重新添加同一门课时清掉。主进程严格校验（N 为 1–60 的整数、HH:MM、星期 0–6），未来版本写的不认识的规则当没有、也不删。
  - 只用在看得见的作业文件夹上（包括以前的）；隐藏的、自动隐藏的非作业文件夹、手动作业的文件夹不用；**没有课程库的课不能用**（发布时间要从课程库来，编辑课程里这一项变灰并说明）。AI 还在提取、规则又没找到时先显示课程默认（AI 找到了再换掉；提取中的不提醒）。
  - 以前的未提交作业套上已经过了的默认时间：显示「已截止 N 天」，留在「进行中」；**不补发提醒**（单元测试：8 个旧作业同时套上过去的时间，只有一小时内到期的那一个提醒一次）。
  - 「修改截止时间」里勾「以后 <课程> 没写截止时间的作业都按这个规则」：按选的日期和这个作业的发布时间算出「发布后 N 天 HH:MM」（可换成「下一个星期几」，不预选星期），写明「已经发布的、README 里没写的（包括以前的）也马上按它算」；N 超出 1–60 时说明原因、不能保存。不在北京时间的电脑上时间选择器标「北京」、并写出对应的北京时间。
  - 编辑课程、修改截止时间两个弹窗关的时候也有淡出（以前直接消失）。
- **#49 Mermaid**（`components/workspace/mermaidRender.ts`、`markdownMermaid.ts`）：
  - 用 Vditor 自带的 mermaid 11.16.1（`./vditor/dist/js/mermaid/mermaid.min.js`，安装包里本来就有、每个热更新版本目录都会拷过去），有 mermaid 代码块时才加载；**热更新包不变大、安装包指纹不变**。
  - **不用 Vditor 自己的 mermaidRender**：它写死 `securityLevel: 'loose'`（图里 `click A call bridge.invoke(…)` 能调到主进程的任何接口），出错时把 e.message 用 innerHTML 塞进页面。也**不打开全局 codeBlockPreview**（会影响所有语言，echarts 被 CSP 挡、plantuml 会把代码发到外网）。自己的渲染器每次画之前都强制 `securityLevel: 'strict'`（%%{init}%% 改不成 loose），一次画一张（initialize 是全局的），按原文 + 深浅色缓存；在一个只允许同源脚本和 data: 图片的隐藏 about:blank frame 里画（mermaid 量标签时会把 `<img src=https://…>` 放进页面，主页面的 CSP 允许 https 图片），HTML 过滤再去掉 img/style/iframe 等；画好的 SVG 用 XMLSerializer 写出、当 `<img src="blob:…">` 显示——图不能运行任何东西、不能上网。
  - 即时渲染：图放在 contenteditable=false 的 `div.ss-mermaid` 里，里面只有 img、没有文字节点；保存、Vditor 撤销快照（包住私有的 undo.addCaret）、查找替换、阅读位置、字数、各个按键补丁都跳过它；Vditor 每次重画代码块会丢掉它，MutationObserver（输入、单块重画）和改写编辑区的 innerHTML（撤销 / 重做、AI 一键订正、整篇重画）在同一次赋值里放回去，不闪、不跳。光标规则复用 markdownMathCaret.ts（点图进原文、方向键进出、文档开头结尾）。写错了留上一张图（变淡）+ 一行原因（放在 data-error 属性里用 CSS 显示，不是文字节点、不当 HTML 解析，行号按 mermaid 去掉 %% 注释、front matter 的规则换算回原文）；输入法拼字时不画；拖宽图的滚动条不挪光标；双击图不打开 Vditor 的看大图层。深浅色跟应用，切换时重画。
  - 源码 + 预览、作业说明、版本历史、老师的评语、同学的提交都画（后两个不受信任：先过 untrustedNodes，再画成同样的图片；超过 10000 字 / 200 条边的不画、显示原文）；从只读预览复制图得到的是 mermaid 原文。
  - 出现 / 离开 / 第一次有图长高都有过渡（WAAPI + motion tokens，减少动态效果时为 0）。
  - 检查脚本（release:check）在 MathJax 那一步旁边加了 mm.md：打包好的应用里画出 blob: 图片、naturalWidth > 0。
- **顺手修的两个原有的 bug**（审查里发现）：
  - **分两栏时焦点被抢回另一栏**：在一栏的查找栏按 Esc（或者在那一栏里改过东西）之后很快点另一栏，约 0.8 秒后 Vditor 停顿记撤销（addToUndoStack → addCaret(vd, true) → setSelectionFocus）把选区重新设回原来那一栏的编辑区，Chromium 里这会把焦点拉回去（之后 ⌘F、打字都跑到那一栏）。这就是 editor-groups.spec.ts 的 ⌘F 用例在满负荷下反复失败的原因（0.2.37、0.2.38 时都当成偶发）。markdownUndo.ts 包住 addCaret：只有焦点就在这个编辑区里、或者哪儿都不在（body）时才让它重设选区。测试里点完另一栏后等 1.2 秒再检查焦点：没修时每次都失败。
  - **双击即时渲染里的普通图片弹出关不掉的大图层**：Vditor 的看大图层的关闭按钮是行内 onclick，被 CSP 挡住，Esc 也没用。编辑器选项加 `image: { isPreview: false }`；mermaid.spec.ts 加了用例（去掉这个选项时失败）。
- **测试**：单元测试 1817 个；E2E 518 个（20 个跳过）。合并后第一遍 editor-groups ⌘F 失败（上面的焦点 bug），修好后连跑：一遍只有新的 Mermaid 过渡用例失败一次（图来得早、框还在从 0 展开时不另外长高，用例只认长高——改成两种都算，连跑 3 遍、3 个并行 63/63），又连着两遍全过（518 个）。安装包指纹不变（b039f553ede75315）。没发热更新、issue 还没回复。
- **待用户看 / 定**：在真窗口里点图、方向键进出、打中文、切深浅色、壁纸玻璃下看图；CSF 的默认要自己去「课程管理 → 编辑」设（这次没替你设）；点图后光标在代码开头、```mermaid 那一行是方向键的一站（要不要跳过）；不受信任内容的大小上限（10000 字 / 200 条边）。

---

## 2026-11-12 · 热更新 0.2.39：#48 课程默认截止时间、#49 Mermaid

- **内容**（main 97026cf）：上一条的 #48、#49 和两个顺手修的 bug（分栏时焦点被抢回、双击图片关不掉）。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2710 KB（比 0.2.38 只多 21 KB：Mermaid 用的是安装包里 Vditor 自带的那份）；扫过没有私钥、Token、Key。
- **本地实测**：0.2.0 → 0.2.38（线上）→ 0.2.39 全部通过，包括新加的 Mermaid 一步（mm.md 画成 blob: 图片，宽 108）。
- **发布**：`--no-build`；manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.39.ssb` sha256 19010bcf…，服务器上下载回来也一样）。
- **线上复核**：`npm run release:check -- live`，0.2.0 → 0.2.39（线上）全部通过（Mermaid、主题工坊、作业广场都在）。发版仓库的 CHANGELOG 补上了 0.2.39。
- 坑：会话的 scratchpad 子目录会被清掉（这次 replies/、releases-repo 都没了，一份回复草稿因为 cd 失败写进了仓库根目录，已挪走、没提交）——写之前先 `mkdir -p`。

---

## 2026-11-12 · 课程默认截止时间的「周X」改成「下周X」（跨周）

- **用户反馈**（0.2.39 上看到的）：规则「发布后的下一个周三 08:00」时，周二 17:46 发布的作业算成了第二天（周三）08:00 截止——应该是跨周的下一周的周三，不是「下一个」周三。
- **改成**（`src/shared/courseDeadline.ts` 的 ruleDeadline）：发布那一周（北京时间，周一到周日算一周）的**下一周**里的周X。周二发布、下周三 → 下一周的周三（8 天后）；周一发布 → 9 天后；周日发布（那一周的最后一天）→ 3 天后的周三，已经是下一周了。哪一周按北京算（洛杉矶的周日晚上已经是北京的周一、新的一周）。总在发布之后，不用再管「正好在那个钟点发布」。「发布后 N 天」不变。
- **字跟着改**：分段选项「发布后的下一个星期几」→「发布后的下周几」，那一行「发布后的下周 [一 … 日] [08:00]」，规则写法「发布后的下周四 08:20」（卡片悬停、提示、修改截止时间里推出来的规则都用它），主进程的报错、使用指南也改了。已经存了的星期几规则不用迁移（同一个规则，算法变了）。
- **测试**：单元测试改了期望并加了 issue 里的这个例子、周一 / 周日发布、跨年、按北京算周；洛杉矶时区下也跑。course-default-deadline.spec.ts 的标签、提示文字跟着改（期望值本来就用共用的 ruleDeadline 算）。单元 1817、E2E 518 全过。没发热更新。

---

## 2026-11-12 · 热更新 0.2.40：「下周X」

- **内容**（main 2c6d226）：上一条的「下周X」。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2711 KB；扫过没有私钥、Token、Key。
- **本地实测**：0.2.0 → 0.2.39（线上）→ 0.2.40 全部通过。**发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.40.ssb` sha256 36aa2436…，服务器上下载回来也一样）。
- **线上复核**：0.2.0 → 0.2.40（线上）全部通过。发版仓库的 CHANGELOG 补上了 0.2.40；在 #48 下补了一条说明（issue 保持关闭）。

---

## 2026-11-17 · 「同学的提交」两栏可以拖宽度

- **用户要求**：同学的提交弹窗里左边的同学列表、中间的文件列表也要能自由拖动宽度（文件名长时被截断）。
- **做法**：复用工作区的拖动条 `components/workspace/ResizeHandle`（拖、左右方向键一次 16px、悬停 / 拖动时变成蓝色粗线，过渡用 motion tokens），放在同学列表、文件列表的右边；没选同学时只有第一条。宽度在 `hooks/useClassmateViewer.ts`（`CLASSMATE_COLUMNS`：同学列表默认 210、150–340，文件列表默认 250、180–460；`clampColumn` 取整、限范围），记在本机 localStorage `ss.classmates.widths`（和「放大查看」一样，读写失败用默认）。两栏原来的 border-right 去掉，分隔线由拖动条画。使用指南「同学的提交」加了一句。
- **测试**：classmates.spec.ts 加用例：拖两条、最宽最窄、方向键、存进 localStorage、关掉换页面再打开还是这个宽度、拖回默认（截图 test-results/classmates-resized.png）。**坑**：antd 弹窗刚打开时在放大的动画里，量到的宽度按比例偏小（满负荷时量到 182 而不是 340）——量宽度要 expect.poll 等动画放完。单元 1817、E2E 519 全过。没发热更新。

---

## 2026-11-17 · 热更新 0.2.41：同学的提交两栏拖宽度

- **内容**（main 1123c2a）：上一条。安装包兼容指纹没变（b039f553ede75315），更新包 14 个文件、2712 KB；扫过没有私钥、Token、Key。
- **本地实测**：0.2.0 → 0.2.40（线上）→ 0.2.41 全部通过。**发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.41.ssb` sha256 c49536fc…，服务器上下载回来也一样）。
- **线上复核**：0.2.0 → 0.2.41（线上）全部通过。发版仓库的 CHANGELOG 补上了 0.2.41（scratchpad 里旧的克隆只剩一个空的 .git，换了个新目录重新克隆）。

---

## 2026-11-17 · AI 工具接入：MCP 服务器 + `springsense` 命令行

- **用户要求**：「给我们这个项目添加一个 cli 或 mcp 接口，方便别人使用 AI 工具来一键进行调用」。用户的决定：MCP 和命令行**两个都做**（同一套功能）；功能 = 查看（课程、作业、截止时间、作业说明、文件、备忘录）+ 改作业文件 + 刷新和提交 + 备忘录和手动作业；**提交并推送直接执行**（不弹确认）；应用没开时**自动在后台打开**。
- **先验证的关键点**：安装包里的应用可执行文件能用 `ELECTRON_RUN_AS_NODE=1` 当 Node 跑脚本（0.2.0 基准安装包、0.2.33 安装包、/Applications 里的都行，node 24.22；runAsNode fuse 没关）——所以整个功能**能用热更新发**，不用新安装包、学生电脑上不用装 Node。
- **结构**：
  - 正在运行的应用在一个 **Unix socket** 上听（`userData/agent/s.sock`，文件夹 0700、socket 0600；路径超过 macOS 104 字节时退到 `os.tmpdir()` 下按用户隔离的私有目录，检查属主和权限；Windows 是带随机名字的命名管道）。**不开 TCP 端口**，浏览器和别的账号连不上。崩溃留下的旧 socket 会清掉，活着的、不是 socket 的文件不动。
  - 只执行**白名单**里的 19 个操作（`src/shared/agentTools.ts` 一份目录：MCP 工具名 = socket 操作名，JSON Schema 同时用来在主进程里校验参数），调用和界面上同样的 core 函数（撤销历史、事件、保存都一致）。回复只挑字段，最后再过一遍脱敏（GitHub Token、AI Key、免费 AI 的设备号都打码）。
  - 改文件只能在那个作业文件夹里（不许 ..、绝对路径、反斜杠、.git、父目录里的链接、realpath 出界；有大小限制）；新建 / 改写 / 删除都进文件栏的撤销历史（新增撤销类型 `edit`「修改」：原文件放一边、新文件换上，⌘Z 换回来），打开着的编辑器跟着刷新。**编辑器里有没保存的修改时拒绝写这个文件、拒绝提交这个作业**（渲染进程通过新的 `unsaved-files` 消息报告哪些没保存；检查在 worktree 锁里做）。AI 触发的刷新在有没保存的修改时用谨慎合并。
  - 每次 AI 改了什么，窗口里出一条不挡操作的提示（「AI 工具新建了「…」，在文件栏里按 ⌘Z 可以撤销」「AI 工具提交了 assignment-01（2 个文件）」）；窗口关着 / 还藏着时攒着，打开窗口时补上。
  - 辅助脚本 `src/agent`（命令行 + MCP stdio 服务器）由 rolldown 单独打成 `out/main/agent.cjs`（约 50 KB，只用 Node 自带模块），在热更新包里（包里多了 agent.cjs 和 smol-toml 的许可证，16 个文件）。应用每次启动把它复制到 `userData/agent/`，重写 shim `springsense`（`ELECTRON_RUN_AS_NODE=1 exec <应用可执行文件> agent.cjs`）和 `agent.json`（socket 路径、怎么启动应用）——热更新、挪了应用位置后打开一次就对上；开发版不覆盖安装版的 shim。
  - 应用没开：`/usr/bin/open -g -a <应用> --args --ss-background` 在后台打开（窗口先藏着，点 Dock 图标或 ⌘Tab 切过来才显示），最多等 60 秒；每次调用都重新读 agent.json。
- **MCP**：手写（不打包 SDK，热更新包小）；`@modelcontextprotocol/sdk` 1.32.2 只作为 devDependency 用在单元测试里，拿它的 Client 测互通。支持协议版本 2025-11-25 / 2025-06-18 / 2025-03-26（含 JSON-RPC 批量）/ 2024-11-05；工具带 annotations（只读、会发到外网等）；未知工具是 -32602 协议错误，应用拒绝的操作返回 `isError: true` 和中文原因。read_file 默认一次 40 KB（可分页：offset / max_bytes），list_files 一次 300 个——在 Claude Code 的 MCP 输出上限以内。stdout 只有 JSON-RPC；读的一方关了管道（EPIPE）时安静退出。
- **命令行**：`springsense help / courses / assignments / show / files / read / write / delete / refresh / submit / memos … / manual … / mcp`，默认中文可读输出、`--json` 给程序，退出码 0 / 1 / 2，`--help` / `-h` 在任何命令后都给用法。作业名用「课程代号/文件夹」（也认 id、仓库名/文件夹、唯一的文件夹名或标题），对不上时列出可用的名字。
- **一键接入**（设置 →「AI 工具接入」，逻辑在 `useAgentSetup`、样子在 `AgentSection`）：「安装命令行工具」把 `springsense` 链接进登录 shell 的 PATH 里第一个可写的目录（~/.local/bin、~/bin、/opt/homebrew/bin、/usr/local/bin），都不可写时可以用管理员权限装到 /usr/local/bin，不覆盖不是自己装的同名文件，可以卸载；「添加到 Claude Code」用 `claude mcp add --scope user springsense -- <shim> mcp`（找不到 claude 命令时给出命令让你复制），「添加到 Cursor」合并进 ~/.cursor/mcp.json（保留别的、保留缩进、先备份、坏了的 JSON 不碰），「添加到 Codex」在 ~/.codex/config.toml 里加 `[mcp_servers.springsense]`（`tool_timeout_sec = 600`，只动这一块、写之前用 smol-toml 重新解析比对；smol-toml 1.9.1 是 devDependency、打进主进程，third-party 里有许可证）；每个都有状态（已添加 / 需要更新 / 未添加 / 配置读不懂）和移除；另有通用 MCP JSON 可复制。符号链接的配置文件照样写回原文件。
- **审查**：四个角度（安全、正确性和兼容、体验和决定、打包和热更新）第一轮 34 条，29 条是真的、都修了（5 条是重复）；修完安全和正确性再看一遍又 5 条，都修了。值得记的：MCP 进程每次调用都可能重新启动应用（以前只启动一次，之后都等 60 秒失败）；Windows 命名管道名字随机；/tmp 下的备用目录别的账号能抢先建；dev 运行会覆盖安装版的 shim。
- **测试环境变量**（只给测试用）：`SPRINGSENSE_AGENT_SOCKET`、`_NO_LAUNCH`、`_HOME`、`_LOGIN_PATH`、`_CLAUDE`；`e2e/app.ts` 的 launchApp 和检查脚本默认都设好，任何测试都不读你真的 ~/.cursor、~/.codex、~/.claude.json，不跑你的登录 shell。CODEX_HOME、CLAUDE_CONFIG_DIR 故意不认（免得测试环境指到真的配置）。
- **检查脚本**（release:check）新加 agentCheck：用打包好的可执行文件跑复制过去的辅助脚本 `assignments --json`，再走一遍 MCP initialize + tools/list + 一次调用。
- **测试**：单元 1903、E2E 529（合并后连跑两遍全过）；指纹不变（b039f553ede75315），package.json 只多了 devDependencies（@modelcontextprotocol/sdk、smol-toml，rolldown 写明版本）——合并后要在 main 上 `npm install` 一次。
- **没测到的**：真的打包版里自动在后台打开应用（只有单元测试）；Windows；fish shell 下找 PATH；两个命令行同时启动应用时第二个可能把窗口带到前面。

---

## 2026-11-18 · 热更新 0.2.42：AI 工具接入（MCP、命令行）

- **内容**（main a655fe8）：上一条的 MCP 服务器 + `springsense` 命令行 + 设置里的「AI 工具接入」。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件（多了 agent.cjs 和 smol-toml 的许可证）、2769 KB；扫过没有私钥、Token、Key。
- **本地实测**：0.2.0 → 0.2.41（线上）→ 0.2.42 全部通过，包括新的 agentCheck（打包好的可执行文件跑复制过去的辅助脚本：列出 1 门课、1 个作业；MCP 握手协议 2025-06-18、19 个工具、一次工具调用）。
- **发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.42.ssb` sha256 98867c4e…，服务器上下载回来也一样）。
- **线上复核**：第一次在 agentCheck、文件栏都过了之后、编辑器打字那一步测试应用的页面没了（「Target page … has been closed」，锁文件还在、没留下日志；本地同一个包这一步过了，0.2.38–0.2.41 的线上复核也都过了）；查过没有多出来的应用实例（只有用户自己开着的那个）。再跑一次全部通过（包括 agentCheck）。先记着：以后线上复核再在这一步出事要细查。
- 发版仓库的 CHANGELOG 补上了 0.2.42。
- **待用户自己试**：安装命令行工具后在新终端里 `springsense assignments`；添加到 Claude Code 后让它列作业；退出应用再问一次，看应用会不会在后台打开、点 Dock 图标能不能显示（打包版自动启动没测过——用打包版测会用到真的数据）。提交只在 homework-app-test 上试。

---

## 2026-12-06 · 粘贴 AI 回答里的公式：\( \)、\[ \] 换成 $、$$

- **用户要求**：GPT 输出的内容直接复制进应用时 Markdown 乱码，「通过正则，在粘贴这类内容的时候，自动把 \[\] 换成 $$ $$、\(\) 换成 $ $」。
- **先看了真的剪贴板**（用户同意后读了一次：chatgpt.com 上选中回答 ⌘C）：
  - HTML 里每个公式是 `<span data-math-source="公式原文" data-math-display="true|false">\[…\]</span>`，整个回答外面包着一层 `<div>`；
  - 纯文字是 Markdown，**又转义了一遍**：分隔符写成 `\\(` `\\)`、`\\[` `\\]`，行内公式里的 `_` 成了 `\_`、`\,` 成了 `\\,`，公式块里的换行没了（`\\` 换行成了 `\\\`）。光靠正则换纯文字会把公式换坏。
  - 乱码的原因：Lute 把 `\(` 当成转义的括号；HTML 转 Markdown 时公式里的 `_ * \ $` 都被当成普通的字转义。
- **做法**（新文件 `markdownPasteMath.ts`）：
  - 即时渲染（Vditor 粘贴 HTML）：`data-math-source` 换成 Lute 认的 `<span class="language-math">` / `<div class="language-math">`（转出来是 `$…$`、`$$ / 公式 / $$`）；没有标记的、一段字里成对的 `\(…\)`、`\[…\]` 也换。只有纯文字时换纯文字。
  - 纯文字（源码模式、只有纯文字的粘贴、几行字贴进表格格子）：扫描成对的分隔符（代码块、行内代码跳过；`\\[` 这种双数个 `\` 不算，公式里的 `\\[4pt]` 不会被当成开头；不跨空行）。ChatGPT 转义过的纯文字和 HTML 里的原文一个个对得上（个数、是不是公式块都一样）时用原文；对不上就只换原样的 `\( \)`。公式块单独占几行，列表、引用里照这一行的缩进、「>」；源码模式里还看光标前后的字（接在「1. 答：」后面、前面有字时另起几行，后面的字挪到下一行）。
  - 用 `\( \)` 写公式的原样纯文字里，一段里配不上对的 `$`（钱数 `$5`）转义成 `\$`，不然和换进来的 `$` 配成一对；原文里本来就有的 `$x$`、`$$` 公式块不动。
  - 表格里的公式都写成行内的 `$…$`，`|` 写成 `\vert`、公式原文里的 `\|`（‖）写成 `\Vert`（Markdown 表格这一行里写的 `\|` 是转义的 `|`）。
  - 粘贴到公式里（源码模式的 `$$` 公式块、`$…$`；即时渲染里公式的原文）只放公式原文，不带分隔符。即时渲染里往**行内公式**的原文里粘贴，Vditor 自己的处理会出错（找公式后面的预览、没有时报错：预览不更新、不记撤销，原来就有的问题），改成像打字一样插进去。
  - **应用自己的编辑器复制的不换**：老师的题目里有 `x\(0\)` 这种转义的括号，编辑器里复制再粘贴原来是照原样的。复制、剪切时往剪贴板里加一个自定义类型 `application/x-springsense-markdown`（即时渲染：在 Vditor 之前的捕获阶段加，Vditor 不清掉；源码模式：CodeMirror 在 contentDOM 上换好剪贴板之后在外层加），粘贴时看到它就照原样。E2E 用真的系统剪贴板验证过这个类型能带过去。
- **顺手修的**：Vditor 看到「body 下面只有一个元素、里面只有一个 `<pre>`」就当成从 IDE 复制的代码，把纯文字整个放进一个代码块——ChatGPT 的回答外面包着一层 `<div>`，回答里正好有一个代码块时**整个回答成了一个代码块**。代码块外面还有字时在最后加一个空的 `<p>`（Lute 转出来没有它；列表、表格不拆开，有序列表的编号还在；Windows 剪贴板 HTML 里的 StartFragment 注释也不影响）。
- **审查**：两轮。第一轮三个角度（纯文字转换、即时渲染、源码模式和规则）10 条，6 条是真的（源码模式里接在字后面粘贴的公式块 `$$` 不配对，之后整篇的公式和段落颠倒；钱数 `$5` 和换进来的 `$` 配对；格子里 `\|` 写成了 `\vert`；去掉外层的做法拆了有序列表、Windows 上不起作用；往公式里粘贴又套一层；编辑器里复制再粘贴把转义的括号换成公式），都修了。修完再审一遍又 7 条是真的（光标紧跟在 `$$` 后面被当成在公式里；`- $$` 这种列表项里的公式块认不出，`inMath` 一路配反——这个也影响 ⇧↵，一起修了，改成 `mathBlockOf`；列表项公式块里粘贴几行的公式丢了缩进；`$` 转义把原文里的公式也转义了；前面有钱数 `$5` 时被当成在行内公式里；即时渲染行内公式里粘贴出错；格子里的行内公式没按格子处理），都修了。
- **测试**：单元 1929 全过（新增 markdownPasteMath 24 个、mathBlockOf 2 个），E2E 全套 539 过、1 个没过（table-layout 的成绩表宽了 6px：把这次的改动拿开、用 main 原来的代码重新构建也一样没过，是之前就有的，和粘贴无关，另外查）；ChatGPT 剪贴板照真的结构写了一份（`e2e/chatgptClipboard.ts`，内容是编的）。
- **没做的**：ChatGPT 回答里交互组件（滑块、输入框、「Give feedback」）的字照样粘贴进来；ChatGPT「复制」按钮放的格式没实测（按只有纯文字的 Markdown 处理）；Windows 只按代码推过（StartFragment 注释）。

---

## 2026-12-06 · 热更新 0.2.43：粘贴 AI 回答里的公式

- **内容**（main b00dec5）：上一条。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2774 KB；扫过没有私钥、Token、Key（解开的包里找 .env.local 的 Key、gh 的 Token、私钥和各种 Token 的样式都是 0；同样的搜法找得到新代码里的 `data-math-source`、剪贴板标记，正则用假 Key 试过能找到）。
- **本地实测**：0.2.0 → 0.2.42（线上）→ 0.2.43 全部通过。**发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.43.ssb` sha256 cb1ed0df…，服务器上下载回来也一样）。
- **线上复核**：0.2.0 → 0.2.43（线上）全部通过（包括 agentCheck）。
- 发版仓库的 CHANGELOG 补上了 0.2.43（公式的写法放进代码格式里：GitHub 上 `\(` 会显示成 `(`、`$…$` 会被当成公式；应用里的更新说明是纯文字，照原样显示）。

---

## 2026-12-06 · table-layout 成绩表宽了 6px：是电脑连了鼠标，E2E 固定用浮动滚动条

- **现象**：`e2e/table-layout.spec.ts` 的成绩表（Q1…Q10）`scrollWidth - clientWidth` = 6（作业说明预览和编辑器、浅色深色都是）；有一次还报了「表格放不下，但不滚就看不到滚动条」（之后连跑几次都没再出现）。用 0.2.42 之前的代码重新构建也一样，0.2.42 发版时是过的。11 月 18 日之后渲染层只改过粘贴公式，表格的 CSS 没动过。
- **原因（环境，不是代码）**：这台电脑现在连着蓝牙鼠标（Logi M650），macOS「显示滚动条」是默认的「根据鼠标或触控板自动」→ 连着鼠标时滚动条一直显示（量了：100px 的 overflow:scroll 盒子少了 15px）。作业说明的滚动区域 622px 变成 607px，去掉左右 40px 内边距正文只有 527px；成绩表 10 列（每格左右 16px 内边距）最窄要 533px，**真的放不下**，按规则横向滚动、滚动条也看得见——应用的行为是对的，是测试假设了浮动滚动条（只用触控板时不占地方，正文 542px，成绩表 533px 放得下）。偶尔报的「看不到滚动条」也只在这种模式下才可能：页面的纵向滚动条出现那一下正文变窄，表格那一刻刚好在变。
- **改法**：`e2e/app.ts` 的 launchApp 启动应用时加 `-AppleShowScrollBars WhenScrolling`（macOS 的命令行参数，只对这个进程有效，不改系统设置；放在 main/index.js 后面，应用不读多出来的参数；测安装包 E2E_EXECUTABLE 时也加）。所有 E2E 都在写测试时的条件下跑（浮动滚动条），连不连鼠标结果一样。表格自己的滚动条是 `::-webkit-scrollbar` 画的（6px），不受这个影响，「放不下时滚动条看得见」照样测得到。
- **验证**：加了参数后量到滚动条 0px、滚动区域 622px、成绩表 533px 不滚动；table-layout、table-editing、table-rows-columns、preview 41 个全过；E2E 全套 540 过（20 个跳过，和之前一样），连着鼠标跑的。
- **坑**：新的 worktree 里没有 `src/renderer/public/vditor`（postinstall 的 copy-vditor 只在装依赖的那份里跑过，这个目录不进 git）——构建出来编辑器打不开（`vditor/dist/js/i18n/zh_CN.js` 404），E2E 里编辑器一个表格都没有。在 worktree 里先 `node scripts/copy-vditor.mjs && node scripts/lute-cjk.mjs` 再构建。
- **没做的**：用一直显示的滚动条（连鼠标的用户）时的排版没有单独的 E2E；那种模式下成绩表在 1280 宽的窗口里会滚 6px，这是放不下时该有的样子。

---

## 2026-12-06 · 粘贴 AI 回答里的公式前先问

- **用户要求**（在侧边对话里提的，侧边会话转过来）：「最好做一个弹窗，让用户确认后再进行转译」。用户定好的：① 先问再粘贴：检测到要转换的公式时弹窗（「检测到 N 个公式，要转换成 $ 写法吗？」），选「转换」/「保留原样」之后才粘贴，选之前编辑区不变，Esc 等于取消这次粘贴；② 弹窗里有「以后不再询问」，勾上后按这次的选择自动处理，设置里可以改回「每次询问」；③ 光标在已有的公式里粘贴也要问；④ 照 RevertConfirm 的确认弹窗写，逻辑和样子分开，动画照规则 6。
- **结构**：
  - 设置记在本机：`useMarkdownPrefs` 加了 `pasteMath: 'ask' | 'convert' | 'keep'`（默认 ask，和编辑模式一起存在 localStorage `ss.workspace.markdown`）；设置页新加「编辑器」分区（`EditorSection`）可以改。
  - 问的逻辑 `hooks/usePasteMathPrompt.ts`：模块里存着正在问的那次（`askPasteMath` 返回 Promise），`usePasteMathPrompt` 给弹窗用（开没开、问的什么、「以后不再询问」、选 / 取消）；弹窗 `PasteMathConfirm` 只管样子，挂在 WorkspacePage。弹窗卸掉（离开作业）时还在问的那次算取消。
  - 粘贴的地方都走 `decidePasteMath`（markdownPaste.ts）：设置里记着选择时马上照办；每次询问时先拦下这次粘贴、把剪贴板里的东西抄下来（事件过去后 DataTransfer 就读不到了）、记下光标，问完把焦点和光标放回编辑区，再发一个同样的粘贴事件给 Vditor（取消时只放回光标）。即时渲染的 HTML / 纯文字粘贴、拖进来的、公式原文里的（块、行内）、表格格子里粘贴几行字都一样；源码模式在 `pasteMath` 里自己记 CodeMirror 的选区。只有真的有公式要换时才问；编辑器自己复制的、粘贴在代码里的照旧不问、照原样。
  - 「保留原样」：即时渲染里其余的整理（Google 文档的加粗、空行、只有一个代码块的回答）照做，只是公式不换；源码模式交给 CodeMirror 自己粘贴。
- **审查**：两个角度 6 条，4 条是真的（两条是两边都找到的），都修了：表格格子里粘贴几行字时同一次粘贴被表格和普通粘贴各问一遍（普通粘贴的监听现在看到别人已经拦下就不管）；第二次起「转换」没有默认焦点（弹窗关上时卸掉，`destroyOnHidden`，和 RevertConfirm 一样）；在弹窗里点字会把编辑区的选区挪走，编辑器顺手收掉光标所在的空行，粘贴放错地方（弹窗里按下鼠标不走默认）；没回答就离开作业，下一个作业里弹出一个没有粘贴在后面的弹窗（卸掉时取消）。另外 antd 只在用它自己的 title 时给 role="dialog" 加名字：弹窗标题自己指过去（RevertConfirm 也没有名字，没动）。
- **测试**：单元 1930 全过；E2E 全套 542 过（20 个跳过）。原来测粘贴公式的 E2E 开头把设置改成「自动转换」；新测：Esc 不粘贴、光标还在原处；保留原样；转换；第二次问还是「转换」有焦点；点弹窗里的字不影响粘贴的位置；勾「以后不再询问」后不再问、设置里显示「自动转换」、改回每次询问；拖进来的、行内公式里的（问「只放公式本身吗？」）、表格格子里的都问且只问一次；源码模式里 Esc 后原文、光标不变，转换后放在原来的光标处；减少动态效果时弹窗没有动画。

---

## 2026-12-06 · 热更新 0.2.44：粘贴公式前先问

- **内容**（main 80dfe3f，也带上了 6358cfb 只改测试的那一条）：上一条的确认弹窗、设置 → 编辑器。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2778 KB；扫过没有私钥、Token、Key（.env.local 的 Key、gh 的 Token、各种 Token 的样式都是 0；同样的搜法找得到新代码里的「以后不再询问」、`data-math-source`，正则用假 Key 试过能找到）。
- **本地实测**：0.2.0 → 0.2.43（线上）→ 0.2.44 全部通过。**发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.44.ssb` sha256 a283fe5c…，服务器上下载回来也一样）。
- **线上复核**：0.2.0 → 0.2.44（线上）全部通过（包括 agentCheck）。发版仓库的 CHANGELOG 补上了 0.2.44（公式写法放在代码格式里）。

---

## 2026-12-11 · 修：飞书消息里复制的 AI 回答只换了前几个公式、几行连成一行

- **用户报的**：「就转换了一开始的几个公式，后面就都没有转换」（即时渲染）。读了一次用户的剪贴板（用户同意，只存在临时文件夹里）：这次不是 ChatGPT 网页，是**飞书消息**里复制的（`data-lark-html-role="root"`）——每一行是一个 `<span style="white-space: pre">`，行和行之间是只有一个换行的 `<span>`；公式块的 `\[`、公式、`\]` 各占一行，也就是在三个不同的 `<span>` 里。
- **原因**：HTML 里的公式原来只在一个文字节点里找成对的 `\( \)`、`\[ \]`：一行里的行内公式（开头那几个）换了，跨几行的公式块一个都没换。另外这种 HTML 的换行本来就会丢：Vditor 先删掉 style，Lute 再把这些换行当成空格，整段话连成一行（「…总功：\[…\]证明：…」，以前就有）。
- **修**：
  - `mathElements`（markdownPasteMath.ts）：同一块里连着的几段字（中间不隔着别的块、代码、已经渲染好的公式；`<br>` 算换行）接起来找，找到的用 Range 从开头到结尾整个换成公式元素（从后往前换）。
  - `preLines`（markdownPaste.ts）：样式里写着保留换行（white-space: pre / pre-wrap / pre-line / break-spaces）的字里的换行换成 `<br>`，粘贴进来和原文一样：一个换行是同一段里换行，空一行是分段；一段字开头的 Tab 换成空格（Lute 会把挨着前面元素的那段字开头的 Tab 去掉，「`\(x\)`	力」换完成了「`$x$`力」）。代码、公式里的不动。
- **审查**：两个角度（跨节点换公式、换行改成 <br> 对别的来源的影响），1 条是真的：只有 - 或 = 的一行紧接在有字的一行下面（通知里的分隔线、邮件签名「--」）时，Lute 把它当成上面那段的标题下划线，整段成了标题（以前换行都当空格，不会这样）。改成在这样的一行前面多空一行；飞书行和行之间是只有换行的 `<span>`，同一个 `<span>` 里连着两个 `<br>` Lute 只算一个换行，多的那个放到 `<span>` 外面。
- **验证**：用用户剪贴板里的原样内容跑了一次（临时的 E2E，没提交）：12 个行内公式、15 个公式块全换了，剩下的一个是复制时截断、没有结尾的；每一行都在。提交的 E2E 照真的结构写了一份飞书消息（`FEISHU_MESSAGE`，内容是编的）。
- **测试**：单元 1930 全过；E2E 全套 544 过（20 个跳过）。

---

## 2026-12-12 · AI 检查：勾选要发送的文件，根目录的文件先分额度

- **学生反馈**：期中物理作业（report-01）根目录有十几篇 `Topic N ….md` 报告，子文件夹 `polarization_visualizer/` 是一个前端代码项目。AI 检查「只会按照固定的顺序去读我的文件，也不管这些文件是不是真的必要」，Topic 报告没发进去，代码文件倒发了。
- **原因**：`readCheckFiles` 把额度（单个 2 万字、总共 6 万字、最多 40 个文件）先分给**小**文件（数据文件最后）。代码文件都很小，先把额度占了，几千字一篇的报告排在后面，发不进去。列表按路径排，和实际分额度的先后不一样，看不出为什么没发。
- **用户定的方案**（提问定的，都是推荐项）：① 列表里每个文件、每个第一层子文件夹都能勾选，默认全勾；额度按「根目录的文件 → 子文件夹里的（越深越后）→ 隐藏的和数据文件」分，同一类按路径（Topic 0、1、2…）；② 勾选按作业记住；③ 一键订正用同一份勾选。「先把目录发给 AI 让它挑」没做：要多调一次 AI（免费 AI 每台设备每天有次数上限），也更慢。
- **结构**：
  - `shared/aiCheckSelect.ts`：取消勾选记成 `exclude`，一项是文件的完整路径，或以 `/` 结尾的子文件夹（里面以后新建的也不发）。一个一个取消到整个子文件夹都取消了，就记成这个文件夹；整个取消了又勾上其中一个，其余的逐个记上。
  - 主进程 `aiCheck.ts`：`sendOrder` 定分额度的先后，`readCheckFiles(course, dir, paths, exclude)` 按这个顺序返回（列表、提示词也是这个顺序）。取消的不读，看扩展名就知道不是文本的（图片、PDF、Office、压缩包等）也不读。`setAiCheckExclude` 先同步写设置再读文件：连着点几下，最后记下的就是最后一次点的。设置里新加顶层字段 `aiCheckExclude`（key = 作业 key；不放进 overrides，理由同备忘；旧版本原样保留；移除课程时删掉）。提示词里取消的文件写「学生选择不发送」；都取消了时说「勾选的文件里没有可以检查 / 订正的内容」。预览最多列 2000 个文件（原来 50 个）。
  - 渲染层：`hooks/aiCheckFiles.ts` 的 `sendList` 把预览分成根目录的文件和第一层子文件夹（勾了全部 / 一部分 / 没勾、发了几个、超出上限几个）。store 的 `setExclude` 先改勾选框，主进程算好再换上。`AiCheckFiles.tsx` 只管样子：antd Checkbox（子文件夹可以是半选），点文件夹名展开 / 收起；勾上的文件有超出上限没发的，列表最上面说一句「取消勾选用不着的文件（比如代码细节），就能把额度让给它们」。
  - 动画（规则 6）：展开 / 收起、上面那句话出现 / 消失都是高度加透明度的过渡（放完才卸载）；右边的小字淡入淡出；箭头转动、取消勾选后变灰都有过渡，都只用 tokens。列表刚画出来时就在的东西不放出现的动画。
- **坑**：额度用完之后不再读文件，所以扩展名认不出的二进制文件排在后面时显示「超出长度上限」，不是「不是文本」（和以前一样）。取消勾选的文件删掉后，记录还留着（没有害处；以后新建同名文件也会是不勾的）。
- **测试**：单元 1941 全过；E2E 全套 541 过（20 个跳过）。另有 1 个 `editor-groups.spec.ts` 在满负荷下失败（右键菜单项被格式工具栏挡住，和这次改动无关），单独重跑 10/10 过。新的 E2E `ai-check-files.spec.ts`：照 report-01 的结构（4 篇 1.4 万字的报告 + 笔记 + 子文件夹里的代码 + 图片）测：报告都发了，代码超出上限的说清楚；展开有过渡；整组取消 → 勾上其中一个（半选）→ 再取消，设置里记的对；请求里没有取消的文件；一键订正也按它发；重启后勾选还在；减少动态效果时过渡是 0。

---

## 2026-12-12 · 热更新 0.2.45：飞书消息里复制的公式、换行

- **内容**（main 899fd7d）：前面「修：飞书消息里复制的 AI 回答只换了前几个公式、几行连成一行」那一条（不含之后提交的「AI 检查：勾选要发送的文件」，那个还没发布）。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2779 KB；扫过没有私钥、Token、Key（.env.local 的 Key、gh 的 Token、各种 Token 的样式都是 0，正则用假 Key 试过能找到）。
- **从干净的目录构建**：主目录里 AI 检查那个会话正在改（二十几个文件没提交），在那里构建会把没做完的改动发出去。所以在 scratchpad 里用 `git worktree add --detach … 899fd7d` 建了一个干净的目录（node_modules 用 `cp -cR` 克隆过去），在那里构建、发布；检查脚本要用主目录 release/ 里的安装包，在主目录跑、指向这个更新包。核对过更新包里没有 AI 检查改动里的字。
- **本地实测**：0.2.0 → 0.2.44（线上）→ 0.2.45 全部通过。**发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.45.ssb` sha256 078247df…，服务器上下载回来也一样）。
- **线上复核**：0.2.0 → 0.2.45（线上）全部通过。发版仓库的 CHANGELOG 补上了 0.2.45。

---

## 2026-12-12 · 热更新 0.2.46：AI 检查勾选要发送的文件

- **内容**（main 46686f5）：前面「AI 检查：勾选要发送的文件，根目录的文件先分额度」那一条（fcc37d2）。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2786 KB；扫过没有私钥、Token、Key（.env.local 的 Key、gh 的 Token、各种 Token 的样式都是 0，正则用假 Key 试过能找到；同样的搜法找得到新代码里的字）。这次主目录是干净的，直接在主目录构建。
- **本地实测**：0.2.0 → 0.2.45（线上）→ 0.2.46 全部通过。**发布**：`--no-build`，manifest 只有 publishedAt 不同，更新包逐字节相同（`bundles/0.2.46.ssb` sha256 efc3b251…，服务器上下载回来也一样）。
- **线上复核**：0.2.0 → 0.2.46（线上）全部通过。发版仓库的 CHANGELOG 补上了 0.2.46。

---

## 2026-12-14 · 热更新迁到新的下载站（Cloudflare R2）：代码部分

- **用户要求**：热更新迁到 `https://dl.s2i2.si/`（背后是 R2 存储桶 `s2i2-hotupdate`）。先调查不改代码；确认后：下载地址统一成 `https://dl.s2i2.si/<项目名>/`、放一个配置项；热更包文件名带版本号、版本清单单独一个文件；用 wrangler 或 S3 兼容 API 写上传脚本，凭证从环境变量读；给出测试方法（旧版本客户端能不能检测并下载新热更）。旧地址先保留，新地址验证通过后再停用。用户照推荐的方案定了（下面）。中途说过安装包也放下载站、官网指过去，后来说「记错了」「没事了」：安装包照旧放 GitHub 的发版仓库。
- **调查的结论**：客户端唯一的地址是 `updater.ts` 的 `DEFAULT_UPDATE_BASE`（应用代码，可热更新）；启动器（`src/boot`，随安装包）只校验、选本地的版本，不上网——所以一个热更新就能把大家换到新地址。但旧版本只认原来的地址：各个安装包自带的代码（0.2.0、0.2.10、0.2.12、0.2.33）、回退、`SPRINGSENSE_NO_HOT` 都会去原来的服务器，**过渡期每次都要两边发**，停用时 `/updates/` 改成跳转（不删：同一个站点上有免费 AI 的转发）。更新包本来就带版本号（`bundles/<版本>.ssb`），清单本来就是单独的 `latest.json`（签过名；名字所有客户端都写死了，不能改）；包的路径相对 latest.json 所在的地址，所以同一份签好的 latest.json 两边都能用。原来服务器上 `downloads/` 是空的（安装包在 GitHub）。新地址已经通（Cloudflare），存储桶在 ENAM。
- **做了什么**：
  - 一个配置项 `src/shared/updateServer.json`：`bases`（新的下载站 `https://dl.s2i2.si/springsense-homework/` 在前，原来的服务器在后）、`r2`（存储桶、前缀 `springsense-homework/`）、`legacy`（ssh 主机、目录、网址）。应用（JSON 打进主进程代码，不改安装包兼容指纹）、发布脚本、检查脚本都读它。
  - 客户端：`fetchLatest` 按先后试，连不上、超时、服务返回错误、内容不是 JSON（被网页拦截）时换下一个；签名不对直接报错、不换。更新包先从答应的地址下，不行（连不上、大小或哈希不对）再试别的地址。已经下载好、等重启的版本比后来拿到的 latest.json 还新时（两个地址一时不同步），照旧「重启以更新」，不被顶掉、删掉。
  - 更新包的文件名带内容哈希：`bundles/<版本>-<哈希前 8 位>.ssb`（gzip 里没有时间，同样的内容同样的名字）。重新发同一个版本是另一个文件，缓存里的旧包不会顶替。
  - 上传脚本 `scripts/r2.mjs`：S3 兼容 API，用系统自带的 curl 签名（`--aws-sigv4 "aws:amz:auto:s3"`），不装 SDK、wrangler（wrangler 要 npx 下载，还会读没被忽略的 `.env`）。凭证 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` 从环境变量或 `.env.local` 读，经 stdin 交给 curl（不在命令行里），从不打印；只许读写 `springsense-homework/` 下面（存储桶是几个项目共用的）。
  - `release-hot.mjs`：`--target both|r2|legacy`（默认两边）；版本号要比两边都大；先传新的下载站：更新包只新建（`If-None-Match: *`，已有就比内容）、长期缓存，从公开地址下回来核对（不带 content-encoding、内容一样）后，再写 latest.json（`no-cache`，`If-Match` 上一份的 ETag，防两次发布同时进行），再核对；然后照原来的方式传原来的服务器。只传原来的服务器要 `--force`（0.2.47 起的应用先问新的下载站，看不到）。`--installer` 还是传原来的服务器。
  - `check-hot-update.cjs`：地址读配置；`live <地址>` 让安装包自带的 0.2.0（旧代码）从给的地址更新；输出 `updateHosts`：每一步应用请求了哪些地址。
- **审查**：调查时两个角度（漏了哪些地方、迁到 R2 的风险）。改完再审：两个角度 6 条，真的 3 条（一条是两边都找到的）：两个地址一时不同步时，后面的地址上的旧版本会把已经下载好的新版本顶掉、删掉，或者把「重启以更新」换成「已是最新」（修了，见上）；只传原来的服务器的版本新版本的应用看不到（改成要 `--force`）；安装包没放新的下载站（用户说了「没事了」，照旧，README 里写明）。另外 latest.json 已经换了之后核对失败时的提示改成说清楚到了哪一步、怎么补传。
- **测试**：单元 1951 全过（新加：两个地址的先后和退回 7 个、R2 脚本不连网的部分 5 个）；E2E 全套 545 过（20 个跳过）。打包版本地实测：0.2.0 → 0.2.46（线上，R2 上还没有时自动用原来的服务器取）→ 0.2.47（新代码）全部通过，更新包是 `0.2.47-<哈希>.ssb`。
- **还没做的**（要 R2 的令牌）：① 把现在的 0.2.46 传到 R2（`--target r2`），`curl -I` 看两个文件；② `npm run release:check -- live https://dl.s2i2.si/springsense-homework/`：没改过的 0.2.0 从 R2 更新；③ 发桥接版本 0.2.47（两边都发，先 R2），`npm run release:check -- live`：0.2.0 从原来的服务器拿到 0.2.47，重启后问 R2（看 updateHosts）；④ 在国内的学生网络（不开代理）测新地址能不能连、多快——这台电脑走代理，测不出来；⑤ 都稳了、新安装包换掉旧的以后，把原来的 `/updates/` 改成 302 跳到新地址。Cloudflare 那边：`dl.s2i2.si` 不要开 Bot Fight Mode / 挑战，latest.json 不要有「全部缓存」的规则。

---

## 2026-12-14 · R2：令牌、放上 0.2.46、旧客户端从 R2 更新

- **令牌**：用户在应用自带的浏览器里登录 Cloudflare，表单由我填（Account API token、`Object Read & Write`、只限存储桶 `s2i2-hotupdate`、永久），「创建」由用户点，两个密钥由用户自己复制进 `.env.local`（我没看那一页）；`R2_ACCOUNT_ID` 是网址里的账户 ID，不是密钥，我写进去的。
- **令牌能用**（`scripts/r2.mjs` 实测，测试文件用完删了）：PUT 200；同名再传带 `If-None-Match: *` 返回 412（只新建不覆盖生效）；S3 读回一样；公开地址 `dl.s2i2.si` 读回一样，`cache-control: no-cache`，`cf-cache-status: DYNAMIC`，没有 content-encoding；DELETE 204。
- **Cloudflare 设置**（用 Cloudflare 的 MCP 只读查的）：`s2i2.si` 是免费版；Bot Fight Mode、JS 检测、AI 爬虫拦截都关着；没有自定义缓存规则；`dl.s2i2.si` 绑在 `s2i2-hotupdate` 上，SSL 正常。MCP 适合查看、核对；上传更新包还是用脚本（MCP 的代码在 Cloudflare 那边跑，读不到本机的文件，脚本用户自己也能跑）。
- **放上 0.2.46**：从原来的服务器下载签好的 `latest.json` 和 `bundles/0.2.46.ssb`（哈希和清单、本地发布时的一样，efc3b251…），照 release-hot 的规则原样传到 R2（先包后清单、从公开地址核对）。R2 和原来的服务器现在是同一份。
- **旧客户端从 R2 更新**：`npm run release:check -- live https://dl.s2i2.si/springsense-homework/`——没改过的 0.2.0 从 R2 检测到 0.2.46、下载、重启后运行 0.2.46，之后整套检查全部通过；`updateHosts` 里每一步都只请求了 dl.s2i2.si。第一次跑没等到「已下载好」（那次没留下原因；单独启动看：从 R2 取 latest.json 2.7–3.4 秒、更新包 0.7 秒，直连，下载、安装都成功），检查脚本改成没等到时把设置页上更新那一块的字和请求过的地址写进错误里；再跑一次全部通过。
- **还没做的**：发桥接版本 0.2.47（两边都发，先 R2）；在国内的学生网络（不开代理）上测新地址；以后把原来的 `/updates/` 改成跳转。

---

## 2026-12-14 · 热更新 0.2.47：桥接版本（换到新的下载站）

- **内容**（main c1c4ba0）：前面两条——更新地址换成 `src/shared/updateServer.json` 里的列表（新的下载站 `https://dl.s2i2.si/springsense-homework/` 在前，连不上时用原来的服务器），更新包名带内容哈希。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2787 KB，`bundles/0.2.47-1fd5ef0d.ssb`；扫过没有私钥、Token、Key（.env.local 里的 DeepSeek Key、两个 R2 密钥、gh 的 Token、各种 Token 的样式都是 0，正则用假 Key 试过能找到）。
- **本地实测**：0.2.0 → 0.2.46（线上）→ 0.2.47 全部通过。
- **发布**：第一次用新的发布脚本两边发：先 R2（更新包只新建、公开地址核对，再换 latest.json、再核对），再原来的服务器（scp + mv）。四份更新包逐字节相同（本地两份、R2 公开地址、原来的服务器，sha256 1fd5ef0d…），两边的 latest.json 一样，和 `--dry-run` 那份只有 publishedAt 不同；R2 上的 latest.json `no-cache`、`cf-cache-status: DYNAMIC`。
- **线上复核**（`npm run release:check -- live`，默认地址）：0.2.0 → 0.2.47 全部通过（包括 agentCheck）。`updateHosts`：0.2.0 检查、下载都是 `homework.jiling.chat`（旧代码只认原来的地址，从那里拿到桥接版本）；0.2.47 之后检查更新是 `dl.s2i2.si`（新代码先问新的下载站）——迁移路径就是这样走的。
- 发版仓库的 CHANGELOG 补上了 0.2.47（第一次克隆时 GitHub 接口断了一下，重试好了）。
- **之后**：过渡期每次发布都两边发（发布脚本默认就是）；在国内的学生网络（不开代理）上看新地址能不能连、多快；新的安装包换掉 0.2.0 / 0.2.10 / 0.2.12 / 0.2.33、原来的服务器上 `/updates/` 的请求少了以后，把它改成 302 跳到新地址（不要删站点：免费 AI 的转发也在上面）。

---

## 2026-12-21 · 新功能：「笔记」页（自由编辑）

- **同学反馈**：「能不能加一个自由编辑功能，就是新建笔记，可以用内置编辑器」。先问了四点，用户都选了推荐的：左侧导航加「笔记」页（备忘录下面，和课程、作业无关）；只存本机文件夹（默认 `~/SpringSense 笔记`，可以换成已有的），不上传；文件栏 + 编辑器（和作业工作区一样）；停笔约 1 秒自动保存。
- **怎么做的**（细节见 SPEC 2.5b）：不另写一套，文件操作、编辑器都用作业的。主进程里用一个假的课程编号 `~notes-<文件夹路径的哈希>` 代替课程（`core/notes.ts`、`requireFolder`），换了文件夹编号就变，晚到的保存、撤销写不进新的文件夹。渲染层把作业工作区的「文件栏 + 编辑区」抽成 `hooks/useFolderFiles.ts`，两个页面共用；笔记没有提交、版本历史、AI 检查。新建、改名没写扩展名的加 `.md`；README 直接能编辑。新手引导多一步（13 步），使用指南加了「笔记」一章。
- **自己测出来的**：打完字马上改名，最后几个字不会自动保存（编辑器晚约 800ms 才报告内容，这时标签已经换了路径）。改名之前先 `settle`（和移动文件时一样），作业的改名也跟着好了。
- **审查**（四个角度 + 逐条核实）：13 条都是真的，全部修了，各有测试。要紧的：
  - 笔记文件夹里正好放着课程仓库时，装着仓库的文件夹在文件栏里看上去是空的，删掉它会把仓库连同没提交的作业一起拿走 → `courseGuard`：不删、不改名、不移动，仓库里面的不读不写。反过来，添加课程时不收里面有笔记文件夹的仓库。
  - 自动保存会悄悄盖掉在别处（iCloud、别的编辑器）改过的内容 → 保存时带上编辑器上次读到的内容，磁盘上不是它就先另存成「…（别处改的）」。
  - GBK 的旧文件打开是乱码，打一个字原文就没了 → 笔记里不是 UTF-8 的不让编辑。（作业里也会显示成乱码，但要按 ⌘S 才写，也有 git，这次没动。）
  - 点了关闭、还在存的时候又打的字会丢；离开页面时排着队的旧保存会盖掉最后一次 → 存到没有剩下的才关；离开时先把最新内容记到标签上，再接在排队的后面存。
  - 用着的时候文件夹不见了（移动硬盘拔了）标签会悄悄全关 → 盖一层说明，标签和没存的字留着，放回来接着存。
- **修完又复查了一遍**（只看这些修复），8 条少见的，也都修了、有测试：
  - 自动保存正在写的时候 ⌘Z 改回原样：看上去没有修改，写完磁盘上却是改回之前的 → 正在写也算没存完，写完再存一次。
  - 文件夹不见了时离开页面，没存上的字就没了 → 留在内存里，回来放回编辑器接着存，退出时照样问。
  - 磁盘写满剩下的半截被当成「别处改的」另存；离开时的保存还没写完就回来点开，读到旧的；换文件夹选了「不保存」还报没存上；没存上的不会再试；默认文件夹在 Finder 里改了名，会悄悄另建一个空的；重新添加默认位置已有的仓库时漏查笔记文件夹。
- **已经有的问题，没动**：编辑器还没准备好就被销毁时控制台报 `Cannot read properties of undefined (reading 'ir')`，没改过的 HEAD 上也有（file-tree 的 E2E 就能看到），看不出影响。
- **测试**：单元 1995 个通过；全套 E2E 548 个通过、1 个失败（mermaid「出现 / 离开有过渡」，它后面 4 个没跑，单独跑过）。失败和这次改动无关：重负荷下反复跑，没改过的 HEAD 200 次失败 7 次，现在的 240 次失败 9 次；动画是对的，是测试只认从 0px 或 1px 以上开始长高，漏了 0.6px 这样的，改了那一行判断。
- **坑**：拿 `git archive` 的副本（node_modules 是符号链接）构建出来的 `out/renderer` 里没有 `vditor/`，编辑器不会加载，拿它当对照会得出错的结论；要把 `out/renderer/vditor` 拷过去。

---

## 2026-12-21 · 热更新 0.2.48：「笔记」页

- **内容**（main 94dbe1b）：前面「笔记」页那一条，包括「刚打完字就改名会丢最后几个字」的修复（作业里也有）。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2799 KB；扫过没有私钥、Token、Key（.env.local 的 DeepSeek 和 R2 几个值、gh 的 Token、各种 Token 的样式都是 0，正则用假 Key 试过能找到；同样的搜法找得到新代码里的字）。
- **本地实测**：0.2.0 → 0.2.47（线上）→ 0.2.48 全部通过。**发布**：`--no-build`，两边都发（先 R2），manifest 和实测的那份只有 publishedAt 不同；本地两份、两边下载回来的更新包逐字节相同（`bundles/0.2.48-32ffc8cb.ssb` sha256 32ffc8cb…），两边的 `latest.json` 也一样。
- **线上复核**：0.2.0 → 0.2.48 用默认地址、用新的下载站各跑一遍，全部通过；更新后检查更新问的是 `dl.s2i2.si`。发版仓库的 CHANGELOG 补上了 0.2.48。

---

## 2026-12-24 · #50：从别的栏目点「作业看板」，回到打开着的作业

- **问题**（同学 HXR-I 提的）：开着作业去「设置」「备忘录」看一眼，再点「作业看板」回到的是看板主页，要重新找卡片点进去。
- **现在**：「作业看板」这一栏记着停在哪（`components/AppLayout.tsx` 的 `board`，只记这次运行期间）。从别的栏目点回来，回到打开着的作业（标签、当前标签、读到哪本来就记着）；已经在作业里再点一次、点「‹ 看板」，回看板主页，之后从别的栏目回来也是看板主页。点提醒、「去看板」这些明确要去某一页的不受影响。
- **作业已经没了**就到看板主页，不停在「找不到这个作业」。两个坑：刚移除课程时作业列表 300ms 后才重新读，要先看课程在不在；路由里的文件夹名是编码过的（`matchPath` 不解码），中文、带空格的要自己 `decodeURIComponent`。
- **测试**：先写测试确认原来不行，再改。新加的在 `e2e/editor-tabs.spec.ts`（来回切、再点一次、「‹ 看板」、中文文件夹名）和 `e2e/local-folder.spec.ts`（移除课程）；`feedback-merge`、`local-changes` 两个旧测试原来靠「点作业看板就到主页」，跟着改了。全套：单元 1995 个、E2E 554 个通过。

---

## 2026-12-24 · 热更新 0.2.49：点「作业看板」回到打开着的作业

- **内容**（main 9f6e38d）：前面 #50 那一条。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2799 KB；扫过没有私钥、Token、Key（和 0.2.48 同样的搜法）。
- **本地实测**：0.2.0 → 0.2.48（线上）→ 0.2.49 全部通过。**发布**：`--no-build`，两边都发（先 R2），manifest 和实测的那份只有 publishedAt 不同；本地两份、两边下载回来的更新包逐字节相同（`bundles/0.2.49-9bcf3b13.ssb` sha256 9bcf3b13…），两边的 `latest.json` 也一样。
- **线上复核**：0.2.0 → 0.2.49 用默认地址、用新的下载站各跑一遍，全部通过。发版仓库的 CHANGELOG 补上了 0.2.49。

---

## 2026-12-25 · 预计用时看文件内容；实际用时只看窗口在不在前台

- **预计用时**：用户觉得估得很不准——原来只发 README 和文件名，题目写在附件里的只能按「每个附件 60 分钟」猜（PHY1 有七份作业全是 105 分钟，CSF 有时还估不出来）。现在把老师放在作业文件夹里的文本文件（代码、Markdown、笔记本等）连内容一起发（`estimate.ts` 的 `attachedFiles`，上限和白名单见 SPEC 2.6）。
  - 用户选的：先不读 PDF（5 门课约 50 份作业里只有 2 个；图片现在的模型看不了）；带文件的进行中作业更新后重新估一次，只有 README 的不变（缓存的键没变），你自己填的不变。
  - 只发课程库里老师的版本，你改过的、你自己的文件都不发；没有课程库的课不附。扫描时只记 git 对象的哈希，要发请求才读内容。
  - 提示词：看得到代码时按难度分三档（几行就写完 8、一般 20、要自己设计算法 40）；老师已经写好的代码、示例、数据不算。`ESTIMATE_PROMPT_VERSION` 没升。
  - **实测**（真实的 5 门课，只读副本，官方 API）：PHY1 作业 4 从 105 变成约 250 分钟（里面有五部分推导和两次模拟）、作业 8 从 105 到约 320、CSF 期中从 240 到 100（4 道函数题）；只有 README 的作业基本没变。一次约 3 千到 1.4 万 token、几秒到 37 秒。同一份作业几次之间还是有波动（CSF 作业 1：210–392 分钟，16 个小方法算「几行」还是「一般」它拿不准）。参考用时表还没对照过同学实际花的时间。
  - 免费 AI 的额度够：这三周每天最多 7 万多 token，上限 500 万。
- **实际用时**：用户说在纸上推导时不会碰电脑，不该要求一直有操作。改成打开着作业、窗口在前台就算；熄屏、锁屏、睡眠时停（用户选的）。代价：人走开了、屏幕还亮着的时间也会算进去。去掉了只给它用的 `app.idleMs`。
- **坑**：`notebookText` 搬到 `core/notebook.ts`（estimate → aiCheck → assignments → estimate 会绕成一圈）；每分钟上报要先看一次再报，不然那一分钟最后 10 秒会留到下一次。
- **审查**（一个只读的）找到两个真的，都修了：老师改了附上的文件后，历史作业的预计会丢或退回很早的数字 → 每次估好也按「没有附上文件」的键存一份；指南里「你写的答案不发」对没有课程库的课不成立（那里的「作业说明」读的是你自己的仓库，以前就这样）→ 去掉这句。
- **测试**：单元 2001 个、E2E 554 个通过。

---

## 2026-12-25 · 热更新 0.2.50：预计用时看文件内容、实际用时只看窗口在不在前台

- **内容**（main 978955f）：前面同一天的那一条。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2800 KB；扫过没有私钥、Token、Key（和前两版同样的搜法）。
- **本地实测**：0.2.0 → 0.2.49（线上）→ 0.2.50 全部通过。**发布**：`--no-build`，两边都发（先 R2），manifest 和实测的那份只有 publishedAt 不同；本地两份、两边下载回来的更新包逐字节相同（`bundles/0.2.50-cfeaa9b3.ssb` sha256 cfeaa9b3…），两边的 `latest.json` 也一样。
- **线上复核**：0.2.0 → 0.2.50 用默认地址、用新的下载站各跑一遍，全部通过。发版仓库的 CHANGELOG 补上了 0.2.50。
- **之后留意**：更新后同学们的应用会把带文件的进行中作业重新估一次，免费 AI 这几天的用量会高一些（上限每天 500 万 token）。

---

## 2026-12-29 · 1.0.0：第一个正式版（热更新 + 安装包）

- **用户定的**：版本已经稳定，发 1.0.0；热更新和新安装包一起发；应用图标还是保持 Electron 默认的（11 月画的三个方向看过对比图，没换）。没有功能改动：更新包和 0.2.50 逐字节相同（`bundles/1.0.0-cfeaa9b3.ssb` sha256 cfeaa9b3…），只有清单里的版本号、说明不同。
- **版本号**：`package.json` / `package-lock.json` 从 0.2.33 改成 1.0.0，以后的热更新要比 1.0.0 大。安装包兼容指纹没变（b039f553ede75315）。启动器这次也没改（同时启动多次偶尔弹错的问题还留着）。
- **安装包**：`electron-builder --mac dmg --arm64 -c.directories.output=release/1.0.0`（`release/mac-arm64/` 还是 0.2.0，release:check 要用）。171,086,086 字节，sha256 d1cca17a…。`codesign --verify --deep --strict`、`hdiutil verify` 通过；app.asar 和资源共 817 个文件里没有密钥（DeepSeek、R2、gh Token、签名私钥都逐字查过）。
- **测试**：单元 2001 个通过；**第一次用打包版跑全套 E2E**：541 个通过、1 个失败、13 个没跑——失败的是测试的前提不对（打包版本来就没有「重新载入」「开发者工具」菜单），改成两种情况都查，那个文件 14 个在打包版、开发版都重跑通过。1.0.0 安装包 → 本机的 1.0.1 测试包（没上传）也能更新。
- **热更新发布**：两边都发（先 R2），四份更新包、三份 latest.json 各自一致。本地 0.2.0 → 0.2.50 → 1.0.0、线上 0.2.0 → 1.0.0（默认地址、新的下载站各一遍）全部通过。挂载 DMG 直接运行：「1.0.0（安装包自带）」「已是最新版本」，没有下载热更新。
- **高速下载**（用户要的）：安装包也放到下载站 `https://dl.s2i2.si/springsense-homework/downloads/SpringSense-Homework-1.0.0-arm64.dmg`，新脚本 `npm run release:installer -- <dmg>`（只新建、不覆盖，传完下回来核对）。发版仓库的 README「下载」、[v1.0.0](https://github.com/Kevinnb66699/SpringSense-Homework-Releases/releases/tag/v1.0.0) 的说明、CHANGELOG 都放了链接；README 里的链接带版本号，每次发新安装包要改。这台 Mac（开着代理）量到下载站约 0.3 MB/s、GitHub 约 0.016 MB/s；国内不开代理的网络还没测。

---

## 2026-12-30 · 修：分栏时换一边的编辑模式，两边都变

- **问题**（用户报的）：左右分栏时，把一边换成「源码 + 预览」，另一边也跟着换。原因：编辑模式、「预览」开关、原文和预览的比例只存了一份（localStorage `ss.workspace.markdown`），所有 Markdown 标签共用。
- **现在**：两栏各用各的（三样都是，`useMarkdownPrefs.ts` 的 `usePaneMarkdown(group)`，右边的存在 `right` 里；以前存的没有 `right`，两边都用那一份），同一栏里的标签还是一起换。
  - 刚分栏时右边跟左边一样；左边关空了、右边的挪到左边时左边跟右边一样（`useEditorTabs.ts` 的 `keepPaneLook`），所以看着的编辑器都不重建，撤销记录还在。
  - 把标签挪到模式不同的那一栏：用那一栏的模式，编辑器换一种（撤销记录不带过去，和换模式时一样），挪之前先把还没报告的字记到标签上，刚打的字不丢。
- **坑**：开关选中的底色从哪一格滑过来，原来是看「上一次挂上的是哪一格」猜的，两栏不一样时会猜错；改成点的时候记下来（`useSegmentThumb.ts` 的 `segmentChanged`），两栏分开记。
- **测试**：先写 E2E 确认会失败再改（`e2e/editor-groups.spec.ts`），另加 1 个单元测试。单元 2002 个通过；全套 E2E 554 个通过、1 个失败：笔记页的测试没用精确匹配，碰上了前一个测试留下的提示，改好后重跑通过。

---

## 2026-12-30 · 热更新 1.0.1：分屏时两栏的编辑模式各用各的

- **内容**（main 6d42577）：上一条。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2800 KB；扫过没有私钥、Token、Key。安装包还是 1.0.0，新装的同学会自动更新上来。
- **本地实测**：0.2.0 → 1.0.0（线上）→ 1.0.1、1.0.0 安装包 → 1.0.1（`e2e/hot-update.spec.ts`）都通过。**发布**：`--no-build`，两边都发（先 R2），manifest 和实测的那份只有 publishedAt 不同；四份更新包逐字节相同（`bundles/1.0.1-66b146f8.ssb` sha256 66b146f8…），两边的 `latest.json` 也一样。
- **线上复核**：0.2.0 → 1.0.1 用默认地址、用新的下载站各跑一遍，全部通过。发版仓库的 CHANGELOG 补上了 1.0.1。

---

## 2027-01-02 · 作业看板的课程筛选加「我的」

- **用户要的**：看板顶部的筛选有「全部」和每门课，没有「我的」。「我的」= 卡片左上角标着「我的」的作业，也就是自己添加、不属于任何课的（属于某门课的自己添加的作业还是算那门课）。以前这些作业只在「全部」里看得到。
- **做法**：`store/assignments.ts` 的 `MINE`（`'@mine'`）和课程 id 一起放在 `filter.courseIds` 里，所以能多选、全选了等于「全部」；手动作业按 `courseId ?? MINE` 比对。标签排在课程后面，颜色和卡片上的「我的」一样（中性灰）；筛选标签换颜色时加了过渡（作业广场的科目标签共用这个样式，也有了）。只选「我的」又没有作业时，说明单独写（「点『添加作业』，不选课程…」）。一门课都没有时照旧不显示筛选。
- **顺带的变化**：只有一门课时，以前点那门课等于「全部」，现在会只看那门课（因为还有「我的」可选）。
- **测试**：`e2e/manual-assignments.spec.ts` 先改、确认会失败再做。单元 2002 个、全套 E2E 549 个通过；有 3 个旧测试在机器很忙时失败，逐个查过，都不是应用的问题，改好后在同时跑全部单元测试的情况下重跑通过：
  - 终端「结束时整组进程都结束」：zsh 刚打出后台任务的 PID、还没回到提示符的几毫秒里终端就没了，zsh 来不及结束它（用同一条命令单独试：0 ms 必现，5 ms 以后都没事）。测试先等 `busy()` 里有它再结束。
  - 分栏「刚打的字不丢」：字都在（重复 58 次，每次都存到了磁盘），是源码编辑器只画看得见的几段、机器忙时停在了别的段落。改成只看存到磁盘的。
  - 动态壁纸抢焦点：壁纸重新载入时那个 frame 没了，`evaluate` 抛错，`expect.poll` 不会重试；接住错误。

---

## 2027-01-02 · 热更新 1.0.2：看板筛选加「我的」

- **内容**（main 15e0cac）：上一条。安装包兼容指纹没变（b039f553ede75315），更新包 16 个文件、2800 KB；扫过没有私钥、Token、Key。安装包还是 1.0.0，新装的同学会自动更新上来。
- **本地实测**：0.2.0 → 1.0.1（线上）→ 1.0.2、1.0.0 安装包 → 1.0.2（`e2e/hot-update.spec.ts`）都通过。**发布**：`--no-build`，两边都发（先 R2），manifest 和实测的那份只有 publishedAt 不同；四份更新包逐字节相同（`bundles/1.0.2-ccddb834.ssb` sha256 ccddb834…），两边的 `latest.json` 也一样。
- **线上复核**：0.2.0 → 1.0.2 用默认地址、用新的下载站各跑一遍，全部通过。发版仓库的 CHANGELOG 补上了 1.0.2。
