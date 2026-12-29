# SpringSense Homework

用图形界面完成课程作业的全流程，不需要命令行：

配置自己 fork 的作业库链接（https / ssh 自动识别）→ 自动下载到应用内 → 作业看板（进行中 / 历史，DeepSeek 提取截止时间，打开即刷新、开着时定时自动刷新）→ 在应用里打开作业文件夹、新建 / 编辑文件（Typora 式 Markdown 编辑器，支持公式和粘贴图片）→ 勾选文件一键提交并推送，可撤回、可恢复历史版本，拉取课程更新时的冲突可视化解决。

另外有一个和课程无关的「笔记」页：用同一个编辑器写自己的 Markdown 笔记，停笔后自动保存，只存在这台电脑的一个文件夹里（默认 `~/SpringSense 笔记`，可以换），不上传。

技术栈：Electron + React + TypeScript（electron-vite、antd、zustand、Vditor），内置 git（dugite），也可切换为系统 git。

## AI 工具接入（MCP / 命令行） · Using it from AI tools

应用自带一个 MCP 服务和命令行工具 `springsense`，Claude Code、Cursor、Codex 等 AI 工具可以用它查看课程、作业和截止时间，读作业说明和文件，改作业文件夹里的文件（在应用的文件栏里按 ⌘Z 能撤销），刷新、提交（马上推送到自己的作业库），管理备忘录和手动添加的作业。在应用的「设置 → AI 工具接入」里一键添加到 Claude Code / Cursor / Codex，或者把 `springsense` 放进 PATH；别的 MCP 客户端用那里的通用 JSON 配置。应用没打开时会在后台打开它。

The app ships an MCP server (stdio) and a CLI, `springsense`, that let AI tools such as Claude Code, Cursor and Codex list courses and assignments with deadlines, read assignment descriptions and files, edit files inside an assignment folder (undoable with ⌘Z in the app's file panel), refresh, submit (commit and push to the student's own repository right away), and manage memos and hand-added assignments. Set it up in the app under 设置 → AI 工具接入 (one click for Claude Code / Cursor / Codex, or put `springsense` on your PATH); other MCP clients can use the generic JSON shown there. If the app isn't running it is started in the background.

```bash
springsense help                               # 所有命令 / all commands
springsense assignments                        # 进行中的作业 / ongoing assignments
springsense show CSF/assignment-6              # 作业说明 / assignment description
cat answer.md | springsense write CSF/assignment-6 answer.md
springsense submit CSF/assignment-6 -m "完成第一题"
springsense mcp                                # MCP 服务（stdio）/ the MCP server
claude mcp add --scope user springsense -- "$HOME/Library/Application Support/SpringSense Homework/agent/springsense" mcp
```

它只通过本机的 Unix socket（只有自己的账号能连）和正在运行的应用说话，只能做上面这些事，拿不到 GitHub Token 和 AI Key。`--json` 输出给程序读；退出码 0 = 成功、1 = 出错、2 = 用法不对。It only talks to the running app over a local Unix socket that only your user account can open, can do only the operations above, and never sees your GitHub token or AI keys. Use `--json` for machine-readable output; exit codes are 0 ok, 1 error, 2 bad usage.

## 开发

需要 Node.js 20。

```bash
npm install          # 会下载 Electron、内置 git，并把 Vditor 资源复制到 src/renderer/public/vditor
npm run dev          # 开发模式（热更新）
npm run typecheck    # 类型检查
npm test             # 单元测试（vitest，只用本地夹具仓库，不访问网络）
```

DeepSeek API Key 和 GitHub Token 在应用的「设置」页里填写，只以加密形式保存在本机。开发时如需 Key，放在 `.env.local`（已被 git 忽略）。

## 端到端测试（Playwright 驱动 Electron）

```bash
npm run test:e2e                     # 先构建，再跑离线用例（冲突流程、文件预览等）
E2E_GITHUB=1 npm run test:e2e        # 额外跑真实 GitHub 流程（需要 gh CLI 已登录，只写测试仓库）
E2E_EXECUTABLE="release/mac-arm64/SpringSense Homework.app/Contents/MacOS/SpringSense Homework" npx playwright test
                                     # 用打包后的应用跑
```

测试时应用窗口不显示、不占 Dock（`SPRINGSENSE_HIDE_WINDOW=1`），截图照常；想看着它跑就加 `E2E_SHOW=1`。

热更新的端到端测试（本地更新服务器，不访问线上）：

```bash
npm run dist:mac
node scripts/release-hot.mjs --version 0.2.1 --dry-run --no-build --out .tmp/hot
E2E_EXECUTABLE="release/mac-arm64/SpringSense Homework.app/Contents/MacOS/SpringSense Homework" E2E_HOT_DIR=.tmp/hot npx playwright test e2e/hot-update.spec.ts
```

## 打包

```bash
npm run dist:mac     # 产出 release/SpringSense Homework-<版本>-arm64.dmg（Apple Silicon）
```

给同学下载的安装包放在公开仓库 [SpringSense-Homework-Releases](https://github.com/Kevinnb66699/SpringSense-Homework-Releases)（只有 README、CHANGELOG 和 Releases 里的安装包，没有源代码）。发新安装包时：把 dmg 复制成不带空格的文件名 `SpringSense-Homework-<版本>-arm64.dmg`，`gh release create v<版本> <dmg> -R Kevinnb66699/SpringSense-Homework-Releases --title "SpringSense Homework <版本>" --notes-file <说明>`（说明里附 SHA-256 和高速下载链接），再在那个仓库的 CHANGELOG.md 里补上这一版。

高速下载：`npm run release:installer -- "release/<版本>/SpringSense Homework-<版本>-arm64.dmg"` 把同一个 dmg 传到下载站，地址是 `https://dl.s2i2.si/springsense-homework/downloads/SpringSense-Homework-<版本>-arm64.dmg`（只新建、不覆盖）。那个仓库的 README「下载」里的链接带着版本号，每次发新安装包都要改。

Windows 安装包的配置已写好（`electron-builder.yml`），但**必须在 Windows 上** `npm install` 后再运行 `npx electron-vite build && npx electron-builder --win`：内置 git 只会下载当前系统的版本，在 Mac 上打的 Windows 包里是 macOS 的 git，无法使用。

## 发布更新（热更新）

应用启动 15 秒后、之后每 6 小时检查更新：先问新的下载站 `https://dl.s2i2.si/springsense-homework/latest.json`，连不上时再问原来的服务器 `https://homework.jiling.chat/updates/latest.json`（地址只写在 `src/shared/updateServer.json`，应用和发布脚本都读它）。有新版本就在后台下载、校验签名和哈希，顶栏出现「新版本 x · 重启以更新」，重启后生效。新版本启动失败（加载时报错，或 90 秒内界面没显示出来）会自动退回上一个能用的版本，这个版本以后也不再安装。设置页的「关于与更新」可以看当前版本、手动检查更新。

```bash
npm run release:keygen                                        # 只做一次：生成签名密钥
npm run release:hot -- --version 0.2.1 --notes "修复了……"    # 构建 → 签名 → 先传新的下载站、再传原来的服务器
npm run release:hot -- --version 0.2.1 --dry-run              # 只生成到 release/hot/，不上传
npm run release:hot -- --version 0.2.1 --target r2            # 只传一边（r2 / legacy，默认两边都传）
npm run release:check -- live https://dl.s2i2.si/springsense-homework/   # 安装包自带的 0.2.0（旧代码）从新的下载站更新
```

- 签名私钥在 `~/.springsense-homework/update-signing.pem`，**只在这台电脑上，务必备份**（丢了就只能发新安装包换公钥）；公钥在 `src/boot/updateKey.ts`，随安装包发布。
- 只有应用代码（主进程、界面）能热更新。Electron、内置 git、编辑器资源、运行时依赖或启动器（`src/boot/`）变了，安装包兼容指纹（`scripts/shell-fingerprint.mjs`）就会变：先把 `package.json` 的 version 改成新版本、`npm run dist:mac` 打新安装包，再 `npm run release:hot -- --version <新版本> --installer "release/SpringSense Homework-<新版本>-arm64.dmg"`，旧版本的应用会提示下载新安装包。
- 热更新的版本号要比安装包版本大，每次发布都要比服务器上的大（两边都看，`--force` 可以覆盖）。更新包的文件名带版本号和内容哈希（`bundles/<版本>-<哈希>.ssb`），版本清单是单独的 `latest.json`（签过名）。
- 新的下载站：Cloudflare R2 存储桶 `s2i2-hotupdate` 的 `springsense-homework/` 下面（`scripts/r2.mjs`，S3 兼容 API，用系统自带的 curl 签名，不用装别的）。凭证放环境变量或 `.env.local`：`R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`（在 Cloudflare 建只对这个存储桶有「对象读和写」权限的令牌）。存储桶是几个项目共用的，脚本只读写 `springsense-homework/` 下面。更新包只新建、不覆盖，`latest.json` 不缓存、最后才换，换之前先从公开地址下回来核对。
- 原来的服务器：`ubuntu@124.221.78.13` 上的 nginx 站点 `springsense-homework`，文件在 `/var/www/springsense-homework/{updates,downloads}`。旧版本的应用（还有各个安装包自带的代码）只认这个地址，靠它发的热更新换到新地址：**过渡期每次都两边发**，等新的安装包换掉旧的、这里的请求少了，再把 `/updates/` 改成跳转到新地址（不要删：同一个站点上还有免费 AI 的转发 `/ai/v1/`）。
- 只传一边：`--target r2` 随时可以；`--target legacy` 要加 `--force`（0.2.47 起的应用先问新的下载站，那里答应了就不再问原来的服务器，只传原来的服务器它们看不到）。`--installer`（旧版本的应用提示下载新安装包时用的）还是放在原来的服务器上，学生平时从 GitHub 的发版仓库或那里的高速下载链接下载安装包。
- 两个地址一时不同步（发布时先传新的下载站；后面的地址落后）：应用里已经下载好、等重启的新版本不会被落后的地址上的旧版本顶掉。
- 环境变量 `SPRINGSENSE_UPDATE_URL` 可以换成一个更新地址（`off` = 不检查，E2E 默认关闭）。

## 第一次打开安装包

应用没有 Apple 开发者证书签名（只做了 ad-hoc 签名），macOS 第一次打开时会提示"无法验证开发者"：

- macOS 14 及更早：在「应用程序」里**右键（或按住 Control 点按）应用 → 打开**，在弹窗里再点「打开」。
- macOS 15 及以后：先双击一次（会被拦下），然后到「系统设置 → 隐私与安全性」，在页面下方找到这个应用，点「仍要打开」。

之后就可以正常双击打开了。

## 项目结构

- `src/main/`：主进程（`core/` 是不依赖 Electron 的业务逻辑，可直接在 vitest 中测试）
- `src/agent/`：命令行工具 `springsense` 和 MCP 服务（单独打包成 `out/main/agent.cjs`，应用启动时复制到 `userData/agent/`，用应用自己的可执行文件以 `ELECTRON_RUN_AS_NODE=1` 运行）
- `src/preload/`：暴露给页面的 `window.bridge`
- `src/renderer/`：界面（React）
- `src/shared/`：主进程与界面共用的类型和接口契约
- `tests/`：单元测试；`e2e/`：端到端测试

详细的模块划分与接口约定见 [`docs/SPEC.md`](docs/SPEC.md)，开发过程中的决策与踩过的坑见 [`docs/DEVLOG.md`](docs/DEVLOG.md)。
