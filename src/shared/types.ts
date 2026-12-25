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

/**
 * 选了文件夹后在里面找到的一个仓库（courses.scanFolders 的结果）。
 * add：还没添加的课程，用这个仓库添加；relocate：已添加的课程，改用这个文件夹；current：已添加的课程已经在用这个文件夹；skip：不能用（见 reason）
 */
export interface FolderScanItem {
  /** 仓库文件夹（选的文件夹本身或它所在的仓库，或它下面两层里的子文件夹）；选的文件夹里什么都没找到时是选的文件夹 */
  folder: string
  /** 仓库 origin 的地址（没有 origin、不是仓库时为 null） */
  originUrl: string | null
  action: 'add' | 'relocate' | 'current' | 'skip'
  /** 直接选的就是这个仓库（不是在上级文件夹里找到的） */
  direct: boolean
  /** 已添加的课程（relocate / current） */
  course?: { id: string; name: string; localPath: string; upstreamUrl: string | null }
  /** add / relocate：这个文件夹的检查结果（分支、未提交的修改、仓库里的 upstream） */
  plan?: LocalFolderPlan
  /** skip 的原因；detail：git 的原始输出（如要运行的 safe.directory 命令） */
  reason?: string
  detail?: string
}

/** courses.scanFolders 的结果 */
export interface FolderScan {
  items: FolderScanItem[]
  /** 已知的老师组织（已添加课程的课程库所在的组织 + 默认的老师组织）：找到的课程库在这些组织下才像作业库 */
  teacherOwners: string[]
}

/** 作业工作区里的一个终端（terminal.open 的结果） */
export interface TerminalSession {
  id: string
  /** 作业 key（courseId/dir），每个作业一个终端 */
  key: string
  /** 起始文件夹（作业文件夹） */
  cwd: string
  /** shell 的名字，如 zsh */
  shell: string
  /** 最近的输出（重新打开面板时先显示这些） */
  output: string
  /** output 包含到第几块输出（之后的 terminal-output 事件只取 seq 更大的） */
  seq: number
  exited: { code: number | null } | null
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
  /** 其中学生自己的：课程库里也没有的非合并提交（合并进来的老师的提交、合并课程库更新产生的合并提交不算）。界面上「老师还看不到」说的是这些 */
  myUnpushedCommits: number
  behindUpstream: number // 课程库中尚未合并的提交数（以上次 fetch 为准）
  /** 作业库（origin）上本地还没有的提交数（老师推上来的评语等，以上次 fetch 为准）：定时刷新怕打扰你没合并时卡片上提示 */
  behindOrigin: number
  dirtyFiles: number // 未提交修改的文件数
  stashPending: boolean // 有被应用自动暂存、尚未恢复的修改
  /** 这门课的默认截止时间（README 里没写截止时间的作业按它算）；没设没有 */
  defaultDeadline?: CourseDeadlineRule
}

/**
 * 一门课的默认截止时间（课程管理 → 编辑，#48），时间都是北京时间（学校的时间）：
 * days = 作业发布（课程库里第一次出现这个文件夹）那天往后 days 天的 time；weekday = 发布之后（不含）第一个星期 weekday（0 = 周日）的 time
 */
export type CourseDeadlineRule = { kind: 'days'; days: number; time: string } | { kind: 'weekday'; weekday: number; time: string }

export interface SyncResult {
  courseId: string
  ok: boolean
  newCommits: number // 本次合并进来的提交数（课程库和作业库的加在一起）
  /** 其中来自作业库（origin）的提交数（老师直接推到作业库里的评语、你在别的电脑上推送的）；没有时不写 */
  originCommits?: number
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
  /** course = README 里没找到截止时间，按这门课的默认截止时间（defaultRule）算的 */
  deadlineSource: 'ai' | 'regex' | 'manual' | 'course' | null
  /** deadlineSource 为 course 时：这门课的默认截止时间（卡片上说明是按哪条规则算的） */
  defaultRule?: CourseDeadlineRule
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
  /** 手动添加的作业建在作业库里的文件夹（不是课程里的作业）：那个手动作业的 id。标题、说明、截止时间（这一期的）来自它，不提取、不能 AI 检查 */
  manualId?: string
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
  /** 实际花的时间（毫秒）：打开着这份作业、窗口在前台的时间（不要求有操作；熄屏、锁屏时不算） */
  spentMs: number
}

/**
 * AI 检查会发送的一个文件。full = 整个发送；truncated = 太长，只发送前面一部分；binary = 不是文本（图片等），不发送；
 * over = 文件太大或超出总字数上限，不发送；count = 超出文件个数上限，不发送；excluded = 你取消了勾选，不发送
 */
export interface AiCheckFile {
  path: string
  size: number
  send: 'full' | 'truncated' | 'binary' | 'over' | 'count' | 'excluded'
}

/** AI 检查之前：会把哪些内容发给哪个 AI 供应商（不含 Key） */
export interface AiCheckPreview {
  provider: { name: string; host: string; model: string }
  hasKey: boolean
  /** 还没同意过把文件发送给这个供应商（第一次检查、换了供应商或地址时要确认） */
  needsConsent: boolean
  /** 作业要求：课程库里的 README（没有为 null） */
  readme: string | null
  /** 按分额度的先后排（根目录的文件在前，见 aiCheck.ts 的 sendOrder）；会发送的都在里面，不发送的文件很多时只列前面一些 */
  files: AiCheckFile[]
  /** files 里没有列出的文件个数（都不发送） */
  moreFiles: number
  /** 你取消勾选的文件和子文件夹（子文件夹以 / 结尾，见 shared/aiCheckSelect.ts），按作业记着；AI 一键订正也按它发 */
  exclude: string[]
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

/** AI 一键订正参考的检查结果（最近一次 AI 检查的） */
export type AiFixCheck = Pick<AiCheckResult, 'verdict' | 'summary' | 'checklist' | 'suggestions'>

/** AI 列出的一处订正：file 里原样的一段 find（校验时在文件里正好出现一次）→ 改成 replace；AI 不直接改文件，你点「应用」才改 */
export interface AiFixEdit {
  /** 这次订正里的编号 */
  id: string
  file: string
  find: string
  replace: string
  reason: string
  /** find 所在的行里它前面、后面的字（校验时的内容里的，见 shared/aiFix.ts 的 lineContext）：只用来显示整行 */
  before: string
  after: string
}

export interface AiFixResult {
  /** 按发送的文件、在文件里的先后排好 */
  edits: AiFixEdit[]
  /** AI 给了、但校验时去掉的处数（文件不对或不能改、原文找不到或不止一处、和前面的重叠、超出条数） */
  skipped: number
  /** 发送过的文件 */
  files: string[]
  /** 参考了最近一次 AI 检查的结果 */
  usedCheck: boolean
  provider: string
  fixedAt: string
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

/** 「笔记」页的文件夹（这台电脑上的普通文件夹，不上传）。id：文件接口（api.files 等）里代替课程编号，换了文件夹就换一个 */
export interface NotesFolder {
  id: string
  path: string
  /** 文件夹的名字 */
  name: string
  /** 用的是默认的位置（没换过） */
  isDefault: boolean
  /** 文件夹找不到了（移走了、移动硬盘没插）。默认的还没建出来不算，这次运行期间用过、后来不见了的算 */
  missing: boolean
}

/** 复制进文件树的结果（从 Finder 拖进来、粘贴） */
export interface ImportResult {
  /** 复制进来的文件 / 文件夹，每个拖进来的项目一条；和已有的重名时改了名字，renamedFrom 是原来的名字 */
  items: { path: string; type: 'file' | 'dir'; renamedFrom?: string }[]
  /** 没有复制的（符号链接、Finder 的替身、系统文件等），显示用的相对路径，如「资料/快捷方式」 */
  skipped: string[]
  /** 复制进来了、但被 .gitignore 忽略的文件（仓库相对路径）：树里没有改动标记，提交时不会带上 */
  ignored?: string[]
}

/** 文件树里拖动移动时和目标文件夹里已有的重名了怎么办：替换 / 保留两者（改名为「笔记 2.md」）/ 这一项不移动 */
export type MoveChoice = 'replace' | 'keepBoth' | 'skip'

/** 拖动移动时的一个重名：要移动的项目和目标文件夹里已有的同名项目（不区分大小写的磁盘上可能只是大小写不同） */
export interface MoveConflict {
  from: string
  type: 'file' | 'dir'
  existing: string
  existingType: 'file' | 'dir'
  /** 已有的那个是要移动的项目所在的文件夹（或更上级）时不能替换：替换会把要移动的项目也一起拿走 */
  canReplace: boolean
}

/** 文件树里拖动移动的结果 */
export interface MoveResult {
  /** 还没决定怎么办的重名：有的话一项都没有移动，问过之后带上 resolutions 再移动一次 */
  conflicts: MoveConflict[]
  /** 移动了的（按移动的顺序；保留两者的 to 是改过的名字） */
  moved: { from: string; to: string; type: 'file' | 'dir' }[]
  /** 被替换掉的：先放在应用数据目录里，撤销时放回原处，不再能撤销时（挤出撤销历史、退出应用）移到废纸篓 */
  replaced: string[]
  /** 重名时选了「取消」、留在原处的 */
  skipped: string[]
  /** 移到一半出错：出错的那一项和原因；它和排在它后面的（notMoved）都没有移动，前面移动了的照样能撤销 */
  failed: { from: string; error: string } | null
  notMoved: string[]
  /** 撤销历史里的这一步（提示里的「撤销」用 files.undo 撤销它）；什么都没有移动时是 null */
  undoId: string | null
}

/** 文件栏里能撤销 / 重做的操作：移动、删除、重命名、新建、复制进来（从 Finder 拖进来、粘贴）；edit = AI 工具改了已有的文件（换回原来的内容） */
export type FileActionKind = 'move' | 'delete' | 'rename' | 'create' | 'import' | 'edit'

/** 文件栏的撤销 / 重做历史里接下来要撤销（或重做）的那一步 */
export interface FileHistoryStep {
  id: string
  kind: FileActionKind
  /** 这一步的项目（名字，提示「已撤销：移动「笔记.md」」「已重做：删除 3 项」用） */
  names: string[]
  /** 撤销 / 重做时会换位置的（仓库内路径）：编辑器里的内容先记好、等正在进行的保存写完 */
  moving: string[]
  /** 撤销 / 重做时会从文件栏里拿走、先放着的：没保存的先存好（和它一起放着，再撤销 / 重做时回来） */
  holding: string[]
}

/** 撤销 / 重做了一步 */
export interface FileUndoResult {
  kind: FileActionKind
  names: string[]
  /** 换了位置的（from → to，按做的顺序） */
  moves: { from: string; to: string }[]
  /** 放回文件栏里的 */
  restored: string[]
  /** 从文件栏里拿走、先放着的 */
  removed: string[]
  /** 没做成的（那里已经有同名的了、在别的程序里换掉 / 删掉了等）：路径和原因（一句完整的话） */
  failed: { path: string; error: string }[]
}

/** 文件栏里删除（不再问）的结果 */
export interface RemoveResult {
  /** 删掉了的：先放在应用数据目录里，撤销时放回来，不再能撤销时才移到废纸篓 */
  removed: string[]
  /** 删不了的：路径和原因 */
  failed: { path: string; error: string }[]
  /** 撤销历史里的这一步（提示里的「撤销」用 files.undo 撤销它）；一项都没删掉时是 null */
  undoId: string | null
}

/**
 * 作业工作区里打开着的标签（仓库内路径，按标签栏上的顺序）和当前标签。
 * 编辑区分成左右两栏时另外有 groups、focused；paths 照样是两栏合起来的（左边的在前）、active 是焦点那一栏的，旧版本照样能恢复（都放在一栏里）
 */
export interface OpenTabs {
  paths: string[]
  active: string | null
  /** 分成两栏时：左、右两栏各自的标签和当前标签（一个文件只在一栏里打开）；不分栏时没有 */
  groups?: [OpenTabsGroup, OpenTabsGroup]
  /** 分成两栏时焦点在哪一栏：0 = 左边，1 = 右边 */
  focused?: 0 | 1
}

/** 编辑区一栏里的标签（按标签栏上的顺序）和这一栏的当前标签 */
export interface OpenTabsGroup {
  paths: string[]
  active: string | null
}

/**
 * 作业工作区里一个文件读到哪了：在哪种视图里、滚到哪、光标在哪；图片的缩放、视频播到哪。
 * edit = Markdown 编辑器，read = 只读预览（作业说明），code = 代码 / 文本编辑器，image = 图片，media = 视频 / 音频
 */
export interface ReadingPosition {
  view?: 'edit' | 'read' | 'code' | 'image' | 'media'
  /** 滚到的位置、那时内容的总高度（px）：内容变了时按比例换算 */
  top?: number
  height?: number
  /** 那时一共几块（Markdown 的段落、标题等 / 代码的行数）：同一种视图里块数没变才按原来的位置还原 */
  count?: number
  /** Markdown：滚动区顶上是第几块、往下滚进去多少 px（图片、公式晚一点才撑开时照样停在这一块） */
  block?: number
  offset?: number
  /**
   * 光标 / 选区：从头数第几个字。view 是在哪种编辑器里数的：edit 按 Markdown 即时渲染编辑区里的字，code 按代码编辑器（「源码 + 预览」的原文也是）文档里的位置；
   * 两种数法不一样，打开时只放回同一种编辑器里记的（换了 Markdown 编辑模式之后打开的不放）
   */
  caret?: { anchor: number; head: number; view?: 'edit' | 'code' }
  /** 图片：缩放比例（null = 适应窗口）、横向滚到的位置 */
  zoom?: number | null
  left?: number
  /** 视频、音频：播放到第几秒 */
  time?: number
}

/**
 * 二进制文件：git.fileAt / conflicts.versions 对 ≤10MB 的文件附带 data（用于图片对比预览）；files.read 不附带（用 hwfile:// URL 预览）。
 * notUtf8：笔记里不是 UTF-8 编码的文本，也当二进制（见 core/files.ts 的 read）
 */
export type FileContent = { kind: 'text'; content: string } | { kind: 'binary'; size: number; data?: Uint8Array; notUtf8?: true }

export interface ChangedFile {
  path: string
  status: FileGitStatus
  oldPath?: string // renamed 时的原路径
  inAssignment: boolean // 是否位于当前作业文件夹内
  /** 仓库根目录的 .gitignore（忽略规则）有新增或修改：提交面板里和作业的改动放在一起、默认勾选，提交作业时一起提交 */
  ignoreRules?: boolean
}

/** 课程卡片上点开看的：这台电脑上改了还没提交的文件、还没推送的提交（git.localChanges）。列表有条数上限，total 是总数 */
export interface LocalChanges {
  files: LocalChangedFile[]
  totalFiles: number
  /** 我的、还没推送的提交（同 CourseStatus.myUnpushedCommits），新的在前 */
  commits: { sha: string; shortSha: string; subject: string; date: string }[]
  totalCommits: number
  /** 去推送时打开哪个作业（最近一次没推送的提交改到的作业，否则第一个作业）；这门课没有作业文件夹时为 null */
  pushDir: string | null
}

export interface LocalChangedFile {
  path: string
  status: FileGitStatus
  oldPath?: string // renamed 时的原路径
  /** 所在的作业文件夹（课程库里的顶层文件夹，能在作业工作区打开）；不在作业文件夹里为 null */
  dir: string | null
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
  isMine: boolean // 不在课程库历史中、也不是作业库上别人（老师）的提交 = 我的提交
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
  /** 免费 AI（服务器转发，不用 Key，每台电脑每天有次数限制） */
  free: boolean
}

export interface SettingsView {
  git: { source: GitSource; bundledVersion: string | null; systemPath: string | null; systemVersion: string | null }
  /** tokenUnreadable：保存过 Token 但读不出来（常见于安装了新版本后系统不再允许读取），要重新导入或清除；这时 hasToken 为 false */
  github: { hasToken: boolean; tokenUnreadable: boolean; login: string | null; scopes: string[]; tokenSource: 'manual' | 'gh' | null }
  /** verifiedLogin：上次测通 SSH 时 GitHub 认出的用户名（换了密钥就清空）；null = 还没测通 */
  ssh: { mode: SshMode; keyPath: string | null; publicKey: string | null; verifiedLogin: string | null }
  /** AI 识别截止时间：当前实际用的供应商（official = DeepSeek 官方；free = 免费转发，选的供应商没有能用的 Key 时自动用它）；providers 是全部供应商，官方在第一个 */
  deepseek: AiProviderView & { providerId: string; providerName: string; providers: AiProviderView[] }
  /** source：app = 在应用里设置的；git = 没设置时取自电脑上的 git 全局配置（提交时 git 本来就会用它）；null = 都没有 */
  identity: { name: string | null; email: string | null; source: 'app' | 'git' | null }
  /** 新课程默认放在这里；reposRootDefault = 用的是应用自带的位置（没改过） */
  reposRoot: string
  reposRootDefault: boolean
  /** 每隔多少分钟自动刷新一次；0 = 关闭（可选值见 shared/autoRefresh.ts） */
  autoRefreshMinutes: number
  reminders: ReminderSettings
  menuBar: MenuBarSettings
}

/** 备忘录里的一条备忘（存在 userData/memos.json，见 main/core/memos.ts） */
export interface Memo {
  id: string
  title: string
  /** 纯文本，可以换行 */
  content: string
  done: boolean
  createdAt: string
  updatedAt: string
  /** 提醒时间（ISO）；null = 不提醒 */
  remindAt: string | null
  /** 已经按这个提醒时间发过通知（等于 remindAt = 这次的提醒发过了；改了提醒时间就清掉，到点再提醒） */
  remindedFor?: string
  /** 到了 remindedFor 那个时间时这条已经完成了：没发通知，只记下（之后取消完成也不补发） */
  remindSkipped?: boolean
  /** 从旧版本的作业备忘搬过来的：那个作业（`${courseId}/${dir}`），备忘上有「打开作业」 */
  assignmentKey?: string
  /** 什么时候打的勾（ISO；没完成时没有）：已完成的按它排，最近完成的在前。旧版本（0.2.15–0.2.19）不认识，读写时原样留着 */
  doneAt?: string
  /**
   * 加在这条上的图片（文件名，按加的先后）：文件只存在这台电脑上（userData/memo-images/<id>/），不进作业库；
   * 界面用 hwfile://memo/<id>/<文件名> 显示。没有图片时没有这一项。旧版本不认识，读写时原样留着
   */
  images?: string[]
}

/** 新建备忘时填的内容；修改时只传改了的项（另外可以改 done） */
export interface MemoInput {
  title: string
  content: string
  remindAt: string | null
}

/** 「添加图片」选好之后：加好后的这条备忘，和没加上的图片各自的原因（给用户看的一句话） */
export interface MemoImagesResult {
  memo: Memo
  rejected: string[]
}

/** 备忘录的偏好（存在 config.json） */
export interface MemoPrefs {
  /** 打了勾的马上排到最下面、照样看得到（不收进「已完成」）；null = 还没选过（第一次打勾时问） */
  autoSort: boolean | null
}

/** 截止提醒：enabled = 总开关；leadMinutes = 截止前多少分钟提醒（可以选几个，从大到小） */
export interface ReminderSettings {
  enabled: boolean
  leadMinutes: number[]
}

/** 菜单栏和 Dock（只有 macOS）：tray = 菜单栏图标（旁边是 24 小时内截止、还没交的作业数，点开列出最近截止的作业）；dockBadge = Dock 图标上的角标（同一个数） */
export interface MenuBarSettings {
  tray: boolean
  dockBadge: boolean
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

/** 到点了但先不自动刷新的原因：offline = 没联网；unsaved = 编辑器里有没保存的修改；busy = 有课程正在同步、提交；no-window = 没有打开的窗口 */
export type AutoRefreshWait = 'offline' | 'unsaved' | 'busy' | 'no-window'

/** 定时自动刷新（距离上次刷新满设置的间隔就再刷新一次） */
export interface AutoRefreshState {
  /** 间隔（分钟）；0 = 关闭 */
  minutes: number
  /** 下一次自动刷新的大概时间（ISO）；没排上（关闭、电脑睡眠中、测试时没开定时刷新等）时为 null。推迟中（waiting）时是原来该刷新的时间 */
  nextAt: string | null
  /** 到点了但先不刷新（每分钟再看一次，条件好了就刷新）的原因；没推迟时没有 */
  waiting?: AutoRefreshWait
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

/**
 * 一门课里同学们的提交情况（classmates.overview）：课程库的 fork（不含自己的作业库）里，谁在哪个作业文件夹有改动。
 * 只读，数据来自 GitHub 接口（同学自己的作业库，你的 GitHub 账号本来就能看到）
 */
export interface CourseClassmates {
  courseId: string
  /** 查不了的原因（没有 Token、课程库不在 GitHub 上、没有课程库）；null = 可以查 */
  unavailable: string | null
  /** 查不了（或上次查询失败）是因为缺少可用的 GitHub Token、Token 失效（界面给「去设置」） */
  needsToken?: boolean
  /**
   * 班级的同学数（不含自己）：fork 了你一半以上课程的账号，各门课都用这一个数；只有一门课查到过时就是这门课的 fork 数。
   * 还没查到过为 null
   */
  total: number | null
  /** 查不到改动的作业库数（GitHub 说没有权限、仓库是空的） */
  unknown: number
  /** 这次还没查到的作业库数（网络不稳定、被限流停下了）：「已提交」的人数可能偏少，过一会儿会再查 */
  unchecked: number
  /** 作业文件夹 → 在这个文件夹里有改动的同学（GitHub 用户名，只算班级里的） */
  submitted: Record<string, string[]>
  /** 不算在班级里、但在这个文件夹里提交了改动的账号（只 fork 了你个别课程的：助教、别的班、只上这门课的同学）；没有就没有这一项 */
  outside?: Record<string, string[]>
  /** 显示的结果是什么时候查的 */
  checkedAt: string | null
  /** 正在后台查询 */
  checking: boolean
  /** 最近一次查询没有完成的原因（限流、网络、权限）；有 checkedAt 时显示的是那次查到的结果 */
  error: string | null
}

/**
 * 老师的评语（feedback.list）：老师批改后直接推到你作业库（GitHub 上的 origin）里的评语文件（feedback.md、REVIEW.md 等，
 * 或者提交说明里写着评语、批改的文件；见 main/core/feedback.ts）。内容以作业库上的版本为准，不一定已经在这台电脑的文件夹里
 */
export interface TeacherFeedback {
  courseId: string
  courseName: string
  /** 仓库内路径（作业库上的） */
  path: string
  /** 所在的顶层文件夹（一般是作业文件夹）；放在仓库根目录的是 '' */
  dir: string
  /** 这个版本（老师最后一次改了之后作业库上这个文件的 blob；之后你自己的提交、合并改到它不算新的版本）：看过、提示过都按它记，老师改了评语就是新的版本 */
  blob: string
  /** 写评语的老师（提交的作者） */
  author: string
  /** 老师提交这份评语的时间（ISO） */
  date: string
  /** 那次提交的说明（第一行） */
  subject: string
  /** 看过这个版本 */
  seen: boolean
  /** 提示过这个版本（弹窗里列出过；没点查看也算，之后不再弹） */
  notified: boolean
}

/** 评语的内容（feedback.read，作业库上的版本）：text = 文本；binary = 不是文本；large = 太大（超过 5 MB），都到 GitHub 上看。blob：读到的是哪个版本 */
export type TeacherFeedbackContent = { blob: string; size: number } & ({ kind: 'text'; content: string } | { kind: 'binary' } | { kind: 'large' })

/** 某位同学的作业库里一个作业文件夹下的文件（classmates.files，只读） */
export interface ClassmateFolder {
  login: string
  dir: string
  /** 同学的作业库 owner/repo（fork 可能改过名） */
  repo: string
  /** 读的是这个分支（同学作业库的默认分支） */
  branch: string
  /** GitHub 网页上的这个文件夹 */
  webUrl: string
  /** false = 同学的作业库里没有这个文件夹 */
  exists: boolean
  /**
   * 仓库内路径（以 dir/ 开头）。changed = 同学相对课程库新加或改过的文件（其余是课程库里原有的，比如老师给的题目）；
   * 改过的排在前面，各自按路径排序。查不到他改了哪些文件时都是 false
   */
  files: { path: string; size: number; changed: boolean }[]
  /** 文件太多，只列出了一部分 */
  truncated: boolean
  /** 没有列出的依赖 / 缓存文件夹（如 assignment-03/.venv、node_modules、__pycache__；仓库内路径） */
  skipped?: string[]
}

export type AppEvent =
  | { type: 'course-status'; status: CourseStatus }
  | { type: 'courses-changed' }
  | { type: 'assignments-changed' }
  | { type: 'refresh-state'; state: RefreshState }
  | { type: 'auto-refresh-state'; state: AutoRefreshState }
  | { type: 'settings-changed' }
  | { type: 'update-state'; state: UpdateState }
  /** 同学的提交情况查完了（重新取 classmates.overview） */
  | { type: 'classmates-changed' }
  /** 动态壁纸（第三方脚本）拿到了键盘焦点：按键已拦下，界面把焦点还给原来的输入框 */
  | { type: 'wallpaper-focus' }
  /** 点了截止提醒的系统通知：打开这个作业 */
  | { type: 'open-assignment'; courseId: string; dir: string }
  /** 备忘录有变化（新建、修改、删除、发了提醒、搬进了旧版本的作业备忘）：重新取 memos.list */
  | { type: 'memos-changed' }
  /** 点了备忘提醒的系统通知：打开备忘录并定位到这条备忘 */
  | { type: 'open-memo'; id: string }
  /** 手动添加的作业有变化（新建、修改、删除、完成）：重新取 manual.list */
  | { type: 'manual-assignments-changed' }
  /** 老师的评语有变化（获取更新后发现了新的评语、看过了、提示过了）：重新取 feedback.list */
  | { type: 'feedback-changed' }
  /** 屏幕关了（熄屏、锁屏、睡眠）/ 又亮了：作业的实际用时不算中间这段 */
  | { type: 'screen'; on: boolean }
  /** 点了手动添加的作业的截止提醒：打开作业看板 */
  | { type: 'open-board' }
  /** 终端的输出（seq 从 1 开始递增；打开终端时拿到的 output 已经包含序号 ≤ TerminalSession.seq 的块） */
  | { type: 'terminal-output'; id: string; seq: number; data: string }
  /** 终端里的 shell 退出了（code 为 null：被结束或启动失败） */
  | { type: 'terminal-exit'; id: string; code: number | null }
  /**
   * AI 工具（MCP / 命令行 springsense）改了东西：界面上提示一下（不挡操作）。text 如「AI 工具提交了 assignment-08（3 个文件）」；
   * warning = 只做成了一部分（如提交了但没推送上去）；open：提示里「打开」这个作业；
   * important = 提交、删除、只做成一部分的：提示各自一条、不被后面的换掉（窗口看不到时主进程还发了系统通知）；undoMemo：删掉的备忘，提示里可以「撤销」
   */
  | {
      type: 'agent-activity'
      text: string
      tone: 'success' | 'warning'
      open?: { courseId: string; dir: string }
      important?: boolean
      undoMemo?: string
    }
