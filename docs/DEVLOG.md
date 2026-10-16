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
