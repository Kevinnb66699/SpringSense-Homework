# SpringSense Homework · UI 交付物

高保真设计在画布上（A–G 各页面、各种状态、深色版）：https://claude.ai/artifact/175vpkJFEZMki5LcCS2wTq（私有），源文件在 `design/project/`。
这个文件夹是给程序接入用的：主题配置 + 展示组件。

```
handoff/
  theme/
    theme.light.json    antd 6 ThemeConfig（浅色）
    theme.dark.json     antd 6 ThemeConfig（深色，配合 theme.darkAlgorithm）
    index.ts            导出 lightTheme / darkTheme / courseColors
    courseColors.json   5 门课 + 6 个备用色（浅色 / 深色）
    tokens.css          自定义组件用的 CSS 变量（浅色在 :root，深色在 [data-theme='dark']）
  components/           展示组件（TSX + CSS Modules），index.ts 统一导出
    types.ts            交付要求里的数据结构
    format.ts           时间格式（与程序 lib/time.ts 同一套规则）
    icons.tsx           线性图标（Lucide 风格）
    __tests__/          试渲染（示例数据只在这里）
```

## 用法

```tsx
import { App as AntApp, ConfigProvider, message } from 'antd'
import { darkTheme, lightTheme } from './theme'
import './theme/tokens.css'

document.documentElement.dataset.theme = dark ? 'dark' : 'light' // 自定义组件的颜色跟着变
message.config({ top: 68, maxCount: 3 }) // 轻提示在顶栏下方 12px，最多 3 条

<ConfigProvider theme={dark ? darkTheme : lightTheme} locale={zhCN} button={{ autoInsertSpace: false }}>
  <AntApp>…</AntApp>
</ConfigProvider>
```

轻提示时长：成功 3 秒、警告 5 秒、错误 8 秒（警告和错误带关闭按钮）。

## 主题要点

| | 浅色 | 深色 |
| --- | --- | --- |
| 主色 colorPrimary | `#3355C8` 墨蓝 | `#4A6AD8`（文字/链接用 `#93A9F5`） |
| 成功 / 警告 / 错误 | `#2F8A55` / `#D9690F` / `#C0322B` | `#52B07A` / `#E68A3E` / `#C2443B` |
| 页面底色 / 卡片 | `#F7F5F0` / `#FFFFFF` | `#1B1A17` / `#24231F` |
| 文字 三级 | `#1D2129` / `#4B515B` / `#6B7079` | `#ECE8E1` / `#C2BDB3` / `#9A958B` |
| 圆角 | 按钮/输入框 8，卡片 12，弹窗 14，标签 6 | 同左 |
| 字体 | 苹方 + SF（Windows 微软雅黑），14px；等宽 SF Mono / JetBrains Mono | 同左 |
| 控件高度 | 34（小 28，大 40） | 同左 |

每个 token 名都对照 antd 6.6 的类型检查过（写成 `satisfies ThemeConfig` 编译）。

## 课程标签配色

实心标签白字；浅底配深一点的同色文字。课程代号从课程 id（`owner__2026-PHY1`）里取。

| 课程 | 实心 | 浅底 / 文字（浅色） | 浅底 / 文字（深色） |
| --- | --- | --- | --- |
| Math1 数学 I | `#6C4AB6` | `#EEE9F8` / `#6C4AB6` | `#2D2640` / `#B7A3F2` |
| PHY1 物理 I | `#137C8B` | `#E3F1F3` / `#0F6874` | `#19333A` / `#6FC8D4` |
| CSF | `#6B7A1E` | `#EFF2DF` / `#56631A` | `#2A2F1B` / `#BCC968` |
| AIL | `#B23A6B` | `#F8E8EE` / `#B23A6B` | `#3A2330` / `#EF93BA` |
| AIM | `#80583A` | `#F3ECE4` / `#80583A` | `#33281F` / `#D6AC88` |

其它课程按代号哈希到 6 个备用色（见 `courseColors.json`）。实心色上的白字、浅底上的文字，对比度都 ≥ 4.5（浅色和深色都算过）。

## 组件

| 组件 | 画布上对应 | 数据 | 回调 |
| --- | --- | --- | --- |
| `AppLayout` | 外壳 | `navKey` `title` `github` `headerExtra` `progress` `fullBleed` | `onNavigate` |
| `RefreshButton` | G · 全局刷新 | `running` `progress` `lastAt` `problems` `okCount` `okSummary` | `onRefresh` `onRetry` `onShowDetail` `onResolve` `onManageCourses` |
| `AssignmentCard` | A · 作业卡片 | `item: AssignmentInfo` `canReextract` `extracting` `now` | `onOpen(item)` `onAction(action, item)` |
| `DeadlineCountdown` | A 卡片色块 / B 顶栏胶囊 | `deadline` `deadlineText` `deadlineSource` `variant` `now` | `onSetDeadline` |
| `SubmissionStatusTag` | A / B | `status` `changedFiles` `lastSubmittedAt` | — |
| `CourseTag` | 各页 | `courseId` `courseName` `size` | — |
| `FileTreeRow` | B · 文件树 | `node: FileNode` `depth` `expanded` `selected` `active` `hasChangesInside` | `onClick` `onContextMenu` |
| `SubmitPanel` | B · 提交面板 | `files: ChangedFile[]` `selected` `message` `phase` `step` `inConflict` `unpushedCount` … | `onToggle` `onToggleAll` `onSubmit` `onPush` `onDiscard` `onDismissResult` `onShowDetail` `onGoConflict` |
| `HistoryTimeline` | B · 历史 | `commits: CommitInfo[]` `courseId` `uncommittedCount` `revertedShas` `reverting` | `onRevert(commit)` `onGoSubmit` |
| `ConflictFileList` | D · 冲突文件列表 | `files: ConflictFile[]` `selected` `incomingLabel` `hunkCounts` `resolutions` | `onSelect(path)` |
| `ErrorDetailDialog` | G · 错误详情 | `title` `message` `tip` `context` `command` `output` `meta` `kind` | `onClose` `primary.onClick` |

约定：

- 组件只负责展示：数据从 props 进，事件从回调出，没有网络请求和假数据。组件里只有纯界面状态（菜单开合、提交要求展开、丢弃前的行内确认、「已复制」提示）。
- 时间：同一页面传同一个 `now`；不传时 `DeadlineCountdown` 每分钟自己刷新一次。
- 类型：`components/types.ts` 照抄交付要求；程序的 `@shared/types` 是超集，接入时直接换 import。
- 颜色只用 `tokens.css` 里的变量，改色时 `theme.*.json` 和 `tokens.css` 一起改。

## 检查

```bash
cd design/handoff && ../../node_modules/.bin/tsc -p tsconfig.json
```

```bash
TZ=Asia/Shanghai npx vitest run --config design/handoff/vitest.config.mts
```

（需要 Node 20。）

画布上的深色画板（`design/project/*Dark.dc.html`）是用 `design/tools/to_dark.py` 从浅色画板转出来的，改了浅色画板后重新跑一遍就行（用法写在脚本开头）。

## 接入时程序要跟着改的地方

- `useFeedback.error`：带 git 原始输出的错误不再直接弹窗，改成在出错位置显示，并给「查看详情」打开 `ErrorDetailDialog`。
- 刷新结果弹层要把有冲突的课也列出来（`SyncResult.conflict`），不只列失败的；`SyncResult.notice` 用警告提示显示。
- 看板顶部的「进行中 / 历史作业」用 antd `Segmented`（主题里已配好样式），不用下划线 Tabs。
