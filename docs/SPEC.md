# SpringSense Homework · 实现规格（SPEC）

> 本文件是并行开发的唯一依据。需求背景与用户决策见 `docs/DEVLOG.md`，项目规则见 `CLAUDE.md`。
> 契约文件（**不得修改签名**，确需修改请在汇报里提出）：`src/shared/types.ts`、`src/shared/api.ts`、`src/main/core/{context,config,gitRunner,repo,errors}.ts`、各 stub 文件中的导出签名。

> **2026-10-16 更新**：代码评审后的修复改变了若干行为（自动暂存只含已跟踪文件、同名未跟踪文件改名、锁的拆分、"已提交"的定义、后台提取、未保存修改保护、CSP 等）。以下各节中与之冲突的描述以 `docs/DEVLOG.md` 的"多视角代码评审 + 修复"条目和代码为准。

## 0. 架构

```
src/
  shared/            类型、IPC 契约、纯函数（githubUrl / fileUrl），主进程与渲染进程共用
  main/
    index.ts         Electron 入口：窗口、hwfile:// 协议、注册 IPC、启动时自动刷新、定时自动刷新（接上睡眠 / 联网）
    ipc.ts           单通道 IPC 分发：invoke('api', 'ns.method', ...args)
    api/<ns>.ts      每个 Api namespace 的实现：createXxxApi(ctx): Api['xxx']，薄封装，调用 core/
    core/            业务逻辑，**禁止 import 'electron'**（可在 vitest 中直接测试）
  preload/index.ts   window.bridge
  renderer/src/      React 19 + antd 6 + zustand + react-router(HashRouter)
tests/               vitest（node 环境），tests/helpers/fixtures.ts 提供本地裸仓库夹具
```

### 0.1 通用规则（所有主进程模块）

- 所有 git 调用走 `ctx.git`（`run` / `runOk` / `runBuffer`）。访问远端（clone/fetch/push/ls-remote）必须传 `network: true`，认证由 runner 注入，**不要自己拼 Token 或 ssh 参数**。runner 已全局加 `--literal-pathspecs`、`core.quotepath=false`。
- 需要解析多个文件名的输出一律用 `-z`。
- 仓库内路径一律是 posix 相对路径；来自渲染进程的路径必须经过 `files.ts` 的 `resolveInRepo()` 校验（禁止绝对路径、`..` 越界、访问 `.git`）。
- 对同一课程仓库的**写操作**必须在 `ctx.withCourseLock(course.id, fn)` 内执行。锁**不可重入**：被锁内调用的辅助函数（如 `mergeIncoming`、`pushWithRetry`、`restoreAutostash`）自身不加锁，文档里写明"调用方须持有锁"。
- 会产生提交的 git 命令（commit / merge / revert）在子命令前加 `...identityArgs(ctx)`（`repo.ts`）。若 git 报 "Please tell me who you are" → `UserError('请先在设置里填写提交身份（姓名和邮箱）')`。
- 仓库状态变化后：调用 `emitCourseStatus(ctx, courseId)`（courses.ts）；作业状态可能变化时 `ctx.emit({ type: 'assignments-changed' })`。
- 预期内的失败抛 `UserError(中文说明, detail?)`；`runOk` 失败自动抛 `GitError`（message 已翻译，detail 为原始输出）。IPC 层会把 `message` + `detail` 传给渲染进程。
- 文本/二进制判定：前 8000 字节含 `\0` 或大于 5MB 视为二进制。
- 代码风格：TypeScript strict、2 空格、单引号、无分号、注释用中文且克制。不新增依赖（需要的话在汇报里提出）。
- 测试：`tests/<模块>.test.ts`，只用本地夹具（`createCourseFixture` / `cloneFixtureCourse` / `testContext`），不访问网络；GitHub/DeepSeek 请求通过 `testContext(root, { fetch })` 注入假 fetch。

### 0.2 课程（Course）数据流

- 作业库 = 学生 fork（远端名 `origin`，分支 `course.branch`）；课程库 = 老师的仓库（远端名 `upstream`，分支 `course.upstreamBranch`）。
- 本地 clone 在 `ctx.paths.repos/<course.id>`。
- 作业 = 课程库（`upstream/<upstreamBranch>` 树）里的顶层文件夹。

---

## 1. courses-sync 模块（owner: courses-sync agent）

文件：`src/main/core/courses.ts`、`src/main/core/sync.ts`、`src/main/core/conflicts.ts`、`src/main/api/courses.ts`、`src/main/api/conflicts.ts`、`tests/courses.test.ts`、`tests/sync.test.ts`、`tests/conflicts.test.ts`。
依赖：`githubApi.getRepo`（settings-auth agent 实现，签名见 stub）。

### 1.1 courses.ts

- `inspectCourseUrl(ctx, url)`：
  - `parseRepoUrl` 失败 → `UserError('无法识别的仓库链接，请粘贴 GitHub 上作业库的 https 或 ssh 链接')`。
  - `normalizedUrl = buildRepoUrl(parsed, parsed.protocol)`；`alreadyAdded` = 配置里已有同 id 课程。
  - host 为 github.com 时调用 `getRepo`：
    - `null`（404）→ `exists=false`，warning：'找不到这个仓库：链接可能有误，或 GitHub Token 没有访问权限'。
    - fork 且有 parent → `isFork=true`，`upstreamUrl = buildRepoUrl(parent, parsed.protocol)`（**与作业库同协议**），`upstreamBranch = parent.defaultBranch`，`defaultBranch = repo.defaultBranch`。
    - 非 fork → `isFork=false`，warning：'这个仓库不是 fork，请手动填写课程库链接'。
    - 抛错（无网络等）→ `exists=null`、`isFork=null`，warning 为错误信息。
- `addCourse(ctx, input)`：
  - 解析 origin（失败抛错）；`upstreamUrl` 非空时也必须能被 `parseRepoUrl` 识别。已添加 → `UserError('这门课已经添加过了')`。
  - 若调用方没给 upstream，内部再 inspect 一次尝试自动识别（`upstreamSource='auto'`），手动给的为 `'manual'`。
  - 构造 Course：`id = courseIdOf(parsed)`、`name = input.name || repo`、`branch/upstreamBranch` 先用 inspect 结果，未知则 clone 后探测（见下），兜底 `'main'`；`localPath = join(ctx.paths.repos, id)`。
  - 若 `localPath` 已存在：是 git 仓库且 origin URL 相同 → 复用（跳过 clone，补 upstream）；否则 `UserError('本地目录已存在且不是这门课的仓库：<path>')`。
  - **先写入配置**（这样 clone 期间课程列表能显示进度），再 `cloneCourse`；clone 失败 → 从配置移除、删除本次创建的不完整目录（`rmSync`，仅限本次新建的），重新抛出错误。
  - 成功后 emit `courses-changed`、`assignments-changed`。
- `cloneCourse(ctx, course)`（调用方须持有锁；addCourse 内部用锁包住）：
  - `mkdir -p ctx.paths.repos`，`git clone --progress <originUrl> <localPath>`（cwd = repos 根，network）。
  - 解析进度：`Receiving objects:  45% (..)` → busy `{ phase: 'clone', message: '正在下载作业库 45%', percent: 45 }`；`Resolving deltas: 30%` → `'正在处理文件 30%'`。用 `setBusy` + 节流（≥200ms）`emitCourseStatus`。
  - `branch`：clone 后 `currentBranch()`（覆盖 Course 中的值，写回配置）。
  - 有 upstreamUrl：`git remote add upstream <url>`；`git fetch upstream`（network，busy phase 'fetch' '正在获取课程库'）。upstreamBranch 未知时：`git ls-remote --symref upstream HEAD`（network）解析 `ref: refs/heads/<b>\tHEAD`。
  - 提交身份：`config.identity` 有 name+email → 写入仓库本地 `user.name/user.email`。
  - 课程 URL 可以是本地路径（测试用），本函数不解析 URL。
- `getCourseStatus(ctx, id)`：
  - `state`：目录不存在或非仓库 → `not_cloned`；`ctx.runtime.busy` 有记录 → `busy`；`getConflictState` 非空 → `conflict`；`courseState.lastError` → `error`；否则 `ok`。
  - `unpushedCommits = countCommits('origin/<branch>..HEAD')`；`myUnpushedCommits` = 其中学生自己的（`HEAD --not origin/<branch> upstream/<upstreamBranch>` 里的非合并提交 + 带着手动解决冲突内容的合并提交：`log --merges --cc -p` 有合并差异的；合并进来的老师的提交、干净的合并、冲突整个选了一边的合并不算；界面上「没推送、老师还看不到」只用它）；`behindUpstream = countCommits('HEAD..upstream/<upstreamBranch>')`（无 upstream 为 0）；`dirtyFiles` = `statusEntries()` 的条数，合并进行中（有 MERGE_HEAD）时不算只在暂存区的条目（合并带进来的，同 scanCourse）；`stashPending`、`lastSyncAt` 来自 `courseState`。not_cloned 时数字均为 0。
- `listCourseStatuses(ctx)`：按配置顺序。
- `emitCourseStatus(ctx, id)`：计算并 `emit({ type: 'course-status', status })`；内部吞掉错误（只 console.error）。
- `updateCourse(ctx, id, patch)`（加锁）：改名；upstreamUrl 变化 → 校验，`git remote set-url upstream`（无则 add；传 null 则 `git remote remove upstream`），`upstreamSource='manual'`，fetch 并探测 upstreamBranch。emit `courses-changed`。
- `removeCourse(ctx, id, { deleteLocal })`（加锁）：从配置删除课程、`overrides` 中以 `${id}/` 开头的键、`courseState[id]`；`deleteLocal` → `ctx.shell.trash(localPath)`（移到废纸篓，不是永久删除）。emit `courses-changed`、`assignments-changed`。

### 1.2 sync.ts

- `syncCourse(ctx, courseId)`（加锁）：
  1. 未 clone（目录不存在）→ 尝试 `cloneCourse` 恢复；失败返回 `{ ok: false, error, detail }`。
  2. 已有未解决冲突（`getConflictState` 非空）→ 直接返回 `{ ok: false, newCommits: 0, conflict, error: '有尚未解决的冲突' }`，不 fetch。
  3. busy `{ phase: 'fetch', message: '正在获取更新' }`；`git fetch --prune origin`；有 upstream 再 `git fetch --prune upstream`。失败 → 写 `courseState.lastError`，返回 `{ ok: false, error, detail }`。
  4. 若 `courseState.stashPending` 且无冲突（上次恢复失败遗留）→ 先 `restoreAutostash`。
  5. 无 upstream → `{ ok: true, newCommits: 0 }`；否则 busy `{ phase: 'merge', message: '正在合并课程更新' }`，`mergeIncoming(ctx, course, 'upstream')`。
  6. 成功：`courseState.lastSyncAt = now`，清除 `lastError`；失败写 `lastError`（冲突不算 lastError）。
  7. finally：`setBusy(null)`、`emitCourseStatus`、emit `assignments-changed`。
- `mergeIncoming(ctx, course, source)`（**调用方须持有锁**，且已 fetch）：
  - `ref = source === 'upstream' ? 'upstream/<upstreamBranch>' : 'origin/<branch>'`；ref 不存在 → ok, 0。
  - `isAncestor(ref, 'HEAD')` → 已包含，ok, 0。`newCommits = countCommits('HEAD..' + ref)`。
  - 工作区有改动（`statusEntries` 非空）→ `git stash push --include-untracked -m springsense-autostash`，`courseState.stashPending = true`。
  - `git [identity] merge --no-edit -m "合并课程库更新（<ref>）" <ref>`（origin 时文案"合并远端作业库的提交（<ref>）"）。允许快进。
    - 成功 → `restoreAutostash`，返回其结果（ok 时带上 newCommits）。
    - 失败且有 unmerged 文件 → 记录 `courseState.conflict = { kind: 'merge', source, files: unmerged }`，返回 `{ ok: false, newCommits, conflict: await getConflictState(...) }`（暂存保持 pending，完成合并后再恢复）。
    - 其它失败 → 若刚 stash 过则 `git stash pop` 还原，然后抛出 GitError。
- `restoreAutostash(ctx, course)`（导出；调用方须持有锁）：
  - 不 pending → ok。用 `git stash list --format=%gd%x09%s` 找 subject 含 `springsense-autostash` 的那一项（不能碰用户自己的 stash）；找不到 → 清除 pending，ok。
  - `git stash pop <ref>`：成功 → 清 pending，ok。
  - 有 unmerged → `courseState.conflict = { kind: 'stash', source: 'upstream', files }`，返回 `{ ok: false, conflict }`（stash 条目保留，pending 保持）。
  - 其它失败（如未跟踪文件会被覆盖）→ 保持 pending，返回 `{ ok: false, error: '课程更新已合并，但恢复你未提交的修改时失败，你的修改仍安全保存在暂存区（stash）中', detail }`。

### 1.3 conflicts.ts

- `getConflictState(ctx, course)`：
  - `unmerged = unmergedPaths()`；`merging = hasMergeHead(localPath)`；`saved = courseState.conflict`。
  - `merging` → kind `'merge'`；否则 `saved?.kind === 'stash'` 或 `unmerged` 非空 → kind `'stash'`；否则 `null`（并清理过期的 `saved`）。
  - `files = 去重(saved?.files ∪ unmerged)`；`resolved = !unmerged.includes(path)`。`source`：saved 有则用之；否则比较 `MERGE_HEAD` 与 `upstream/<b>` 判断。
  - 用 `git ls-files -u -z`（`<mode> <sha> <stage>\t<path>`）判断阶段：stage 2 = ours，stage 3 = theirs。**merge：mine = ours、incoming = theirs；stash：mine = theirs（被暂存的我的修改）、incoming = ours（更新后的版本）**。`mineExists/incomingExists` 据此；已解决的文件两者都填 true。`binary`：任一阶段 blob 或工作区文件为二进制。
- `conflictVersions(ctx, course, path)`：未解决文件 mine/incoming 用 `git show :2:<path>` / `:3:<path>`（runBuffer，按上面的映射）；已解决或不存在的一方为 null；`working` 读工作区文件（不存在为 null）。二进制 ≤10MB 附带 `data`。
- `resolveConflict(ctx, course, path, choice)`（加锁）：选中的一方存在 → `git checkout --ours|--theirs -- <path>` + `git add -- <path>`；选中的一方是"删除" → `git rm -q -- <path>`。返回最新 state。
- `markConflictResolved(ctx, course, path)`（加锁）：文本文件里仍有以 `<<<<<<< ` 或 `>>>>>>> ` 开头的行 → `UserError('文件里还有冲突标记（<<<<<<< / >>>>>>>），请先编辑掉')`；否则 `git add -- <path>`（文件已被删除则 `git rm`）。
- `completeConflict(ctx, course)`（加锁）：
  - 仍有 unmerged → `UserError('还有 N 个文件没有处理')`。
  - merge：`git [identity] commit --no-edit`；清除 `courseState.conflict`；若 `stashPending` → `restoreAutostash`（可能产生 stash 冲突，直接返回该结果）；若 `source === 'origin'` → 尝试 `pushWithRetry`（submit.ts），推送失败写入返回值 `error`（ok 仍为 true）。
  - stash：`git reset -q`（保留工作区改动、清空暂存区）→ `git stash drop <我们的 stash ref>` → 清 pending 与 conflict。
  - 返回 `{ ok: true, newCommits: 0 }`；emitCourseStatus + assignments-changed。
- `abortConflict(ctx, course)`（加锁）：仅 merge：`git merge --abort`，清 conflict，再 `restoreAutostash`。stash 类型 → `UserError('这类冲突不能放弃，请为每个文件选择要保留的版本')`。

### 1.4 api/courses.ts、api/conflicts.ts

薄封装：`requireCourse` → 调 core。`courses.sync` = `syncCourse`；`courses.reveal` → `ctx.shell.reveal(localPath)`；`courses.add` 返回 `getCourseStatus`。

### 1.5 测试要求（至少）

- clone（本地路径 URL）后 origin/upstream 远端、身份、branch 正确；`getCourseStatus` 各字段。
- 老师发布新作业 → sync → 合并成功、`newCommits` 正确。
- 学生有未提交改动（与老师改动不重叠）→ sync 后改动仍在、无 stash 残留。
- 学生**已提交**改动与老师改动冲突 → 返回 merge conflict；`resolve(mine)` / `resolve(incoming)` / 手动编辑 + `markResolved` / `complete` / `abort` 各路径。
- 学生**未提交**改动与老师改动冲突 → 合并成功但恢复暂存冲突 → stash conflict → 解决后 `complete` → 改动作为未提交改动保留、stash 已删除。
- 删除 vs 修改冲突（老师删了学生改过的文件）。
- 用户自己的 stash 不会被误弹出。

---

## 2. assignments 模块（owner: assignments agent）

文件：`src/main/core/assignments.ts`、`src/main/core/extractor.ts`、`src/main/core/deadlineRules.ts`、`src/main/core/refresh.ts`、`src/main/api/assignments.ts`、`src/main/api/app.ts`、`tests/assignments.test.ts`、`tests/deadlineRules.test.ts`、`tests/extractor.test.ts`。
依赖：`syncCourse`（sync.ts）。

### 2.1 扫描（assignments.ts）

- `scanCourseAssignments(ctx, course)`：未 clone → `[]`。`ref = upstream/<upstreamBranch>`（不存在则 `HEAD`）。
  - 候选目录：`git ls-tree -d --name-only -z <ref>`，排除以 `.` 开头的目录。学生自建的顶层目录不算作业。
  - **按课程批量取信息，避免每个目录多次 git 调用**：
    - 发布/更新时间：`git log --format=%x00%cI --name-only <ref>` 一次取完，按顶层目录归组：最早的提交时间 = `publishedAt`，最新的 = `updatedAt`。
    - 已提交：`git log --format=%x00%H%x09%cI --name-only origin/<branch> --not <ref>`（作业库里、课程库里没有的提交），按顶层目录归组 → 有记录即"提交过"，最新时间 = `lastSubmittedAt`。
    - 未推送：`git log --no-merges --format=%x00%H --name-only HEAD --not origin/<branch> upstream/<upstreamBranch>` 按顶层目录归组；再加上带着手动解决冲突内容的合并提交改到的目录（`log --merges --cc -p` 的合并差异，同 `myUnpushedCommits`）。
    - 未提交改动：`statusEntries` 一次，按顶层目录计数 → `changedFiles`。
  - README：该目录顶层文件中名字匹配 `/^readme(\.(md|markdown|txt))?$/i` 的第一个，否则第一个 `.md`；内容取**课程库版本** `git show <ref>:<dir>/<file>`（不受学生改动影响），截断 12000 字符。文件列表：`git ls-tree -r --name-only -z <ref> -- <dir>`，最多 60 个。
  - `status`：有未推送 → `unpushed`；否则提交过 → (`changedFiles>0` ? `modified_after_submit` : `submitted`)；否则 (`changedFiles>0` ? `editing` : `not_submitted`)。
  - 提取信息：有缓存（见 2.2）→ 用缓存（`extraction='done'`，`deadlineSource` = 缓存的 source）；无缓存且配置了 DeepSeek Key → `extraction='pending'`，暂用规则结果；未配置 Key → 规则结果，`extraction='skipped'`，`deadlineSource='regex'`（无截止时间则 null）。
  - 应用手动设置 `overrides[key]`：`title`；`deadline`（含 null）→ `deadlineSource='manual'`；`hidden`（未设置时默认 `!isAssignment`）；`archived`（默认 false）。
  - `category`：`archived` 或 `deadline < now` → `history`，否则 `ongoing`。
- `listAssignments(ctx)`：所有课程拼接；排序：ongoing 按 deadline 升序（无截止时间排最后），history 按 deadline 降序。
- `getAssignment(ctx, key)`：key = `${courseId}/${dir}`（dir 不含 `/`）。
- `setAssignmentOverride(ctx, key, override)`：**整体替换**；`{}` 视为删除该键。emit `assignments-changed`。

### 2.2 extractor.ts（DeepSeek）

- 输入 `ExtractInput { courseName, dir, readme: string | null, files: string[], publishedAt: string | null, now: string }`；输出 `Extracted { isAssignment, title, summary, requirements, deadline, deadlineText, source: 'ai' | 'regex' }`。
- 缓存：`ctx.paths.cache/extractions.json`，key = sha256(`PROMPT_VERSION` + courseName + dir + readme + files.join('\n') + publishedAt)。只缓存 AI 成功结果。
- `extractAssignment(ctx, input, { force? })`：命中缓存直接返回；否则调用 DeepSeek：
  - `POST ${baseUrl}/chat/completions`，`Authorization: Bearer <key>`，body `{ model, temperature: 0, response_format: { type: 'json_object' }, messages: [system, user] }`，超时 60s（`AbortSignal.timeout`）。
  - system 提示词要点（中文）：你从课程作业 README 中提取结构化信息；输出 JSON：`is_assignment, title, summary, requirements, deadline, deadline_text`。规则：时区一律北京时间（+08:00）；相对日期（本周日、下周三、明天）以**发布时间**为基准，周一为一周第一天；只有日期没有时间 → 23:59；缺年份 → 取离发布时间最近的未来日期；找不到截止时间 → null，不要编造；`is_assignment=false` 用于共享代码/资料/数据目录（如 CODE、data、slides、resources）；`title` 为中文主题 ≤20 字（"Assignment 1：微积分溯源" → "微积分溯源"，没有主题则概括内容）；`summary` ≤60 字；`requirements` 为提交格式/命名/位置等要求，≤5 条，每条 ≤40 字；`deadline_text` 为原文片段。
  - user 消息：课程名、文件夹名、发布时间（北京时间，带星期几）、当前时间、文件列表、README 全文。
  - 校验：deadline 必须能被 `new Date()` 解析，否则 null；统一输出带 `+08:00` 的 ISO 字符串；字段缺失给默认值。
  - HTTP 401 → `UserError('DeepSeek API Key 无效')`；402 → `'DeepSeek 账户余额不足'`；429 → `'DeepSeek 请求过于频繁'`；其它 → `'DeepSeek 请求失败（<status>）'`。
- `testDeepseek(ctx)`：未配置 Key → `{ ok: false, message: '尚未填写 API Key' }`；发 `max_tokens: 1024` 的极小请求（推理模型的思考也算在里面），成功 → `{ ok: true, message: '连接成功（<model>）' }`。
- 并发上限 3（refresh 中使用）。

### 2.3 deadlineRules.ts（无 Key 时的兜底）

`extractByRules(input: ExtractInput): Extracted`（source 'regex'）：
- 优先在含 `截止|deadline|due|提交` 的行里找日期，找不到就返回 null（不在全文乱抓）。
- 支持：`2026 年 9 月 29 日（星期二）21:00`、`2026-10-16`、`2026/10/16 18:00`、`10月16日`、`10/16`、`本周日 21:00`、`下周三`、`周五 23:59`（相对日期以 publishedAt 为基准，北京时间，周一为一周第一天；"周五"无"本/下"时取发布时间之后最近的一个）。无时间 → 23:59；缺年份 → 取 publishedAt 当年，若早于发布时间超过 30 天则 +1 年。
- `isAssignment`：目录名匹配 `/assign|homework|hw|project|lab|exam|quiz|test|作业|实验|练习|考试/i`，或 README 含"作业|截止|提交|deadline"；目录名为 `code|src|data|assets|resources|docs|slides|lib|utils`（不区分大小写）→ false。
- `title`：README 第一个 `#` 标题，去掉 `Assignment 1：`、`作业 3：`、`Project-2 -` 这类前缀；为空则用目录名。`summary` null，`requirements` 取含"提交|命名|格式"的列表项（≤5）。
- 测试必须覆盖真实课程库里的写法：
  - `**提交截止时间：2026 年 9 月 29 日（星期二）21:00 前，北京时间（UTC+8）。**` → `2026-09-29T21:00:00+08:00`
  - `- 截止时间：本周日 21:00`，发布于 `2026-10-08T14:56:16+08:00`（周四）→ `2026-10-11T21:00:00+08:00`
  - `3. 截止日期10月16日。`，发布于 2026-10-13 → `2026-10-16T23:59:00+08:00`
  - 没有截止时间的 README → null；`CODE` 目录 → isAssignment false。

### 2.4 refresh.ts + api/app.ts

- `refreshAll(ctx)`：已在运行则返回同一个 Promise。`runtime.refresh = { running: true, lastAt }` → emit `refresh-state`。
  1. 逐个课程 `syncCourse`（串行，避免同时打满网络），每个结束 emit `assignments-changed`。
  2. 有 DeepSeek Key 时：对所有 `extraction === 'pending'` 的作业（含隐藏的）以并发 3 调用 `extractAssignment`，每完成一个 emit `assignments-changed`（节流 500ms）。提取失败记录到内存 `Map<key, error>`，`listAssignments` 中表现为 `extraction='failed'` + `extractionError`（下次 refresh 重试；定时自动刷新传 `retryFailedExtractions: false` 不重试，进行中时又有要重试的刷新加入则照常重试）。
  3. 结束：`lastAt = now`，写 `config.lastRefreshAt`；有课程失败时 `lastError = '<n> 门课同步失败'`；`results` = 本次每门课的 `SyncResult`（启动时的自动刷新没有调用方，渲染进程靠它显示 notice / 冲突 / 失败）；emit `refresh-state`。返回所有 `SyncResult`。
- `api/app.ts`：`refreshAll`、`getRefreshState`（返回 `ctx.runtime.refresh`）、`openExternal`（仅 https）。
- 定时自动刷新（`core/autoRefresh.ts`，间隔见 `shared/autoRefresh.ts`：关闭 / 15 / 30 / 60 / 180 分钟，默认 30）：距离上次刷新（任何一次 `refreshAll` 结束，`onRefreshDone`）满间隔就调用 `refreshAll`；本次启动之前的那次按启动时间算。始终只有一个定时器；到点时正在刷新、有课程在忙（`runtime.busy`），或入口说现在不合适（离线、编辑器有未保存的修改、没有窗口）就 1 分钟后再看，状态里带 `waiting` 原因，`nextAt` 保持原来该刷新的时间（界面显示原因，不显示往后挪的时间）。定时刷新不重试 AI 提取失败的作业。`powerMonitor` 的 suspend 停下、resume 后至少等半分钟；没收到 resume 时，之后任何一次刷新结束或改间隔也会重新排。配置 `autoRefreshMinutes`（可选，没有 = 默认值，旧版本原样保留）；`settings.setAutoRefresh` 改了马上重排；`app.getAutoRefreshState` + `auto-refresh-state` 事件给界面下次刷新的时间。`SPRINGSENSE_NO_AUTO_REFRESH` 时不启动；`SPRINGSENSE_AUTO_REFRESH_MINUTE_MS` 供 E2E 缩短"一分钟"。
- `api/assignments.ts`：`reextract(key)` = `extractAssignment(force)` 后返回 `getAssignment`。

### 2.5 备忘录 + 截止提醒（memos.ts、memoReminders.ts、reminders.ts）

- 备忘录（全局，不挂在作业上；侧栏「备忘录」`#/memos`，在作业看板和课程管理之间）：`Memo = { id, title, content, done, createdAt, updatedAt, remindAt, remindedFor?, remindSkipped?, assignmentKey? }`。接口 `memos.list / create / update / delete`：标题必填（换行换成空格、去掉首尾空白）、最多 200 字，内容（纯文本，保留换行；只去掉开头的空行和末尾的空白，第一行的缩进照留）最多 2 万字（`@shared/memos`），`remindAt` 为带时区的 ISO（统一存成 UTC）或 null；`update` 只改传了的项，什么都没变不写；`delete` 已经删掉的也算成功。每次有变化 emit `memos-changed`，渲染进程的 `store/memos.ts` 重新 list。顺序（`sortMemos`）：没完成的在前（有提醒的按提醒时间早的在前，没有提醒的新建的在前），已完成的在后（最近改过的在前，界面上默认收起）。
- 存储：`userData/memos.json`（`{ version: 1, items, migrated }`，临时文件 + 改名写入，先写文件再换内存），不进 config.json（热更新退回的 0.2.5 不碰它）。以后的版本写的：不认识的顶层字段和每条上的字段原样写回去，`version` 大于 1 的不改小（热更新从以后的版本退回这一版时不丢）。
  - 坏了的文件（不是 JSON、`items` 不是数组）改名为 `memos.json.bak`（已有就 `memos.json.<时间戳>.bak`）后从空的开始；改名不行（被占着）就把读到的字节原样写成 .bak；连这也不行就抛「备忘录的文件坏了，也没能另存一份，请稍后再试」，不缓存、不覆盖原文件。从空的开始时 `migrated` 也空了：`config.memos` 里的旧备忘再搬一遍（坏文件之后唯一找得回来的内容）。单条坏的只丢那一条。
  - 读不出来但不是没有这个文件（EBUSY / EPERM / EMFILE…，Windows 上杀毒软件、OneDrive 占着）：不当成坏文件，抛「备忘录暂时读不出来，请稍后再试」，不缓存（下次调用再读），不另存、不写，原来的备忘不会被空的覆盖。写失败抛「备忘没能保存到这台电脑上」。
- 迁移：0.2.5 的作业备忘（`config.memos`：作业 key → 文字）每次启动时（`ensureMemosMigrated`，备忘录的接口都先等它）把**没搬过的、非空的**搬进来（读作业标题时一门课扫描一次，几门课一起扫）：一个作业一条，标题「作业标题（课程名）」（读不出标题用文件夹名，课程不在了不带课程名），内容是原来的文字，`assignmentKey` = 作业 key（作业还在看板上时备忘上有「打开作业」）。搬过的 key 记在 `migrated`：重启、`config.memos` 里那条后来又改了、在备忘录里删掉了都不再搬；退回 0.2.5 期间新写的（新的 key）下次启动时搬过来。`config.memos` 不删（0.2.5 还读它；移除课程时照旧删掉那门课的）。`assignments.setMemo`、`AssignmentInfo.memo`、看板卡片和工作区顶栏的备忘都去掉了。
- 备忘提醒（`createMemoReminderScheduler(ctx)`，和截止提醒并列，入口的 `emit` 同样交给它）：到了 `remindAt` 发一条通知（标题「备忘提醒：<标题>」，正文是内容的前三行，最多 120 字；晚了 5 分钟以上补上原来的提醒时间），点了打开备忘录并定位到这条。先记 `remindedFor = remindAt` 再发：重启不重复；改了提醒时间清掉 `remindedFor`，到点再提醒；应用没开着时过了的，启动后 1 秒补一条。已完成的不发（到点照样记下，标上 `remindSkipped`；之后取消完成不补过时的那条，卡片上说「已过（当时已完成，没有提醒）」，改一下提醒时间就重新提醒；编辑已完成的备忘时选了过去的时间不说「保存后马上提醒」）。不看设置里截止提醒的开关。定时到下一条提醒（最多隔 15 分钟），`memos-changed` 后 1 秒、电脑醒来 1 秒后检查（不等刷新：和作业库的状态无关）。检查出错（读写 memos.json 失败；记不下来就不发，免得重复）1 分钟后再试，不会就此没了定时。
- 提醒设置：`config.reminders`（没有 = `{ enabled: true, leadMinutes: [1440, 120] }`），`settings.setReminders(patch)` 只改传了的项，提前量为 1 分钟到 14 天的整数分钟；`SettingsView.reminders`；`settings.testReminder()` 发一条测试通知。
- 定时器 `createReminderScheduler(ctx)`（主进程入口创建，入口的 `emit` 把每个事件交给它）：第一次检查等启动刷新结束（`refresh-state` 且 `running: false`，最多 60 秒）；之后定时到下一条提醒的时间（最多隔 15 分钟），作业 / 课程有变化 30 秒内、改了提醒设置 1 秒后重新检查；电脑醒来后等刷新结束再查（最多 60 秒）。真要发提醒前先 `fetch origin` 那几门课（失败照样提醒），重新看一遍提交状态，已经交了的不发。
- 要提醒的作业：有截止时间、没隐藏、没归档、不是 `extraction: 'pending'`、状态是 `not_submitted` / `editing` / 从没推送成功过的 `unpushed`。到了 `截止时间 - 提前量` 且还没截止就发；几个提前量同时到了（包括应用没开着时错过的）只发一条。发之前先记到 `config.remindersSent[key] = { deadline, leads }`：截止时刻没变就不重复（重启也一样），截止时间变了按新的重新提醒；截止时间已过的记录在检查时清掉（移除课程时不清，马上重新添加也不会再提醒一遍）。设置里后来加了更早的提前量，而已经按更短的提前量提醒过：只记下，不补发。Windows 上主进程设 `app.setAppUserModelId(appId)`，和安装包的开始菜单快捷方式一致，否则通知不显示。
- 通知走 `ctx.shell.notify({ title, body, open, openMemo })`（主进程的 Electron Notification）；点了回到窗口，带 `open` 的 emit `open-assignment`（窗口已关就新开一个直接打开 `#/assignment/<courseId>/<dir>`），带 `openMemo` 的 emit `open-memo`（或直接打开 `#/memos?memo=<id>`：在已完成里的先展开，滚动过去，描边闪一下）。E2E 设 `SPRINGSENSE_FAKE_NOTIFICATIONS=1`：不弹真的通知，记在主进程的 `globalThis.__ssNotifications`，`globalThis.__ssReminderCheck()` 立即检查一次截止提醒和备忘提醒（见 `e2e/app.ts`）。

### 2.5b 笔记（notes.ts、api/notes.ts；渲染层 pages/NotesPage.tsx、hooks/useNotes.ts、components/notes/）

- 侧栏「笔记」`#/notes`（备忘录下面）：和课程、作业无关的普通文件，只在这台电脑的一个文件夹里，**不上传**。默认 `~/SpringSense 笔记`（E2E 用 `SPRINGSENSE_NOTES_DIR` 换成临时文件夹），换过的记在 `config.notesFolder`（没有这一项 = 默认）。
- 文件操作和作业的是同一套（files / fileHistory / fileMove）：`courseId` 的位置放笔记文件夹的编号 `~notes-<路径 sha256 前 12 位>`，作业文件夹是 `''`（整个文件夹）。`requireFolder(ctx, id)` 认得两种编号。换了文件夹编号就变，晚到的保存、撤销（旧编号）报「笔记文件夹已经换了」，不会写进新的文件夹；标签、阅读位置、撤销历史也按编号分开。
- 默认的文件夹第一次写东西时才建（打开页面、读文件树不建）；自己选的文件夹不见了（移走、没接硬盘）报「找不到笔记文件夹」，不在原来的位置另建。
- `api.notes.setFolder(path | null)` 不收：不存在或不是文件夹、没有写权限、个人文件夹本身或包着它的、应用的 userData 里、课程仓库里、超过 10000 项的（不显示的不算）。null 或默认的路径 = 用回默认的。原来的笔记不搬、不删。
- 文件树不显示以 `.` 开头的和正好放在里面的课程仓库；没有 git 标记，不查 `.gitignore`，没有 100MB 限制，改动不通知看板；里面没权限打开的文件夹当成空的。
- 正好放在里面的课程仓库不从笔记页动（`courseGuard`，经 `FolderRef.check` 用在 files / fileHistory / fileMove 里）：仓库里面的不读不写；装着仓库的文件夹（在这里看上去是空的）不改名、不移动、不删除、不替换。反过来，添加课程时不收里面有笔记文件夹的仓库（`refuseNotesInside`；默认的还没建出来不算）。
- 自动保存用 `api.notes.save(id, path, content, saved)`：磁盘上的既不是编辑器上次读到的（saved）、也不是要写的（在别的程序、iCloud 上改过），先另存成「…（别处改的）」再写，返回 `kept`，界面提示一句。不是 UTF-8 的文本（GBK 旧文件）`read` 返回 `{ kind: 'binary', notUtf8: true }`，不让编辑。
- 自动保存写到一半失败（磁盘满了）剩下的半截是自己写的，不当成别处改的。正在写的时候 ⌘Z 改回原样也算没存完（`unsettled`），写完再存一次。
- 用着的时候文件夹不见了（窗口回到前台时、自动保存失败时查；默认的这次运行期间用过、后来不见了的也算，不悄悄另建，按钮是「重新建一个」）：页面上盖一层「找不到笔记文件夹」，标签和没存的字留着；放回来接着存。没存好时换文件夹先问，选了「不保存」就不再存。
- 没存上的（标签的 `failed`，状态栏「没存上，点这里再试」）窗口回到前台、文件夹在的时候再存一次。离开页面时没存上的留在内存里（`useUnsavedGuard` 的 drafts，按文件夹编号）：回来放回编辑器接着存；关窗口、退出时照样问。
- 渲染层：两个页面共用 `hooks/useFolderFiles.ts`（标签 + 文件树 + 拖动 + 撤销）；笔记传 `notes`（文件夹的名字）。和作业不一样的只有：停笔 1 秒自动保存（`useEditorTabs` 的 `autosave`，关标签时先存好、存不了才问；⌘S 照样能用）；新建、改名没写扩展名的加 `.md`；README 可以直接编辑；没有提交面板、版本历史、AI 检查。

### 2.6 预计用时、实际用时、AI 检查（Issue #13、#6）

- `AssignmentInfo.time`：`aiMinutes / aiBasis`（AI 的预计）、`ai`（`pending | done | failed | skipped`）、`manualMinutes`（自己的预计，优先）、`spentMs`（实际用时）。
- AI 预计（`estimate.ts`）：单独的小请求（不改提取的提示词，已有的提取缓存不失效）；模型按提示词里的参考用时分项列出 `items: [{ task, count, minutes }]`（`minutes` 是做一个要的分钟数），总数由 `normalizeEstimate` 加起来（没有 `items`、或者没有一项能用时用 `minutes`），同一份作业几次估计的差距比只要一个总数小得多；参考用时对着旧提示词实测的结果校准过（Issue #24；改成分项时没有递增 `ESTIMATE_PROMPT_VERSION`，已经缓存的预计不变，只有之前估成 null 的重新估一次：分项估成 null 的缓存记上 `itemised: true`）。缓存 `cache/estimates.json`，key = sha256(`ESTIMATE_PROMPT_VERSION` + dir + readme + files + 附上的文件的 sha 和路径)。**附上文件内容**：老师放在作业文件夹里的文本文件（`attachedFiles`：按扩展名的白名单，代码、Markdown、笔记本等；根目录的在前，最多 20 个）连内容一起发，每个最多 12000 字、一共 40000 字；数据、图片、PDF、隐藏的和认不出的只在文件列表里。只读课程库的版本（`ls-tree` 的 blob，要发请求时才读），没有课程库的课不附（那是你自己的文件）。没有附上文件的 key 和以前一样；有的会重新估一次，估好之前（和历史作业、没有 Key 时）先显示上一次估的（每次估好也按没有附上文件的 key 存一份），没有就是以前只看 README 估的。只为有 Key、没隐藏、进行中、并且**已经提取完**的作业估计：`listAssignments` 看到这样的 `pending` 就 `scheduleEstimates`（后台、并发 2、节流 emit，不挡看板；后台提取还在跑时先等它结束，不和提取抢请求额度）；失败记在内存（按供应商指纹作废），refresh 时清空重试；`reextract` 同时在后台强制重新估计（不等它返回，估完 emit；分项估计比提取慢得多）。
- 自己的预计和实际用时（`assignmentTime.ts`）：存在 `userData/assignment-time.json`（`{ version: 1, items: { key: { estimateMinutes?, spentMs? } } }`），不进 config.json。`setEstimate(key, minutes | null)`（1 分钟–500 小时）；`addTime(key, ms)`（每次最多 10 分钟，返回累计）。
- 实际用时的算法（渲染进程 `lib/activeTime.ts` + `hooks/useActiveTime.ts`）：打开着这份作业的工作区、窗口在前台就一直算，不要求有操作（在纸上推导时不会碰电脑）。每 10 秒看一次（`CHECK_MS`），两次隔得超过 1 分钟（`MAX_GAP_MS`）说明电脑睡眠过、那段不算；每分钟、窗口到后台、熄屏、离开作业时报给主进程。
  - 熄屏、锁屏、睡眠时停：窗口不一定收得到 `blur`，由主进程的 `watchScreen` 发 `screen` 事件（`powerMonitor` 的 suspend / lock-screen，macOS 另外听 `NSWorkspaceScreensDidSleep/WakeNotification`）；熄屏后又锁了的，解了锁才算亮。
  - 焦点在 PDF 预览（iframe）里：点进去时窗口收到 `blur` 但 `document.hasFocus()` 仍为 true，不算离开。这时切到别的程序收不到 `blur`：下一次看时发现不在前台，上一次之后的不算（最多少算 10 秒）。
  - `addTime` / `setEstimate` 先写文件，写成功了才更新内存里的记录：写失败时渲染进程放回去下次重报，不会算两遍。
- AI 检查（`aiCheck.ts`）：`checkPreview(key)` 列出会发送的内容；`check(key, { consent })`；`cancelCheck(key)`。
  - 发送：课程库版本的 README + 提取出的提交要求 + 你改过 / 新建的文件（工作区与 `merge-base HEAD upstream/<分支>` 的差异 + 没被忽略的未跟踪文件；没有课程库或没有共同历史时取作业文件夹里的全部文件，作为作业要求的 README 和它读自的版本相同时不重复发送）。没有课程库时 README 读自你自己的 HEAD：只认名字是 README 的，「第一个 .md」多半是你自己的答案，不当作业要求（由它整理出的提交要求也不用），照样作为你的文件发送。只发文本（前 8000 字节含 `\0` 视为二进制）、不读符号链接；单个文件 ≤ 2 万字（超过截断），总量 ≤ 6 万字，最多 40 个文件；额度先给手写的文件：数据文件（`.csv .tsv .json .jsonl .ndjson .geojson .xml .svg .log .dat .lock .map`）排最后，同一类里小的在前；额度用完后不再读文件（`over`），超过 40 个的标 `count`（超出文件数上限）。`checkPreview` 的 `files` 列出会发送的全部和不发送的前一些（共最多 50 个），其余的只给个数 `moreFiles`。提示词里没发送的文件最多列 20 个。Jupyter 笔记本（`.ipynb`，可到 20MB）只发单元格内容和文字输出（每个输出 ≤ 1000 字，图片写成「[图片]」），解析不了按普通文件处理。README 路径用扫描时的 `ScannedAssignment.readmePath`（`input.files` 有 60 个的上限）。
  - 第一次发给某个供应商前要确认：同意过的记在 `config.aiCheckConsent`（`<供应商 id>\n<接口地址>`，旧版本原样保留），换了供应商或地址再确认。
  - 用当前供应商的 Key 和地址（`chat`，开着 JSON 模式才带 `response_format`，没开也能解析包在 ```json 里的回复），超时 3 分钟，可以取消；429、内容太长（413 / 400 context length）、超时、回复被截断都有中文说明。
  - 结果 `AiCheckResult`：`verdict`（`ready | needs_work | incomplete`）、`summary`、`checklist`（`met | partly | missing | unknown`；状态的写法先把空格和 `-` 换成 `_` 再认，认不出的为 `unknown`「无法确认」，不猜成部分满足）、`suggestions`（`file` 是发送过的文件之一）。

---

## 3. settings-auth 模块（owner: settings-auth agent）

文件：`src/main/core/githubApi.ts`、`src/main/core/ssh.ts`、`src/main/core/settings.ts`、`src/main/api/settings.ts`、`src/main/api/github.ts`、`src/main/api/ssh.ts`、`tests/githubApi.test.ts`、`tests/ssh.test.ts`、`tests/settings.test.ts`。可改进 `errors.ts` 的 `explainGitError`（保持导出签名）。

- GitHub REST：`https://api.github.com`，headers `Accept: application/vnd.github+json`、`X-GitHub-Api-Version: 2022-11-28`、`User-Agent: SpringSense-Homework`、`Authorization: Bearer <token>`；`AbortSignal.timeout(15000)`；用 `ctx.fetch`。
  - `getAuthenticatedUser(ctx, token)`：`GET /user`，`scopes` 来自响应头 `x-oauth-scopes`（逗号分隔，去空格）；401 → `UserError('Token 无效或已过期')`。
  - `getRepo(ctx, owner, repo)`：用已保存的 Token（`getGithubToken`，可为空）；404 → null；`parent` 取 `parent.owner.login / parent.name / parent.default_branch`。
  - `uploadSshKey(ctx, title, publicKey)`：`POST /user/keys {title, key}`。201 → ok；422 且错误信息含 "already in use" → `{ ok: true, message: '这把公钥已经添加到 GitHub 了' }`；403/404 → `{ ok: false, message: '当前 Token 没有上传公钥的权限（需要 admin:public_key）。可以复制公钥后在 GitHub 网页上手动添加。', settingsUrl: 'https://github.com/settings/ssh/new' }`；无 Token → 同样给出手动添加提示。
- `ssh.ts`：
  - `listSshKeys(ctx)`：扫描 `<home>/.ssh/*.pub`（有对应私钥文件才算），以及应用专用密钥 `ctx.paths.ssh/id_ed25519.pub`；解析 `type base64 comment`。
  - `generateSshKey(ctx)`：`ssh-keygen -t ed25519 -N "" -C "springsense-homework@<hostname>" -f <ctx.paths.ssh>/id_ed25519`；已存在则复用不覆盖；`config.ssh = { mode: 'generated', keyPath }`。
  - `testSsh(ctx)`：spawn `[...sshArgv(auth), '-T', 'git@github.com']`（`sshArgv` 来自 gitRunner），超时 20s；输出含 `successfully authenticated` → ok，从 `Hi <login>!` 取用户名：`'✓ 已以 <login> 身份连接 GitHub'`；`Permission denied` → `'GitHub 不认这把密钥，请先把公钥添加到 GitHub'`；其它 → 原始输出摘要。
  - 可执行文件查找：GUI 启动的 macOS 应用 PATH 很短，查找 `git`、`gh`、`ssh`、`ssh-keygen` 时除 PATH 外还要试 `/usr/bin`、`/opt/homebrew/bin`、`/usr/local/bin`（Windows 用 `where`）。放在 `settings.ts` 的 `findExecutable(name)` 并导出。
- `settings.ts`：`settingsView(ctx): Promise<SettingsView>`（内置 git 版本用 bundled runner `--version`；系统 git 路径与版本探测结果缓存）；`publicKey` 为当前模式下密钥的公钥内容（mode default 时为 null）。
- `api/settings.ts`：`get`；`setGitSource('system')` 找不到系统 git → `UserError('没有检测到系统 git，请先安装')`，找到则写入 `systemPath`；`setIdentity`（校验邮箱格式）；`setDeepseek`（apiKey: undefined 不变 / null 清除 / 字符串加密保存；model 非空）；`testDeepseek` → `extractor.testDeepseek`。
- `api/github.ts`：`setToken`（trim，`getAuthenticatedUser` 校验后加密保存 `tokenEnc`、`login`、`scopes`、`tokenSource='manual'`；若 `identity` 为空 → 用 GitHub 资料填充：name = `user.name || login`，email = `user.email || '<id>+<login>@users.noreply.github.com'`）；`importFromGh`（`findExecutable('gh')` → `gh auth token`，失败 → `UserError('没有找到已登录的 GitHub CLI（gh）')`，然后同 setToken，`tokenSource='gh'`）；`clearToken`。
- `api/ssh.ts`：`listKeys`、`useKey(path)`（null → mode default；否则校验文件存在 → mode existing）、`generateKey`、`uploadKey`（标题 `SpringSense Homework (<hostname>)`，当前无密钥 → `UserError('请先选择或生成 SSH 密钥')`）、`test`。
- 测试：假 fetch 覆盖 user/scopes、repo/parent、404、上传 201/422/404；`listSshKeys` 用临时 home；`generateSshKey` 真跑 ssh-keygen（本机有）；不得访问网络。

---

## 4. files-git 模块（owner: files-git agent）

文件：`src/main/core/files.ts`、`src/main/core/submit.ts`、`src/main/core/history.ts`、`src/main/api/files.ts`、`src/main/api/git.ts`、`tests/files.test.ts`、`tests/submit.test.ts`、`tests/history.test.ts`。
依赖：`mergeIncoming`（sync.ts）、`emitCourseStatus`（courses.ts）。

### 4.1 files.ts

- `resolveInRepo(course, rel): string`（导出）：拒绝空串（除非显式允许根）、绝对路径、反斜杠以外的越界（normalize 后以 `..` 开头）、任何 `.git` 段 → `UserError('非法路径')`。
- `tree(ctx, courseId, dir)`：递归读取 `<localPath>/<dir>`，跳过 `.git`、`.DS_Store`；目录在前、文件在后，`localeCompare(b, 'zh-CN', { numeric: true })` 排序；文件节点带 `size` 和 `gitStatus`（来自 `statusEntries(cwd, [dir])`）；**已删除但仍被跟踪的文件**也要出现在树里（`gitStatus: 'deleted'`），以便勾选提交。
- `read`：>5MB 或含 `\0` → `{ kind: 'binary', size }`，否则 utf8 文本。
- `write`：创建父目录后写入 utf8；防抖 1s 后 emit `assignments-changed` + `emitCourseStatus`。
- `create(path, 'file'|'dir')`：已存在 → `UserError('已存在同名文件或文件夹')`。
- `rename(from, to)`：目标已存在报错；`fs.rename`。
- `trash`：`ctx.shell.trash(abs)`。
- `saveImage(courseId, mdPath, fileName, data)`：图片目录 = `<topDirOf(mdPath)>/assets/`（md 在仓库根时为 `assets/`）；文件名清洗：保留字母/数字/中文/`._-`，其它（空格、括号等）替换为 `-`；无扩展名补 `.png`；名字是 `image.png`/`image`/`剪贴板` 这类通用名时改为 `image-YYYYMMDD-HHmmss.png`；重名追加 `-1`、`-2`。返回 `{ path: 仓库相对路径, relativePath: 相对 md 所在目录的 posix 路径 }`。
- `importPaths(courseId, destDir, sources)`（不在 `Api` 里，只经 preload 的 `bridge.importFiles` → 专用 IPC 通道 `import-files`；本地路径由 preload 用 `webUtils.getPathForFile` 从拖进来 / 粘贴的 File 取得，渲染进程不能自己指定路径）：先整体扫描，符号链接、Finder 的替身（以 `book\0\0\0\0mark\0\0\0\0` 开头的书签文件）、特殊文件、`.git`、名字含 `\` 的跳过（`skipped`），`.DS_Store` 忽略；单个文件 >100MB（GitHub 上限，与提交检查共用 `MAX_FILE_SIZE`）、一次 >2000 项或合计 >1GB 时一个都不复制；目标经 `resolveInRepo`，不存在就建出来；不能把文件夹复制到它自己里面；重名改名为 `名字（2）.ext`（文件夹不拆扩展名），从不覆盖；复制好的文件权限统一改成 0644（原来可执行的 0755），不带上只读；中途失败删掉这次新建的。之后用 `git ls-files -o -i --exclude-standard` 查出被 .gitignore 忽略的（提交时不会带上）。返回 `ImportResult { items: { path, type, renamedFrom? }[], skipped, ignored? }`。
- `importData(courseId, destDir, fileName, data)`：没有本地路径的文件（截图、网页上拖来的图片）按内容保存，名字里的 `/ \` 和控制字符换成 `-`，重名、`ignored` 同上。
- `reveal` / `openExternal`：`ctx.shell.reveal/openPath`。

### 4.2 submit.ts

- `listChanges(ctx, course, dir?)`：`statusEntries` 全仓库 → `ChangedFile[]`，`inAssignment = !!dir && (path === dir || path.startsWith(dir + '/'))`。
- `localChanges(ctx, course)`（`api.git.localChanges`，课程卡片「查看是哪些」点开时才调用）：`statusEntries` 前 30 个（和 `dirtyFiles` 一样，合并进行中不算合并带进来的条目；`dir` = 所在的课程库顶层文件夹，能在工作区打开）+ 我还没推送的提交前 10 个（同 `myUnpushedCommits`，按提交时间新的在前），`totalFiles` / `totalCommits` 是总数；`pushDir` = 最近一次没推送的提交改到的作业，否则第一个顶层文件夹。
- `submit(ctx, courseId, { paths, message })`（加锁）：
  - 有冲突 → `UserError('请先解决冲突再提交')`；paths 为空 / message 为空 → `UserError`；每个 path 过 `resolveInRepo`。
  - `git add -A -- <paths>`；`git diff --cached --quiet -- <paths>` 退出码 0 → `UserError('所选文件没有改动')`。
  - `git [identity] commit -m <message> -- <paths>`（只提交所选路径，其它已暂存的改动不受影响）。
  - `pushWithRetry` → 返回 `SubmitResult`。finally emitCourseStatus + assignments-changed。
- `pushWithRetry(ctx, course)`（导出，**调用方须持有锁**）：`git push origin HEAD:refs/heads/<branch>`（network，busy phase 'push'）。被拒（non-fast-forward / fetch first）→ `git fetch origin` → `mergeIncoming(ctx, course, 'origin')`：冲突 → `{ committed: true, pushed: false, conflict }`；成功 → 再 push 一次。其它失败 → `{ pushed: false, pushError: 中文说明, pushErrorDetail: git 原始输出 }`（不抛错，提交已在本地）。
- `push(ctx, courseId)`（加锁）：没有未推送提交 → `{ committed: false, pushed: true }`；否则 `pushWithRetry`。

### 4.3 history.ts

- `log(ctx, courseId, { dir?, path?, limit = 50 })`：`git log -n <limit> --format=%x1e%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%cI%x1f%P --name-status HEAD -- <path|dir>`；单文件时加 `--follow`。
  - `isMine`：不在 `upstream/<upstreamBranch>` 中（用 `git rev-list HEAD --not upstream/<b>` 得到集合；无 upstream 时全部视为 mine）。`pushed`：在 `origin/<branch>` 中（`git rev-list HEAD --not origin/<branch>` 是未推送集合）。`isMerge`：父提交数 > 1。`files` 来自 name-status（A/M/D/R → added/modified/deleted/renamed）。
- `revertCommit(ctx, courseId, sha)`（加锁）：必须是 mine 且非 merge，否则 `UserError('只能撤回你自己的提交')`；有冲突则拒绝。`git revert --no-commit <sha>`：
  - 因本地未提交改动失败 → `UserError('撤回前请先提交或丢弃这些文件里的改动：<files>')`（从输出或 status 推断）。
  - 冲突 → `git revert --abort`，`UserError('这次提交之后相关文件又被改过，无法自动撤回。可以在文件的「版本历史」里手动恢复。')`。
  - 成功 → `git [identity] commit -m "撤回提交：<subject>" -m "This reverts commit <sha>."` → `pushWithRetry`。
- `fileAt(ctx, courseId, sha, path)`：`git show <sha>:<path>`（runBuffer）；不存在 → `UserError('该版本中没有这个文件')`；二进制 ≤10MB 附带 `data`。
- `restoreFile(ctx, courseId, sha, path)`（加锁）：取该版本内容写回工作区（不动暂存区），成为未提交改动。
- `discard(ctx, courseId, paths)`（加锁）：按状态处理：untracked → `ctx.shell.trash`；暂存的新文件（不在 HEAD）→ `git rm --cached -q -- <p>` 后 trash；renamed → 恢复 oldPath 并 trash 新路径；其它已跟踪 → `git restore --source=HEAD --staged --worktree -- <p>`。

### 4.4 测试要求（至少）

路径越界拒绝；tree 中文名/删除文件/状态；saveImage 命名与相对路径（md 在子目录时 `../assets/..`）；submit 只提交所选文件（其它改动保留）、删除文件提交、push 到夹具 origin 成功；远端有新提交时自动合并后推送成功；远端冲突返回 conflict；log 的 isMine/pushed；revert 成功并推送、revert 冲突被拒；restoreFile；discard 四种状态。

---

## 5. 渲染进程 A：外壳 + 看板 + 课程 + 设置（owner: renderer-shell agent）

文件：`src/renderer/src/App.tsx`（在现有路由外包 AppLayout，**保持路由表不变**）、`src/renderer/src/components/AppLayout.tsx`、`RefreshButton.tsx`、`AssignmentCard.tsx`、`OnboardingChecklist.tsx`、`src/renderer/src/store/{assignments,courses,settings}.ts`、`pages/DashboardPage.tsx`、`pages/CoursesPage.tsx`、`pages/SettingsPage.tsx`，以及这些页面专用的子组件（放 `components/dashboard/`、`components/courses/`、`components/settings/`）。

- **视觉设计将由用户在 Claude Design 中完成**：本阶段做"功能完整、结构清晰"的实现。展示组件只接收 props、抛出回调；数据获取与状态放在 `store/` 的 zustand store 或页面里的 hooks。不要过度打磨样式。
- 已有可复用：`lib/api.ts`（`api`、`ApiError`）、`lib/useAppEvent.ts`、`lib/feedback.tsx`（`useFeedback`：success/error(带技术详情)/confirm）、`lib/time.ts`、`components/{DeadlineCountdown,SubmissionStatusTag,CourseTag}.tsx`。
- stores：`useAssignments`（`items`、`loading`、`load()`；订阅 `assignments-changed`，300ms 防抖重新 `api.assignments.list()`）、`useCourses`（`statuses`；`course-status` 事件就地替换，`courses-changed` 重新 list）、`useSettings`（`view`、`load()`）、刷新状态（`refresh-state` 事件 + `api.app.getRefreshState()`）。事件订阅在 `AppLayout` 挂载时建立一次。
- AppLayout：左侧 Sider（作业看板 `/`、备忘录 `/memos`、笔记 `/notes`、课程管理 `/courses`、设置 `/settings`；底部显示 GitHub 登录名或"未连接 GitHub"）；顶部 Header（页面标题 + `RefreshButton`）。Workspace/Conflict 页面也在 Layout 内。「作业看板」这一栏记着停在哪（只记这次运行期间）：从别的栏目点回来，回到打开着的作业（已经没了就到看板主页）；在作业里再点、点「‹ 看板」回看板主页。
- RefreshButton：空闲"上次刷新 10:32"；运行中转圈；点击 `api.app.refreshAll()`，结果中有失败 → 警告图标 + Popover 列出失败课程（错误 + 技术详情）。
- 看板：Tabs 进行中/历史（带数量）；课程筛选（多选 Tag，最后一个是「我的」= 手动添加、不属于任何课的作业；全选 = 「全部」）；"显示已隐藏"开关；卡片字段与状态按 `docs/UI设计提示词.md` A 节；`extraction==='pending'` 显示骨架；`failed` 显示警告 + 重新提取。卡片菜单：修改截止时间（DatePicker showTime，保存为北京时间 ISO）/ 清除手动截止时间 / 重新 AI 提取 / 归档或取消归档 / 隐藏或恢复。用 `setOverride` 时传**完整**的新 override 对象（基于当前值修改）——当前 override 不在 AssignmentInfo 中，按以下规则还原：`deadlineSource==='manual'` 表示有手动 deadline；hidden/archived 取当前值；title 不提供编辑。顶部横幅：冲突课程（→ `/conflicts/:courseId`）、同步失败课程（重试 = `api.courses.sync`）。无课程时显示 OnboardingChecklist（连接 GitHub → 添加课程 → 配置 DeepSeek（可选））。点击卡片 → `/assignment/${encodeURIComponent(courseId)}/${encodeURIComponent(dir)}`。
- 课程页：按 UI 提示词 E 节。添加课程弹窗：多行粘贴，每行实时 `parseRepoUrl` 显示协议与 owner/repo；协议对应的认证未配置时提示（https 无 Token / ssh mode default 也允许但提示）并给"去设置"；"下一步"对每个链接 `api.courses.inspect` 显示识别到的课程库（可编辑）与 warning；"开始添加"串行 `api.courses.add`，进度来自 `course-status` 事件（busy.message / percent）。编辑弹窗（名称、课程库链接）；移除确认（复选框"同时把本地副本移到废纸篓"）；立即同步；打开文件夹。
- 设置页：按 UI 提示词 F 节，全部接到 `api.settings/github/ssh`。
- 自检：`npm run typecheck` 中你负责的文件无错误；`npm run build` 通过。

## 6. 渲染进程 B：作业工作区 + 冲突 + 版本历史（owner: renderer-workspace agent）

文件：`pages/WorkspacePage.tsx`、`pages/ConflictPage.tsx`、`components/workspace/**`（FileTree、EditorTabs、MarkdownEditor、CodeEditor、FilePreview、SubmitPanel、HistoryTimeline、FileHistoryModal、NewFileModal 等）、`components/conflict/**`、`hooks/useWorkspace.ts` 等工作区专用 hooks。**不要修改** App.tsx / store / 其它 agent 的文件。

- 同上：视觉稍后替换，展示组件与逻辑分离，复用 `lib/*` 与 `components/{DeadlineCountdown,SubmissionStatusTag,CourseTag}`。
- WorkspacePage：`useParams()` 得到 `courseId`、`dir`（decodeURIComponent）；`api.assignments.get(\`${courseId}/${dir}\`)` 取信息（订阅 `assignments-changed` 刷新）。头部：返回、CourseTag、标题、DeadlineCountdown、SubmissionStatusTag、"在 Finder 中打开"（`api.files.reveal(courseId, dir)`）、刷新。课程处于冲突状态时显示横幅链接到 `/conflicts/:courseId`。
- 三栏（左右可折叠，宽度可拖动或固定宽度均可）：
  - 左 FileTree：`api.files.tree(courseId, dir)`；状态标记 M/A(U)/D/!；工具条新建文件、新建文件夹（弹窗输入名称，建在选中目录或作业根目录下）、刷新；右键菜单：重命名、删除（确认 → `files.trash`）、查看版本历史、在 Finder 中显示、用系统程序打开。窗口重新获得焦点时刷新树。从 Finder 拖文件 / 文件夹进来（文件夹行 = 这个文件夹，文件行 = 它所在的文件夹，空白处 = 作业文件夹；拖着时高亮目标并提示）；焦点在文件栏里时 ⌘V 粘贴 Finder 里拷贝的文件或截图（`截图 YYYY-MM-DD HH.mm.png`），复制到哪里和拖进来一样按焦点所在的行算（点空白处后粘贴 = 作业文件夹）；只复制进来一个文件时直接打开；复制中底部显示「正在复制 N 项…」，这时再拖进来 / 粘贴的不处理；跳过的、被 .gitignore 忽略的分别提醒。
  - 中 EditorTabs：多标签，未保存显示 ●，⌘S/Ctrl+S 保存（`api.files.write`），关闭未保存标签需确认。默认打开作业 README。按类型：
    - `.md` → **MarkdownEditor（Vditor，IR 模式，Typora 式）**：`new Vditor(el, { mode: 'ir', cdn: './vditor', lang: 'zh_CN', cache: { enable: false }, value, preview: { math: { engine: 'KaTeX' }, markdown: { linkBase: <md 所在目录的 hwfile URL + '/'> } }, upload: { handler: async (files) => { 逐个 api.files.saveImage(courseId, mdPath, file.name, new Uint8Array(await file.arrayBuffer())) → vditor.insertValue(\`![](${relativePath})\`)；return null } }, input: 标记未保存 })`。资源已由 `scripts/copy-vditor.mjs` 复制到 `src/renderer/public/vditor/dist`。卸载时 `destroy()`。需验证粘贴图片、拖入图片、公式渲染、相对路径图片显示。
    - 其它文本 → CodeEditor（`@uiw/react-codemirror`，按扩展名选 `@codemirror/lang-python/javascript/markdown`）。
    - 图片 → `<img src={toFileUrl(courseId, path)}>`；PDF → `<iframe>`；mp4/webm/mov → `<video controls>`；mp3/wav → `<audio>`；其它二进制 → 文件信息 + "用系统程序打开"。
  - 右侧 Tabs：
    - 提交（SubmitPanel）：`api.git.changes(courseId, dir)`；默认勾选所有 `inAssignment` 的改动；开关"显示作业文件夹外的改动"；renamed 勾选时同时提交 `oldPath`；每项"丢弃此改动"（确认 → `api.git.discard`）；提交说明自动生成 `提交 <dir>：新增 X 个文件，修改 Y 个文件，删除 Z 个文件`（省略为 0 的项），用户编辑后不再自动覆盖；"提交并推送" → `api.git.submit` → 显示结果：成功（短 sha）/ 推送失败（pushError + "重试推送" = `api.git.push`）/ conflict（跳转冲突页）；冲突状态下禁用提交。提交、保存、丢弃后刷新改动列表与文件树。
    - 历史（HistoryTimeline）：`api.git.log(courseId, { dir })`；课程发布（`!isMine`）与我的提交区分样式；未推送标记；我的非合并提交有"撤回此次提交"（确认文案见 UI 提示词 B 节）→ `api.git.revertCommit`。
- FileHistoryModal：`api.git.log(courseId, { path })` + 顶部"当前（工作区）"；选中版本 → `api.git.fileAt`；"查看内容 / 与当前对比"，文本对比用 `@codemirror/merge`（`MergeView` 或 `unifiedMergeView`，只读）；图片用 `data` 生成 blob URL 左右并排；"恢复到此版本" → `api.git.restoreFile` → 提示"已恢复，可在提交面板检查后提交"。
- ConflictPage（`/conflicts/:courseId`）：`api.conflicts.get`；文案区分 `kind`（merge/stash）与 `source`（upstream 课程库 / origin 远端作业库）；左侧文件列表（待处理 / 已解决 ✓）；右侧 `api.conflicts.versions` 左右对比（mine vs incoming；二进制用图片）、"保留我的"/"采用传入的"（`resolve`）、"手动编辑"（CodeMirror 编辑工作区内容，高亮冲突标记行，保存 `files.write` 后 `markResolved`）；一方被删除时的说明；底部"放弃这次合并"（仅 merge，确认 → `abort`）与"完成合并"（全部解决才可点 → `complete`，有 `error` 时提示）。完成后返回上一页或看板。
- 自检：`npm run typecheck` 中你负责的文件无错误；`npm run build` 通过。
