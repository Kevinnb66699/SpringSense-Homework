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
