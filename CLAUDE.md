# SpringSense Homework — 项目规则

一个 Electron 桌面应用：用图形界面完成"fork 课程库 → 拉取作业 → 编辑 → 提交到自己作业库"的全流程。
需求来源：飞书文档 https://ucndr9srcy1r.feishu.cn/wiki/XiI6wQ0PHihW7fkJAwwcOVTRn8d

## 项目规则（用户设定，必须遵守）

1. **记忆日志**：每完成一个里程碑，或做出重大决策/变更、确定程序关键点时，在 `docs/DEVLOG.md` 末尾追加一条记录（日期、做了什么、为什么、关键程序点/坑）。
2. **GitHub 备份**：每个里程碑完成后 commit 并 push 到 `https://github.com/Kevinnb66699/SpringSense-Homework.git`（`main` 分支）。
3. **绝不提交密钥**：`.env.local`（如 `DEEPSEEK_API_KEY`）已在 `.gitignore` 中；GitHub Token / DeepSeek Key 在应用里只存加密形式。
4. **UI 分工**：视觉设计由用户在 Claude Design 中完成（提示词见 `docs/UI设计提示词.md`）。Claude 负责程序逻辑；渲染层保持"数据/逻辑 hooks"与"展示组件"分离，方便替换为用户的设计。
5. **测试边界**：真实 GitHub 写操作只允许在私有测试仓库 `Kevinnb66699/homework-app-test` 上进行；用户的 5 个真实作业库（2026-Math1/CSF/AIL/AIM/PHY1）只读，绝不 push。
6. **动画**：新加或改动界面时一起把动画做好——出现 / 消失、展开 / 收起、切换、移动都要有过渡，不要突然出现或消失。时长和缓动只用 `src/renderer/src/theme/tokens.css` 里的 `--ss-motion-fast` / `--ss-motion` / `--ss-ease`（不写死毫秒数）；系统开了「减少动态效果」时这些变成 0、什么都不动；关闭时等动画放完再卸载（可参考 `hooks/useOpenMotion.ts`）。E2E 只检查最终状态，并测一下减少动态效果时过渡是 0。
