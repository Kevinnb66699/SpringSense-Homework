// springsense 命令行：中文的输出给人看，--json 给程序读。退出码：0 = 成功，1 = 出错，2 = 用法不对。
// 每个命令就是一个操作（shared/agentTools.ts），交给 call（连应用）
import {
  AgentError,
  type AgentAssignment,
  type AgentAssignmentDetail,
  type AgentCourse,
  type AgentFileContent,
  type AgentFileList,
  type AgentManual,
  type AgentMemo,
  type AgentRefreshResult,
  type AgentSubmitResult,
  type AgentWriteResult
} from '@shared/agent'
import { AGENT_LIST_MAX, AGENT_READ_MAX } from '@shared/agentTools'

export interface CliIo {
  stdout(text: string): void
  stderr(text: string): void
  /** 管道传进来的内容（write 没给 --file 时）；stdin 是终端时为 null，是 /dev/null、关着的时候是空的 */
  readStdin(): Promise<Buffer | null>
  readFile(path: string): Buffer
  now(): Date
}

export type Call = (op: string, args: Record<string, unknown>) => Promise<unknown>

/** 用法不对（退出码 2） */
class UsageError extends Error {}

export const HELP = `springsense —— 在终端里（或让 AI 工具）使用 SpringSense Homework

用法：springsense <命令> [参数] [--json]

查看
  courses                          列出课程
  assignments [--course CSF] [--all]
                                   列出进行中的作业（--all 连历史作业一起）
  show <作业>                      作业说明、截止时间和提交状态
  files <作业>                     作业文件夹里的文件
  read <作业> <路径>               输出一个文本文件的内容

修改作业文件（只能在这个作业的文件夹里；在应用的文件栏里按 ⌘Z 可以撤销）
  write <作业> <路径> [--file 本地文件]
                                   写文件（内容来自 --file，或者从管道传入；要写空文件用 --file /dev/null）
  delete <作业> <路径>             删除文件或文件夹

刷新和提交
  refresh                          和顶栏的「刷新」一样：拉取老师的新作业
  submit <作业> [-m 提交说明]      提交并推送到你的 GitHub 作业库（马上推送，不再确认）

备忘录
  memos                            列出备忘
  memos add <标题> [--content 内容] [--remind "2026-11-20 20:00"]
  memos edit <id> [--title 标题] [--content 内容] [--remind 时间 | --no-remind]
  memos done <id> [--undo]
  memos delete <id>

手动添加的作业
  manual                           列出
  manual add <名称> [--note 说明] [--course CSF] (--deadline "2026-11-20 21:00" | --weekly 1,3 --time 21:00) [--folder 文件夹]
  manual edit <id> [--title …] [--note …] [--course CSF|none] [--deadline … | --weekly … --time …] [--folder …]
  manual done <id> [--cycle 期] [--undo]
  manual delete <id>

其他
  mcp                              启动 MCP 服务（给 Claude Code、Cursor、Codex 等 AI 工具用，stdio）
  version                          应用的版本（--version 也行）
  help                             显示这段说明（<命令> --help 也是）

<作业> 写成「课程代号/文件夹」，如 CSF/assignment-6（用 assignments 查看）；文件夹名只有一个时也可以只写文件夹名。
<id> 可以只写开头几个字。时间不带时区时按这台电脑的时间。
应用没打开时会在后台打开它。
`

// ---------------- 参数 ----------------

/** 每个命令认的选项：值 = 要不要带参数 */
const FLAGS: Record<string, Record<string, boolean>> = {
  assignments: { course: true, all: false },
  write: { file: true },
  submit: { message: true },
  'memos add': { content: true, remind: true },
  'memos edit': { title: true, content: true, remind: true, 'no-remind': false },
  'memos done': { undo: false },
  'manual add': { note: true, course: true, deadline: true, weekly: true, time: true, folder: true },
  'manual edit': { title: true, note: true, course: true, deadline: true, weekly: true, time: true, folder: true },
  'manual done': { cycle: true, undo: false }
}
const SHORT: Record<string, string> = { m: 'message' }

interface Parsed {
  pos: string[]
  flags: Record<string, string | true>
  json: boolean
}

function parse(cmd: string, args: string[]): Parsed {
  const known = FLAGS[cmd] ?? {}
  const out: Parsed = { pos: [], flags: {}, json: false }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      out.pos.push(...args.slice(i + 1))
      break
    }
    if (a === '--json') {
      out.json = true
      continue
    }
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a) ?? (/^-([a-z])$/.exec(a) ? ['', SHORT[a.slice(1)] ?? a.slice(1)] : null)
    if (!m) {
      out.pos.push(a)
      continue
    }
    const name = m[1]
    if (!Object.hasOwn(known, name)) throw new UsageError(`「${cmd}」不认识选项 ${a}（springsense ${cmd.split(' ')[0]} --help 看用法）`)
    if (!known[name]) {
      if (m[2] !== undefined) throw new UsageError(`选项 --${name} 不带值`)
      out.flags[name] = true
    } else if (m[2] !== undefined) out.flags[name] = m[2]
    else {
      if (i + 1 >= args.length) throw new UsageError(`选项 --${name} 后面要写值`)
      out.flags[name] = args[++i]
    }
  }
  return out
}

const flag = (p: Parsed, name: string): string | undefined => (typeof p.flags[name] === 'string' ? (p.flags[name] as string) : undefined)

function positional(p: Parsed, names: string[], usage: string): string[] {
  if (p.pos.length !== names.length) throw new UsageError(`用法：springsense ${usage}`)
  return p.pos
}

const WEEKDAY: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

/** 「1,3」「一,三」「周一、周三」「mon,wed」→ [1, 3] */
export function parseWeekdays(s: string): number[] {
  const days = s
    .split(/[,，、\s]+/)
    .filter(Boolean)
    .map((d) => {
      const k = d.replace(/^(周|星期|礼拜)/, '').toLowerCase()
      if (/^[0-6]$/.test(k)) return Number(k)
      if (k === '7') return 0
      const v = WEEKDAY[k.slice(0, 3)] ?? WEEKDAY[k]
      if (v === undefined) throw new UsageError(`不认识的星期「${d}」：写成 1,3 或者 一,三（0 或 日 = 周日）`)
      return v
    })
  if (!days.length) throw new UsageError('--weekly 要写星期几，如 1,3')
  return [...new Set(days)].sort((a, b) => a - b)
}

/** 手动作业的选项 → 操作的参数；修改时 --course none 是不属于任何课（""） */
function manualArgs(p: Parsed, edit: boolean): Record<string, unknown> {
  const a: Record<string, unknown> = {}
  const title = flag(p, 'title')
  if (title !== undefined) a.title = title
  const note = flag(p, 'note')
  if (note !== undefined) a.note = note
  const course = flag(p, 'course')
  const none = course === 'none' || course === ''
  if (course !== undefined && (edit || !none)) a.course = none ? '' : course
  const deadline = flag(p, 'deadline')
  if (deadline !== undefined) a.deadline = deadline
  const weekly = flag(p, 'weekly')
  if (weekly !== undefined) a.weekdays = parseWeekdays(weekly)
  const time = flag(p, 'time')
  if (time !== undefined) a.time = time
  const folder = flag(p, 'folder')
  if (folder !== undefined) a.folder = folder
  return a
}

/** UTF-8 文本；不是的（图片等）不收 */
function utf8(buf: Buffer, what: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '')
  } catch {
    throw new AgentError('invalid_args', `${what}不是 UTF-8 文本，只能写文本文件`)
  }
}

// ---------------- 输出 ----------------

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const pad = (n: number): string => String(n).padStart(2, '0')

/** 2026-11-20 周五 21:00（这台电脑的时间） */
export function when(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 还有 2 天 / 还有 3 小时 / 已截止 1 天 */
function countdown(iso: string, now: Date): string {
  const ms = Date.parse(iso) - now.getTime()
  const abs = Math.abs(ms)
  const text = abs >= 86_400_000 ? `${Math.floor(abs / 86_400_000)} 天` : abs >= 3_600_000 ? `${Math.floor(abs / 3_600_000)} 小时` : `${Math.max(1, Math.floor(abs / 60_000))} 分钟`
  return ms >= 0 ? `还有 ${text}` : `已截止 ${text}`
}

const STATUS: Record<AgentAssignment['status'], string> = {
  not_submitted: '未提交',
  editing: '编辑中',
  submitted: '已提交',
  modified_after_submit: '已提交，之后又改了',
  unpushed: '提交了还没推送'
}
const STATE: Record<AgentCourse['state'], string> = { ok: '正常', busy: '同步中', conflict: '有冲突', error: '出错', not_cloned: '还没下载' }
const GIT: Record<string, string> = { modified: '已修改', added: '新文件', untracked: '新文件', deleted: '已删除', renamed: '改了名', conflicted: '冲突' }
const CYCLE: Record<string, string> = { current: '这一期', overdue: '已截止', done: '已完成', missed: '没完成' }

function size(n: number | null): string {
  if (n === null) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function assignmentLine(a: AgentAssignment, now: Date): string {
  const deadline = a.deadline ? `截止 ${when(a.deadline)}（${countdown(a.deadline, now)}）` : '没有截止时间'
  const changes = a.unsubmittedChanges ? `，${a.unsubmittedChanges} 个文件没提交` : ''
  return `${a.name}  ${a.title}\n    ${deadline} · ${STATUS[a.status]}${changes}${a.category === 'history' ? ' · 历史作业' : ''}${a.manual ? ' · 自己添加的' : ''}`
}

const memoLine = (m: AgentMemo): string =>
  `${m.done ? '[x]' : '[ ]'} ${m.title}  (id ${m.id.slice(0, 8)})${m.remindAt ? `  提醒 ${when(m.remindAt)}` : ''}${m.content ? `\n    ${m.content.split('\n').join('\n    ')}` : ''}`

function manualLine(m: AgentManual): string {
  const head = `${m.title}${m.course ? `（${m.course}）` : ''}  (id ${m.id.slice(0, 10)})  ${m.scheduleText}${m.folder ? ` · 文件夹 ${m.folder}` : ''}`
  const cycles = m.cycles.map((c) => `    ${CYCLE[c.state] ?? c.state}  截止 ${when(c.deadline)}  (期 ${c.cycle})`)
  return [head, ...cycles].join('\n')
}

// ---------------- 命令 ----------------

interface Done {
  /** 给人看的输出（--json 时不用） */
  text: string
  /** 没完全做成（提交了没推送上去等）：退出码 1 */
  partial?: boolean
}

type Command = (p: Parsed, call: Call, io: CliIo) => Promise<{ result: unknown; done: Done }>

const COMMANDS: Record<string, Command> = {
  async courses(p, call) {
    positional(p, [], 'courses')
    const list = (await call('list_courses', {})) as AgentCourse[]
    const lines = list.map((c) => {
      const extra = [c.uncommittedFiles ? `${c.uncommittedFiles} 个文件没提交` : '', c.unpushedCommits ? `${c.unpushedCommits} 个提交没推送` : ''].filter(Boolean)
      return `${c.code}  ${c.name}  ${c.repo}  ${STATE[c.state]}${c.stateMessage ? `：${c.stateMessage}` : ''}${extra.length ? ` · ${extra.join(' · ')}` : ''}\n    ${c.localPath}`
    })
    return { result: list, done: { text: lines.join('\n') || '还没有课程：请先在应用的「课程管理」里添加' } }
  },

  async assignments(p, call, io) {
    positional(p, [], 'assignments [--course CSF] [--all]')
    const list = (await call('list_assignments', { ...(flag(p, 'course') ? { course: flag(p, 'course') } : {}), ...(p.flags.all ? { include_history: true } : {}) })) as AgentAssignment[]
    const now = io.now()
    return { result: list, done: { text: list.map((a) => assignmentLine(a, now)).join('\n') || (p.flags.all ? '没有作业' : '没有进行中的作业（--all 看历史作业）') } }
  },

  async show(p, call, io) {
    const [assignment] = positional(p, ['作业'], 'show <作业>')
    const a = (await call('get_assignment', { assignment })) as AgentAssignmentDetail
    const lines = [assignmentLine(a, io.now()), `    文件夹 ${a.localFolder}`]
    if (a.requirements.length) lines.push('', '提交要求：', ...a.requirements.map((r) => `  - ${r}`))
    if (a.readme) lines.push('', `作业说明${a.readmePath ? `（${a.readmePath}）` : ''}：`, '', a.readme.trimEnd())
    return { result: a, done: { text: lines.join('\n') } }
  },

  async files(p, call) {
    const [assignment] = positional(p, ['作业'], 'files <作业>')
    const r = (await call('list_files', { assignment, limit: AGENT_LIST_MAX })) as AgentFileList
    const lines = r.files.map((f) => `${f.path}  ${size(f.size)}${f.gitStatus ? `  ${GIT[f.gitStatus] ?? f.gitStatus}` : ''}`)
    if (r.truncated) lines.push(`……文件太多，只列了前 ${r.files.length} 个（一共 ${r.total} 个）`)
    return { result: r, done: { text: lines.join('\n') || `${r.assignment} 里还没有文件` } }
  },

  async read(p, call, io) {
    const [assignment, path] = positional(p, ['作业', '路径'], 'read <作业> <路径>')
    // 一次读 1 MB（输出可以接 head、sed 看一部分；MCP 默认一次读得少，见 AGENT_READ_DEFAULT）
    const r = (await call('read_file', { assignment, path, max_bytes: AGENT_READ_MAX })) as AgentFileContent
    if (r.kind === 'binary') {
      io.stderr(`「${r.path}」是二进制文件（${size(r.size)}），没有输出内容\n`)
      return { result: r, done: { text: '' } }
    }
    if (r.truncated && !p.json) io.stderr(`（文件有 ${size(r.size)}，只输出了前 1 MB）\n`)
    // 原样输出，不加换行
    return { result: r, done: { text: r.content } }
  },

  async write(p, call, io) {
    const [assignment, path] = positional(p, ['作业', '路径'], 'write <作业> <路径> [--file 本地文件]')
    const file = flag(p, 'file')
    let content: string
    if (file !== undefined) {
      let buf: Buffer
      try {
        buf = io.readFile(file)
      } catch (err) {
        throw new AgentError('invalid_args', `读不了 ${file}：${(err as Error).message}`)
      }
      content = utf8(buf, file)
    } else {
      const buf = await io.readStdin()
      // 什么都没传进来（stdin 是 /dev/null、关着：AI 工具忘了接管道）不当成「写成空文件」，不然会把学生的文件清空
      if (!buf?.length)
        throw new UsageError('要写的内容：用 --file 指定一个文件，或者从管道传进来（如 cat answer.md | springsense write …）；要写空文件用 --file /dev/null')
      content = utf8(buf, '传进来的内容')
    }
    const r = (await call('write_file', { assignment, path, content })) as AgentWriteResult
    return { result: r, done: { text: `已${r.created ? '新建' : '修改'} ${r.path}（${r.assignment}，${size(r.bytes)}）。在应用的文件栏里按 ⌘Z 可以撤销` } }
  },

  async delete(p, call) {
    const [assignment, path] = positional(p, ['作业', '路径'], 'delete <作业> <路径>')
    const r = (await call('delete_file', { assignment, path })) as { assignment: string; path: string }
    return { result: r, done: { text: `已删除 ${r.path}（${r.assignment}）。在应用的文件栏里按 ⌘Z 可以撤销` } }
  },

  async refresh(p, call) {
    positional(p, [], 'refresh')
    const r = (await call('refresh_courses', {})) as AgentRefreshResult
    const merged = (c: AgentRefreshResult['courses'][number]): string =>
      c.heldBack ? (c.newCommits ? `合并了 ${c.newCommits} 个新提交，还有老师的更新没合并` : '只下载了老师的更新，还没合并') : c.newCommits ? `合并了 ${c.newCommits} 个新提交` : '没有新内容'
    const lines = r.courses.map(
      (c) => `${c.course}  ${c.ok ? merged(c) : c.conflict ? '有冲突，请在应用里解决' : `失败：${c.error ?? '出错了'}`}${c.notice ? `（${c.notice}）` : ''}`
    )
    lines.push(r.newAssignments.length ? `新作业：${r.newAssignments.join('、')}` : '没有新作业')
    if (r.note) lines.push(r.note)
    return { result: r, done: { text: lines.join('\n'), partial: r.courses.some((c) => !c.ok) } }
  },

  async submit(p, call) {
    const [assignment] = positional(p, ['作业'], 'submit <作业> [-m 提交说明]')
    const message = flag(p, 'message')
    const r = (await call('submit_assignment', { assignment, ...(message !== undefined ? { message } : {}) })) as AgentSubmitResult
    const head = r.retriedPush ? `${r.assignment} 上次没推送上去的提交` : `${r.assignment}（${r.files.length} 个文件）：${r.message}`
    const text = r.retriedPush
      ? r.pushed
        ? `已推送 ${head}`
        : r.conflict
          ? `${head}还是没推送上去：合并作业库时有冲突，请在应用里解决后再推送`
          : `${head}还是没推送上去：${r.pushError ?? '推送失败'}。可以稍后再运行一次 submit`
      : r.pushed
      ? `已提交并推送 ${head}`
      : r.conflict
        ? `已提交 ${head}，但推送前合并作业库时有冲突：请在应用里解决后再推送`
        : `已提交 ${head}，但还没推送上去：${r.pushError ?? '推送失败'}。再运行一次 submit（或者在应用里）重试推送`
    return { result: r, done: { text: r.notice ? `${text}\n${r.notice}` : text, partial: !r.pushed } }
  },

  async version(p, call) {
    positional(p, [], 'version')
    const r = (await call('ping', {})) as { app: string; version: string; protocol: number }
    return { result: r, done: { text: `${r.app} ${r.version}` } }
  }
}

const MEMOS: Record<string, Command> = {
  async list(p, call) {
    positional(p, [], 'memos')
    const list = (await call('list_memos', {})) as AgentMemo[]
    return { result: list, done: { text: list.map(memoLine).join('\n') || '还没有备忘' } }
  },
  async add(p, call) {
    const [title] = positional(p, ['标题'], 'memos add <标题> [--content 内容] [--remind 时间]')
    const args: Record<string, unknown> = { title }
    if (flag(p, 'content') !== undefined) args.content = flag(p, 'content')
    if (flag(p, 'remind') !== undefined) args.remind_at = flag(p, 'remind')
    const m = (await call('add_memo', args)) as AgentMemo
    return { result: m, done: { text: `已添加备忘「${m.title}」(id ${m.id.slice(0, 8)})` } }
  },
  async edit(p, call) {
    const [id] = positional(p, ['id'], 'memos edit <id> [--title 标题] [--content 内容] [--remind 时间 | --no-remind]')
    const args: Record<string, unknown> = { id }
    if (flag(p, 'title') !== undefined) args.title = flag(p, 'title')
    if (flag(p, 'content') !== undefined) args.content = flag(p, 'content')
    if (p.flags['no-remind'] && flag(p, 'remind') !== undefined) throw new UsageError('--remind 和 --no-remind 只能选一个')
    if (p.flags['no-remind']) args.remind_at = ''
    else if (flag(p, 'remind') !== undefined) args.remind_at = flag(p, 'remind')
    if (Object.keys(args).length === 1) throw new UsageError('要改什么：--title、--content、--remind 或 --no-remind')
    const m = (await call('update_memo', args)) as AgentMemo
    return { result: m, done: { text: `已修改备忘「${m.title}」` } }
  },
  async done(p, call) {
    const [id] = positional(p, ['id'], 'memos done <id> [--undo]')
    const m = (await call('set_memo_done', { id, done: !p.flags.undo })) as AgentMemo
    return { result: m, done: { text: m.done ? `已完成「${m.title}」` : `「${m.title}」改回了没完成` } }
  },
  async delete(p, call) {
    const [id] = positional(p, ['id'], 'memos delete <id>')
    const r = await call('delete_memo', { id })
    return { result: r, done: { text: '已删除这条备忘' } }
  }
}

const MANUAL: Record<string, Command> = {
  async list(p, call) {
    positional(p, [], 'manual')
    const list = (await call('list_manual_assignments', {})) as AgentManual[]
    return { result: list, done: { text: list.map(manualLine).join('\n') || '还没有手动添加的作业' } }
  },
  async add(p, call) {
    const [title] = positional(p, ['名称'], 'manual add <名称> (--deadline 时间 | --weekly 1,3 --time 21:00) [--note 说明] [--course CSF] [--folder 文件夹]')
    if (flag(p, 'title') !== undefined) throw new UsageError('名称直接写在 add 后面')
    const m = (await call('add_manual_assignment', { ...manualArgs(p, false), title })) as AgentManual
    return { result: m, done: { text: `已添加作业「${m.title}」（${m.scheduleText}）(id ${m.id.slice(0, 10)})` } }
  },
  async edit(p, call) {
    const [id] = positional(p, ['id'], 'manual edit <id> [--title …] [--note …] [--course CSF|none] [--deadline … | --weekly … --time …] [--folder …]')
    const args = manualArgs(p, true)
    if (!Object.keys(args).length) throw new UsageError('要改什么：--title、--note、--course、--deadline、--weekly + --time 或 --folder')
    const m = (await call('update_manual_assignment', { ...args, id })) as AgentManual
    return { result: m, done: { text: `已修改作业「${m.title}」（${m.scheduleText}）` } }
  },
  async done(p, call) {
    const [id] = positional(p, ['id'], 'manual done <id> [--cycle 期] [--undo]')
    const m = (await call('set_manual_assignment_done', { id, done: !p.flags.undo, ...(flag(p, 'cycle') ? { cycle: flag(p, 'cycle') } : {}) })) as AgentManual
    return { result: m, done: { text: p.flags.undo ? `「${m.title}」改回了没完成` : `已完成「${m.title}」` } }
  },
  async delete(p, call) {
    const [id] = positional(p, ['id'], 'manual delete <id>')
    const r = await call('delete_manual_assignment', { id })
    return { result: r, done: { text: '已删除这个作业' } }
  }
}

/** 运行一个命令，返回退出码 */
export async function runCli(argv: string[], call: Call, io: CliIo): Promise<number> {
  const json = argv.includes('--json')
  // --json 写在命令前面也行（springsense --json courses）
  let lead = 0
  while (argv[lead] === '--json') lead++
  const [cmd, ...rest] = argv.slice(lead)
  if (!cmd) {
    io.stderr(HELP)
    return 2
  }
  // springsense <命令> --help / -h（AI 工具常这样查用法；-- 后面的是参数本身，不算）
  const end = argv.indexOf('--')
  if (cmd === 'help' || (end < 0 ? argv : argv.slice(0, end)).some((a) => a === '--help' || a === '-h')) {
    io.stdout(HELP)
    return 0
  }
  try {
    // 只认自己写的命令（不是 constructor、toString 这些对象原型上的名字）
    // --version 就是 version
    let command: Command | undefined = cmd === '--version' ? COMMANDS.version : Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : undefined
    let key = cmd
    let args = rest
    if (cmd === 'memos' || cmd === 'manual') {
      const group = cmd === 'memos' ? MEMOS : MANUAL
      const sub = rest[0] && !rest[0].startsWith('-') ? rest[0] : 'list'
      command = Object.hasOwn(group, sub) ? group[sub] : undefined
      if (!command) throw new UsageError(`「${cmd}」没有「${sub}」，能用的是：${Object.keys(group).join('、')}`)
      key = `${cmd} ${sub}`
      args = rest[0] === sub ? rest.slice(1) : rest
    }
    if (!command) throw new UsageError(`不认识的命令「${cmd}」（springsense help 看能用的命令）`)
    const p = parse(key, args)
    if (lead) p.json = true
    const { result, done } = await command(p, call, io)
    if (p.json) io.stdout(JSON.stringify(result, null, 2) + '\n')
    else if (done.text) io.stdout(cmd === 'read' ? done.text : done.text + '\n')
    return done.partial ? 1 : 0
  } catch (err) {
    const usage = err instanceof UsageError || (err instanceof AgentError && err.code === 'invalid_args')
    const message = err instanceof Error ? err.message : String(err)
    if (json) io.stderr(JSON.stringify({ error: { code: err instanceof AgentError ? err.code : usage ? 'usage' : 'internal', message } }) + '\n')
    else io.stderr(`springsense：${message}\n`)
    return usage ? 2 : 1
  }
}
