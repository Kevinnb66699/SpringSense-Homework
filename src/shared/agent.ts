// AI 工具接入（MCP / 命令行 springsense）：应用（主进程，见 main/core/agentServer.ts、agentOps.ts）和命令行工具（src/agent，单独打包成 out/main/agent.cjs）共用的协议和结果的格式。
// 两边只通过本机的 Unix domain socket（Windows 上是命名管道）通信，一行一个 JSON：
//   请求 {"v":1,"id":1,"op":"list_assignments","args":{...}}
//   回复 {"v":1,"id":1,"ok":true,"result":...} / {"v":1,"id":1,"ok":false,"error":{"code":"not_found","message":"…"}}
// op 就是 MCP 的工具名（见 agentTools.ts），应用只认那张表里的；不经过界面用的通用 'api' 通道，也拿不到 Token、Key。

/** 协议版本：两边不一样时报 version（命令行工具是应用每次启动时复制出来的，一般不会不一样） */
export const AGENT_PROTOCOL = 1

/** 一行最长多少字节（写文件最多 2 MB 的内容，JSON 转义后可能变长） */
export const AGENT_MAX_LINE = 16 * 1024 * 1024

/**
 * 出错的种类（message 是给学生 / AI 看的中文说明）：
 * bad_request = 请求的格式不对；version = 协议版本不一样；unknown_op = 不认识的操作；invalid_args = 参数不对；
 * not_found = 找不到作业、文件、备忘…；ambiguous = 说的不止一个；unsaved = 应用的编辑器里有没保存的修改；
 * not_running = 应用没在运行（命令行工具这边）；failed = 做不了（原因在 message 里）；internal = 应用内部出错
 */
export type AgentErrorCode = 'bad_request' | 'version' | 'unknown_op' | 'invalid_args' | 'not_found' | 'ambiguous' | 'unsaved' | 'not_running' | 'failed' | 'internal'

export class AgentError extends Error {
  constructor(
    public readonly code: AgentErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'AgentError'
  }
}

export interface AgentRequest {
  v: number
  id: number | string
  op: string
  args?: Record<string, unknown>
}

export type AgentResponse =
  | { v: number; id: number | string | null; ok: true; result: unknown }
  | { v: number; id: number | string | null; ok: false; error: { code: AgentErrorCode; message: string } }

/** 应用每次启动时写在 userData/agent/agent.json 里：命令行工具从这里找到 socket 和怎么在后台打开应用 */
export interface AgentEndpoint {
  v: number
  /** socket 的路径（Windows 上是命名管道） */
  socket: string
  /** macOS 上打包好的应用（…/SpringSense Homework.app）：没在运行时用 open -g -a 在后台打开；开发运行时为 null */
  app: string | null
  /** 别的系统上打包好的应用的可执行文件（没在运行时直接启动它）；macOS、开发运行时为 null */
  exec: string | null
  version: string
}

/** 没在运行时，命令行工具在后台打开应用加的参数：窗口先不显示、不抢焦点（点 Dock 图标再显示） */
export const AGENT_BACKGROUND_ARG = '--ss-background'

// ---------------- 结果的格式 ----------------

export interface AgentCourse {
  /** 课程代号（作业库名去掉年份，如 CSF；两门课代号一样时是作业库名，如 2026-CSF）：说作业时用「CSF/assignment-6」 */
  code: string
  id: string
  name: string
  /** GitHub 上的作业库 owner/repo */
  repo: string
  /** 这台电脑上的文件夹 */
  localPath: string
  /** ok / busy（正在同步、提交）/ conflict（有没解决的冲突）/ error / not_cloned（还没下载） */
  state: 'ok' | 'busy' | 'conflict' | 'error' | 'not_cloned'
  /** state 为 error / busy 时的说明 */
  stateMessage?: string
  uncommittedFiles: number
  unpushedCommits: number
}

export interface AgentAssignment {
  /** 别的操作里说这个作业用它，如 CSF/assignment-6 */
  name: string
  /** 唯一的 id（`${courseId}/${folder}`），同名时用它 */
  id: string
  course: string
  courseName: string
  folder: string
  title: string
  /** ISO 8601（带时区）；没有截止时间为 null */
  deadline: string | null
  /** readme = 作业说明里写的（AI / 规则识别）；course = 这门课的默认截止时间；manual = 学生自己设的；null = 没有 */
  deadlineSource: 'readme' | 'course' | 'manual' | null
  /** ongoing = 进行中；history = 历史作业（已提交或归档） */
  category: 'ongoing' | 'history'
  /** not_submitted / editing（没交过、有改动）/ submitted / modified_after_submit（交过、之后又改了）/ unpushed（提交了还没推送上去） */
  status: 'not_submitted' | 'editing' | 'submitted' | 'modified_after_submit' | 'unpushed'
  /** 推送到作业库过（老师看得到） */
  submitted: boolean
  lastSubmittedAt: string | null
  /** 这个文件夹里还没提交的改动（文件数） */
  unsubmittedChanges: number
  hidden: boolean
  /** 学生自己添加的作业（「添加作业」）的文件夹 */
  manual: boolean
}

export interface AgentAssignmentDetail extends AgentAssignment {
  summary: string | null
  requirements: string[]
  /** 作业说明：课程库里老师写的 README（最多 12000 字，多的截掉、readmeTruncated）；手动添加的作业是它的说明；没有为 null */
  readme: string | null
  /** readme 截掉了后面的：用 read_file 读 readmePath 看全文 */
  readmeTruncated: boolean
  /** README 相对作业文件夹的路径（read_file 用它） */
  readmePath: string | null
  localFolder: string
}

export interface AgentFile {
  /** 相对作业文件夹 */
  path: string
  size: number | null
  /** 没有改动时没有 */
  gitStatus?: 'modified' | 'added' | 'deleted' | 'untracked' | 'conflicted' | 'renamed'
}

export interface AgentFileList {
  assignment: string
  /** 这一页（从 offset 开始最多 limit 个） */
  files: AgentFile[]
  /** 一共多少个文件 */
  total: number
  /** 后面还有：从 nextOffset 接着列 */
  truncated: boolean
  nextOffset?: number
}

/**
 * 文本文件的一段：从第 offset 个字节开始（不在一个字的中间），size 是整个文件的字节数；
 * truncated = 后面还有，从 nextOffset 接着读
 */
export type AgentFileContent =
  | { assignment: string; path: string; kind: 'text'; content: string; size: number; offset: number; truncated: boolean; nextOffset?: number }
  | { assignment: string; path: string; kind: 'binary'; size: number }

export interface AgentWriteResult {
  assignment: string
  path: string
  /** true = 新建的，false = 改了已有的 */
  created: boolean
  bytes: number
}

export interface AgentDeleteResult {
  assignment: string
  path: string
}

export interface AgentRefreshResult {
  /** heldBack：老师的更新下载了、还没合并（编辑器里有没保存的修改等） */
  courses: { course: string; ok: boolean; newCommits: number; conflict: boolean; heldBack?: boolean; error?: string; notice?: string }[]
  /** 这次刷新后新出现的作业（name） */
  newAssignments: string[]
  /** 有 heldBack 的课程时说为什么、学生要做什么 */
  note?: string
}

export interface AgentSubmitResult {
  assignment: string
  /** 文件夹里没有新的改动、只是把上次没推送上去的提交再推一次（files 是空的） */
  retriedPush?: boolean
  /** 提交了的文件（仓库内路径） */
  files: string[]
  message: string
  committed: boolean
  commit: string | null
  pushed: boolean
  pushError?: string
  /** 推送前合并作业库上别的提交时有冲突：要在应用里解决 */
  conflict: boolean
  notice?: string
}

export interface AgentMemo {
  id: string
  title: string
  content: string
  done: boolean
  remindAt: string | null
  createdAt: string
  updatedAt: string
  images: number
}

export interface AgentManualCycle {
  /** 这一期的标识（完成 / 撤销时用） */
  cycle: string
  deadline: string
  /** current = 这一期；overdue = 上一期过了截止时间还没完成；done = 完成了；missed = 更早的、没完成 */
  state: 'current' | 'overdue' | 'done' | 'missed'
}

export interface AgentManual {
  id: string
  title: string
  note: string
  /** 属于哪门课（课程代号）；null = 不属于任何课 */
  course: string | null
  schedule: { kind: 'once'; deadline: string } | { kind: 'weekly'; weekdays: number[]; time: string; timeZone: string | null }
  /** 如「每周一、周三 21:00」 */
  scheduleText: string
  /** 作业库里的文件夹（建好了的，name 同 list_assignments）；没有为 null */
  folder: string | null
  /** 看板上现在的卡片：进行中的在前，后面是最近几期历史 */
  cycles: AgentManualCycle[]
}

// ---------------- 设置页「AI 工具接入」 ----------------

export type AgentToolId = 'claude' | 'cursor' | 'codex'

/** added = 已添加；outdated = 添加过，但指向的不是现在的命令（重新添加就好）；missing = 没添加；error = 配置文件读不出来（detail 里说原因） */
export type AgentToolStatus = 'added' | 'outdated' | 'missing' | 'error'

export interface AgentToolState {
  status: AgentToolStatus
  /** 配置文件的位置，或者 error 的原因 */
  detail: string
}

export interface AgentSetupState {
  /** 命令行工具（userData/agent/springsense）已经放好了 */
  ready: boolean
  /** 不用 PATH 也能用的完整命令 */
  command: string
  cli: {
    /** 这个系统上能放进 PATH（macOS、Linux） */
    supported: boolean
    /** 已经放在了哪（PATH 里的 springsense）；没放为 null */
    installed: string | null
    /** 点「安装」会放到哪个文件夹；没有能直接写的 PATH 文件夹时为 null（见 adminDir） */
    target: string | null
    /** 要管理员密码才能放的文件夹（/usr/local/bin）；target 有值时为 null */
    adminDir: string | null
  }
  tools: Record<AgentToolId, AgentToolState>
  /** 找到的 Claude Code 命令行（claude）；没找到为 null，界面上给要在终端里运行的命令 */
  claudeCli: string | null
  /** 在终端里添加到 Claude Code 的命令 */
  claudeCommand: string
  /** 在终端里从 Claude Code 移除的命令 */
  claudeRemoveCommand: string
  /** 别的支持 MCP 的工具用的通用配置（JSON） */
  mcpJson: string
}
