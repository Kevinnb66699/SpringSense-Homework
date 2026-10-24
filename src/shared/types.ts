// 主进程与渲染进程共享的领域类型。所有路径字段（除 localPath / reposRoot 外）都是仓库内的 posix 相对路径。

export type GitProtocol = 'https' | 'ssh'

export interface ParsedRepoUrl {
  protocol: GitProtocol
  host: string // e.g. github.com
  owner: string
  repo: string // 不含 .git
}

export interface Course {
  id: string // `${owner}__${repo}`
  name: string // 显示名，默认 = repo
  originUrl: string // 自己的作业库（fork）
  protocol: GitProtocol
  owner: string
  repo: string
  upstreamUrl: string | null // 课程库
  /** auto = GitHub 记录的 fork 来源；same-name = 老师组织下的同名仓库（没有 Token 时自动识别）；manual = 手动填写 */
  upstreamSource: 'auto' | 'same-name' | 'manual' | null
  branch: string // 作业库分支（origin 默认分支）
  upstreamBranch: string // 课程库默认分支
  localPath: string // 本地 clone 的绝对路径
  addedAt: string // ISO
  /** 用的是你电脑上已有的仓库（添加课程或改存放位置时选的）：应用不删除它，也不改它的 origin 地址和提交身份 */
  reused?: boolean
}

/** 选了一个文件夹后，这门课会怎么放（courses.inspectFolder 的结果） */
export interface LocalFolderPlan {
  /** 课程用的本地文件夹（选的文件夹本身是这门课的仓库时就是它，否则是它下面以仓库名命名的子文件夹） */
  localPath: string
  /** reuse = 已经是这门课的仓库，直接用（不下载）；clone = 下载到 localPath */
  mode: 'reuse' | 'clone'
  /** 以下只有 reuse 时有值 */
  branch: string | null
  /** 未提交的改动数（保留不动） */
  dirtyFiles: number
  /** 仓库里已有的 upstream 远端地址，没有为 null */
  upstreamUrl: string | null
  /** 仓库里 origin 的地址（课程按它的协议连接） */
  originUrl: string | null
}

export type CourseSyncPhase = 'clone' | 'fetch' | 'merge' | 'push'

export type CourseState =
  /** moved：文件夹不在应用自带的位置、不会重新下载（可能被移动了），要在「编辑」里重新选位置 */
  | { kind: 'not_cloned'; moved?: boolean }
  | { kind: 'busy'; phase: CourseSyncPhase; message: string; percent?: number }
  | { kind: 'ok' }
  | { kind: 'conflict'; conflict: ConflictState }
  | { kind: 'error'; message: string; detail?: string }

export interface CourseStatus {
  course: Course
  state: CourseState
  lastSyncAt: string | null
  unpushedCommits: number // HEAD 中尚未推送到 origin 的提交数
  behindUpstream: number // 课程库中尚未合并的提交数（以上次 fetch 为准）
  dirtyFiles: number // 未提交修改的文件数
  stashPending: boolean // 有被应用自动暂存、尚未恢复的修改
}

export interface SyncResult {
  courseId: string
  ok: boolean
  newCommits: number // 本次从课程库合并进来的提交数
  conflict?: ConflictState
  error?: string
  detail?: string // git 原始输出，供"查看详情"
  /** 成功时给用户的补充说明，如"老师新增的文件和你未提交的文件同名，你的文件已改名为 …" */
  notice?: string
}

/** merge: 合并远端（课程库或自己的作业库）时冲突；stash: 恢复被自动暂存的未提交修改时冲突 */
export type ConflictKind = 'merge' | 'stash'

export interface ConflictFile {
  path: string
  binary: boolean
  mineExists: boolean // "我的版本"中该文件存在（否则是我删除了它）
  incomingExists: boolean // "传入版本"中该文件存在
  /** 共同祖先（stage 1）中该文件存在；为 false 且只有一方存在时，说明是"一方新增/移动"而不是"另一方删除" */
  baseExists: boolean
  resolved: boolean
}

export interface ConflictState {
  courseId: string
  kind: ConflictKind
  source: 'upstream' | 'origin' // 传入的改动来自课程库还是自己的远端作业库
  files: ConflictFile[]
}

/** mine = 保留我的；incoming = 采用传入的（课程库 / 远端） */
export type ConflictChoice = 'mine' | 'incoming'

export type SubmissionStatus =
  | 'not_submitted' // 从未提交，也没有改动
  | 'editing' // 从未提交，但有未提交的改动
  | 'submitted' // 已推送，之后无改动
  | 'modified_after_submit' // 已推送过，之后又有未提交的改动
  | 'unpushed' // 有本地提交尚未推送成功

export interface AssignmentInfo {
  key: string // `${courseId}/${dir}`
  courseId: string
  courseName: string
  dir: string // 顶层文件夹名
  title: string
  summary: string | null
  requirements: string[] // 提交要求，如 "提交单个 Markdown 文件，命名 assignment-xx.md"
  deadline: string | null // ISO 8601（带时区）
  deadlineText: string | null // README 中的原文片段
  deadlineSource: 'ai' | 'regex' | 'manual' | null
  isAssignment: boolean // AI/规则判断（被 override.hidden 覆盖前）
  hidden: boolean
  archived: boolean
  publishedAt: string | null // 课程库中首次加入该文件夹的提交时间
  updatedAt: string | null // 课程库中最后一次修改该文件夹的提交时间
  status: SubmissionStatus
  lastSubmittedAt: string | null
  changedFiles: number // 该文件夹内未提交改动的文件数
  category: 'ongoing' | 'history'
  extraction: 'pending' | 'done' | 'failed' | 'skipped' // skipped = 未配置 DeepSeek，使用正则
  extractionError?: string
  /** 当前的手动设置（setOverride 是整体替换，渲染进程基于它修改后再传回） */
  override: AssignmentOverride
  /** 预计用时和实际用时 */
  time: AssignmentTime
}

/** 作业用时：AI 的预计、你自己的预计、在应用里实际花的时间 */
export interface AssignmentTime {
  /** AI 根据作业要求预计的用时（分钟）；还没估、估不出来为 null */
  aiMinutes: number | null
  /** AI 给的依据，如「3 道计算题和 1 份实验报告」 */
  aiBasis: string | null
  /** pending = 等 AI 估计（后台进行）；skipped = 没配置 AI，或已隐藏 / 历史作业不再估计 */
  ai: 'pending' | 'done' | 'failed' | 'skipped'
  /** 你自己填的预计用时（分钟），优先于 AI 的 */
  manualMinutes: number | null
  /** 实际花的时间（毫秒）：打开着这份作业、窗口在前台、并且一直有操作的时间（停下超过 5 分钟的那段不算） */
  spentMs: number
}

/**
 * AI 检查会发送的一个文件。full = 整个发送；truncated = 太长，只发送前面一部分；binary = 不是文本（图片等），不发送；
 * over = 文件太大或超出总字数上限，不发送；count = 超出文件个数上限，不发送
 */
export interface AiCheckFile {
  path: string
  size: number
  send: 'full' | 'truncated' | 'binary' | 'over' | 'count'
}

/** AI 检查之前：会把哪些内容发给哪个 AI 供应商（不含 Key） */
export interface AiCheckPreview {
  provider: { name: string; host: string; model: string }
  hasKey: boolean
  /** 还没同意过把文件发送给这个供应商（第一次检查、换了供应商或地址时要确认） */
  needsConsent: boolean
  /** 作业要求：课程库里的 README（没有为 null） */
  readme: string | null
  /** 会发送的文件都在里面；不发送的文件很多时只列前面一些 */
  files: AiCheckFile[]
  /** files 里没有列出的文件个数（都不发送） */
  moreFiles: number
  /** 将发送的字数（作业要求 + 文件内容） */
  totalChars: number
}

/** met = 已满足；partly = 部分满足；missing = 没有做到；unknown = 无法确认（看不到相关内容，或 AI 的回答认不出） */
export type AiCheckStatus = 'met' | 'partly' | 'missing' | 'unknown'

export interface AiCheckResult {
  /** ready = 满足全部要求，可以提交；needs_work = 大部分完成，还有要改的；incomplete = 还有明显没完成的要求 */
  verdict: 'ready' | 'needs_work' | 'incomplete'
  summary: string
  checklist: { requirement: string; status: AiCheckStatus; note: string | null }[]
  /** file：建议针对的文件（发送过的文件之一），和整体有关时为 null */
  suggestions: { text: string; file: string | null }[]
  /** 发送过的文件 */
  files: string[]
  /** 供应商名称和模型，如「DeepSeek · deepseek-chat」 */
  provider: string
  checkedAt: string
}

export interface AssignmentOverride {
  title?: string
  deadline?: string | null // null = 明确设为"无截止时间"
  hidden?: boolean
  archived?: boolean
}

export type FileGitStatus = 'modified' | 'added' | 'deleted' | 'untracked' | 'conflicted' | 'renamed'

export interface FileNode {
  name: string
  path: string
  type: 'file' | 'dir'
  size?: number
  gitStatus?: FileGitStatus
  children?: FileNode[]
}

/** 二进制文件：git.fileAt / conflicts.versions 对 ≤10MB 的文件附带 data（用于图片对比预览）；files.read 不附带（用 hwfile:// URL 预览） */
export type FileContent = { kind: 'text'; content: string } | { kind: 'binary'; size: number; data?: Uint8Array }

export interface ChangedFile {
  path: string
  status: FileGitStatus
  oldPath?: string // renamed 时的原路径
  inAssignment: boolean // 是否位于当前作业文件夹内
}

export interface CommitInfo {
  sha: string
  shortSha: string
  subject: string
  body: string
  authorName: string
  authorEmail: string
  date: string // ISO
  isMerge: boolean
  isMine: boolean // 不在课程库历史中 = 我的提交
  pushed: boolean // 已存在于 origin
  files: { path: string; status: FileGitStatus }[]
}

export interface SubmitResult {
  committed: boolean
  commit?: string
  pushed: boolean
  pushError?: string
  /** 推送失败时的 git 原始输出（「$ git push …」+ 输出），供"查看详情"的技术详情 */
  pushErrorDetail?: string
  conflict?: ConflictState // 推送前需要合并远端、且发生冲突
  /** 推送前合并远端时的补充说明（如同名未提交文件被改名） */
  notice?: string
}

export interface SshKeyInfo {
  privatePath: string
  publicKey: string
  type: string // ssh-ed25519 / ssh-rsa ...
  comment: string
}

export interface CourseInspectResult {
  parsed: ParsedRepoUrl
  normalizedUrl: string
  exists: boolean | null // null = 无法确认（无 Token / 网络问题）
  isFork: boolean | null
  upstreamUrl: string | null // 与作业库同协议的课程库链接
  upstreamBranch: string | null
  defaultBranch: string | null
  alreadyAdded: boolean
  /** 课程库是怎么找到的：fork = GitHub 记录的 fork 来源；same-name = 其他课程的老师组织下的同名仓库（已用 git 确认能访问） */
  upstreamFrom: 'fork' | 'same-name' | null
  warning?: string
}

export interface AddCourseInput {
  originUrl: string
  /** 自己选的文件夹（inspectFolder 的 localPath）；不传 = 放到默认存放目录 */
  localPath?: string
  /** 复用的仓库里 upstream 指向别处时，确认改成 upstreamUrl */
  replaceUpstream?: boolean
  /** null = 按 fork 来源自动识别 */
  upstreamUrl: string | null
  /** upstreamUrl 是界面上确认过的自动识别结果时，它的来源（用来记录 upstreamSource） */
  upstreamFrom?: CourseInspectResult['upstreamFrom']
  name?: string
}

export type GitSource = 'bundled' | 'system'
export type SshMode = 'default' | 'existing' | 'generated'

export interface AiProviderView {
  id: string
  name: string
  baseUrl: string
  model: string
  hasKey: boolean
  /** 是否发送 response_format: json_object（DeepSeek 官方总是发送） */
  jsonMode: boolean
  official: boolean
}

export interface SettingsView {
  git: { source: GitSource; bundledVersion: string | null; systemPath: string | null; systemVersion: string | null }
  /** tokenUnreadable：保存过 Token 但读不出来（常见于安装了新版本后系统不再允许读取），要重新导入或清除；这时 hasToken 为 false */
  github: { hasToken: boolean; tokenUnreadable: boolean; login: string | null; scopes: string[]; tokenSource: 'manual' | 'gh' | null }
  /** verifiedLogin：上次测通 SSH 时 GitHub 认出的用户名（换了密钥就清空）；null = 还没测通 */
  ssh: { mode: SshMode; keyPath: string | null; publicKey: string | null; verifiedLogin: string | null }
  /** AI 识别截止时间：当前供应商（official = DeepSeek 官方）的设置；providers 是全部供应商，官方在第一个 */
  deepseek: AiProviderView & { providerId: string; providerName: string; providers: AiProviderView[] }
  /** source：app = 在应用里设置的；git = 没设置时取自电脑上的 git 全局配置（提交时 git 本来就会用它）；null = 都没有 */
  identity: { name: string | null; email: string | null; source: 'app' | 'git' | null }
  /** 新课程默认放在这里；reposRootDefault = 用的是应用自带的位置（没改过） */
  reposRoot: string
  reposRootDefault: boolean
}

export interface RefreshState {
  running: boolean
  /** 运行中：已同步 / 总课程数 */
  progress?: { done: number; total: number }
  lastAt: string | null
  lastError?: string
  /** 最近一次完成的刷新里每门课的结果（启动时的自动刷新和手动刷新都算）；刷新中、本次启动后还没刷新完成过时没有 */
  results?: SyncResult[]
}

/** 当前运行的版本：code = 应用代码版本；shell = 安装包版本；source：builtin = 安装包自带的代码，hot = 热更新下载的代码，dev = 开发/测试运行 */
export interface AppVersionInfo {
  code: string
  shell: string
  source: 'builtin' | 'hot' | 'dev'
}

export type UpdateStatus = 'disabled' | 'idle' | 'checking' | 'downloading' | 'up-to-date' | 'ready' | 'installer-required' | 'error'

export interface UpdateState {
  status: UpdateStatus
  current: AppVersionInfo
  /** 发现的新版本（downloading / ready / installer-required） */
  version?: string
  notes?: string | null
  /** installer-required：新安装包的下载地址（https） */
  installerUrl?: string | null
  percent?: number
  /** error：给用户看的原因 */
  message?: string
  checkedAt: string | null
}

export type AppEvent =
  | { type: 'course-status'; status: CourseStatus }
  | { type: 'courses-changed' }
  | { type: 'assignments-changed' }
  | { type: 'refresh-state'; state: RefreshState }
  | { type: 'settings-changed' }
  | { type: 'update-state'; state: UpdateState }
  /** 动态壁纸（第三方脚本）拿到了键盘焦点：按键已拦下，界面把焦点还给原来的输入框 */
  | { type: 'wallpaper-focus' }
