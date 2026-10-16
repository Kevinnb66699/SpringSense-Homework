# SpringSense Homework

用图形界面完成课程作业的全流程，不需要命令行：

配置自己 fork 的作业库链接（https / ssh 自动识别）→ 自动下载到应用内 → 作业看板（进行中 / 历史，DeepSeek 提取截止时间，打开即刷新）→ 在应用里打开作业文件夹、新建 / 编辑文件（Typora 式 Markdown 编辑器，支持公式和粘贴图片）→ 勾选文件一键提交并推送，可撤回、可恢复历史版本，拉取课程更新时的冲突可视化解决。

技术栈：Electron + React + TypeScript（electron-vite、antd、zustand、Vditor），内置 git（dugite），也可切换为系统 git。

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

## 打包

```bash
npm run dist:mac     # 产出 release/SpringSense Homework-<版本>-arm64.dmg（Apple Silicon）
```

Windows 安装包的配置已写好（`electron-builder.yml`），但**必须在 Windows 上** `npm install` 后再运行 `npx electron-vite build && npx electron-builder --win`：内置 git 只会下载当前系统的版本，在 Mac 上打的 Windows 包里是 macOS 的 git，无法使用。

## 第一次打开安装包

应用没有 Apple 开发者证书签名（只做了 ad-hoc 签名），macOS 第一次打开时会提示"无法验证开发者"：

- macOS 14 及更早：在「应用程序」里**右键（或按住 Control 点按）应用 → 打开**，在弹窗里再点「打开」。
- macOS 15 及以后：先双击一次（会被拦下），然后到「系统设置 → 隐私与安全性」，在页面下方找到这个应用，点「仍要打开」。

之后就可以正常双击打开了。

## 项目结构

- `src/main/`：主进程（`core/` 是不依赖 Electron 的业务逻辑，可直接在 vitest 中测试）
- `src/preload/`：暴露给页面的 `window.bridge`
- `src/renderer/`：界面（React）
- `src/shared/`：主进程与界面共用的类型和接口契约
- `tests/`：单元测试；`e2e/`：端到端测试

详细的模块划分与接口约定见 [`docs/SPEC.md`](docs/SPEC.md)，开发过程中的决策与踩过的坑见 [`docs/DEVLOG.md`](docs/DEVLOG.md)。
