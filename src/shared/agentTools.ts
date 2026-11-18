// AI 工具能调用的操作（MCP 的工具，也是应用 socket 上认的 op）：名字、给 AI 看的说明（英文，带界面上的中文名）、参数的 JSON Schema。
// 应用只做这张表里的（allowlist），参数先按同一份 schema 检查（validateArgs），各操作再查自己的（路径在不在作业文件夹里等）。
import { AgentError } from './agent'

// 每个参数只有一种类型（不写 ["string", "null"]：有的 AI 工具的客户端认不了，会当成只能是文字），「清掉」用空字符串
export type JsonSchema = {
  type?: 'object' | 'string' | 'boolean' | 'integer' | 'array'
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  items?: JsonSchema
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  pattern?: string
  default?: unknown
}

export interface AgentTool {
  name: string
  description: string
  inputSchema: JsonSchema & { type: 'object'; properties: Record<string, JsonSchema> }
  annotations: { title: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
}

/** 写文件最多这么多（UTF-8 字节；schema 里按字数先挡一下） */
export const AGENT_WRITE_MAX = 2 * 1024 * 1024
/** 读文件一次最多返回这么多（UTF-8 字节，命令行用这个），多的下次从 nextOffset 接着读 */
export const AGENT_READ_MAX = 1024 * 1024
/**
 * 读文件默认一次返回这么多：AI 工具一次收的工具结果有上限（Claude Code 默认 25000 个 token，多的不给模型看），
 * 中文一个字 3 个字节、差不多 1 个 token 多，40 KB 留够余量
 */
export const AGENT_READ_DEFAULT = 40 * 1024
/** list_files 一次最多列这么多个文件；默认 AGENT_LIST_DEFAULT 个（理由同上） */
export const AGENT_LIST_MAX = 2000
export const AGENT_LIST_DEFAULT = 300

const assignment: JsonSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 300,
  description: 'Which assignment: its name from list_assignments, "<course code>/<folder>" (e.g. "CSF/assignment-6"), or its id. A bare folder name or exact title works when it is unique.'
}
const path: JsonSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 1024,
  description: 'Path relative to the assignment folder, with "/" (e.g. "answer.md", "src/main.py"). Must stay inside the folder; .git is not allowed.'
}
const course: JsonSchema = { type: 'string', minLength: 1, maxLength: 200, description: 'Course code from list_courses (e.g. "CSF"), its repository name or id.' }
const memoId: JsonSchema = { type: 'string', minLength: 4, maxLength: 100, description: 'Memo id from list_memos (a unique prefix of at least 4 characters also works).' }
const manualId: JsonSchema = { type: 'string', minLength: 4, maxLength: 100, description: 'Id from list_manual_assignments (a unique prefix of at least 4 characters also works).' }
const remindAt: JsonSchema = {
  type: 'string',
  maxLength: 64,
  description:
    'When to show a reminder notification: ISO 8601 date-time (with a time zone, e.g. "2026-11-20T20:00:00+08:00"; without one it is the computer\'s local time). Empty string "" = no reminder.'
}
const deadline: JsonSchema = {
  type: 'string',
  minLength: 10,
  maxLength: 64,
  description: 'One-off deadline: ISO 8601 date-time (with a time zone, e.g. "2026-11-20T21:00:00+08:00"; without one it is the computer\'s local time). Do not combine with weekdays/time.'
}
const weekdays: JsonSchema = {
  type: 'array',
  items: { type: 'integer', minimum: 0, maximum: 6 },
  minItems: 1,
  maxItems: 7,
  uniqueItems: true,
  description: 'Weekly deadline: days of the week (0 = Sunday, 1 = Monday … 6 = Saturday); use together with time.'
}
const time: JsonSchema = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'Weekly deadline time "HH:MM" (24 h, the computer\'s local time); use together with weekdays.' }
const folder: JsonSchema = {
  type: 'string',
  maxLength: 80,
  description: 'Folder name for it in the course repository (only with a course; the folder is created when the student opens it in the app). Default: the title.'
}

const object = (properties: Record<string, JsonSchema>, required: string[] = []): AgentTool['inputSchema'] => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false
})

const READ = { readOnlyHint: true, openWorldHint: false }

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: 'list_courses',
    description:
      'List the courses (课程) the student added in SpringSense Homework, a desktop app that syncs SpringSense course repositories from GitHub. Each course has a code (e.g. "CSF"), its GitHub homework repository (作业库), local folder, sync state, how many files are not committed and how many commits are not pushed yet.',
    inputSchema: object({}),
    annotations: { title: 'List courses', ...READ }
  },
  {
    name: 'list_assignments',
    description:
      'List assignments (作业) on the student\'s board (作业看板). By default only ongoing ones (「进行中」: not submitted yet, not archived), sorted by deadline; include_history also returns 「历史作业」 (submitted or archived). Each item has the name to use in other tools (e.g. "CSF/assignment-6"), title, deadline (ISO 8601, null if none) and where it came from, status (not_submitted / editing / submitted / modified_after_submit / unpushed), whether it was ever pushed, and how many files have changes that are not submitted. Assignments the student added by hand appear with manual: true once they have a folder.',
    inputSchema: object({
      course: { ...course, description: 'Only this course (code from list_courses, e.g. "CSF").' },
      include_history: { type: 'boolean', description: 'Also list submitted and archived assignments (「历史作业」). Default false.' }
    }),
    annotations: { title: 'List assignments', ...READ }
  },
  {
    name: 'get_assignment',
    description:
      'Show one assignment: the description (作业说明, the README the teacher wrote in the course repository), summary, requirements, deadline, submission state and the local folder. readme is cut at 12000 characters (readmeTruncated: true); read_file with readmePath (relative to the assignment folder) returns the whole file (long files come in parts, see read_file).',
    inputSchema: object({ assignment }, ['assignment']),
    annotations: { title: 'Show an assignment', ...READ }
  },
  {
    name: 'list_files',
    description: `List the files in an assignment folder: paths relative to the folder, size, and git status for files with changes (modified / added / untracked / deleted / renamed / conflicted). At most limit files per call (default ${AGENT_LIST_DEFAULT}); total is how many files there are, and when truncated is true call again with offset = nextOffset for the next ones.`,
    inputSchema: object(
      {
        assignment,
        offset: { type: 'integer', minimum: 0, description: 'Skip this many files (default 0): the nextOffset of the previous call.' },
        limit: { type: 'integer', minimum: 1, maximum: AGENT_LIST_MAX, description: `At most this many files (default ${AGENT_LIST_DEFAULT}, at most ${AGENT_LIST_MAX}).` }
      },
      ['assignment']
    ),
    annotations: { title: 'List assignment files', ...READ }
  },
  {
    name: 'read_file',
    description: `Read a text file in an assignment folder (UTF-8). Long files come in parts: each call returns at most max_bytes bytes (default ${AGENT_READ_DEFAULT / 1024} KB) starting at byte offset, never cutting a character in half; size is the whole file in bytes. When truncated is true, call again with offset = nextOffset for the next part. Binary files (images, PDF …) only return their size.`,
    inputSchema: object(
      {
        assignment,
        path,
        offset: { type: 'integer', minimum: 0, description: 'Byte offset to start at (default 0): the nextOffset of the previous call.' },
        max_bytes: { type: 'integer', minimum: 1024, maximum: AGENT_READ_MAX, description: `At most this many bytes (default ${AGENT_READ_DEFAULT}, at most ${AGENT_READ_MAX}).` }
      },
      ['assignment', 'path']
    ),
    annotations: { title: 'Read a file', ...READ }
  },
  {
    name: 'write_file',
    description:
      'Create or overwrite a UTF-8 text file inside an assignment folder (missing parent folders are created). The file panel and editor in the app update right away, and the student can undo it in the app with ⌘Z in the file panel (文件栏). Refused when the file is open in the app\'s editor with unsaved changes, when the path leaves the assignment folder or goes into .git, or when the content is over 2 MB. It does not commit or submit anything.',
    inputSchema: object(
      {
        assignment,
        path,
        content: { type: 'string', maxLength: AGENT_WRITE_MAX, description: 'The whole new content of the file (UTF-8 text).' }
      },
      ['assignment', 'path', 'content']
    ),
    annotations: { title: 'Write a file', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'delete_file',
    description:
      'Delete a file or folder inside an assignment folder. It is set aside first: the student can undo it in the app with ⌘Z in the file panel (文件栏); later it goes to the Trash. Refused when something in it is open in the app\'s editor with unsaved changes.',
    inputSchema: object({ assignment, path }, ['assignment', 'path']),
    annotations: { title: 'Delete a file', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'refresh_courses',
    description:
      'Refresh like the 「刷新」 button in the app header: fetch the teachers\' updates (new assignments) from GitHub and merge them into every course, then read the new assignments. Can take a minute. Returns the result per course and the newly found assignments. While a file has unsaved changes in the app\'s editor, the updates are only downloaded, not merged (heldBack: true, see note): ask the student to save in the app (⌘S), then refresh again.',
    inputSchema: object({}),
    annotations: { title: 'Refresh courses', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
  },
  {
    name: 'submit_assignment',
    description:
      'Submit an assignment: commit every changed file in its folder (plus the repository\'s root .gitignore if it changed) and PUSH TO THE STUDENT\'S GITHUB HOMEWORK REPOSITORY (作业库) IMMEDIATELY, exactly like the 「提交并推送」 button. There is no confirmation dialog and the teacher can see the result, so only call this after the student explicitly asked you to submit. message is the commit message (default like 「提交 assignment-06：新增 1 个文件」). Refused while a file of this assignment has unsaved changes in the app\'s editor. If the result has pushed: false, the commit was made on this computer but did NOT reach GitHub (the teacher cannot see it yet): tell the student why (pushError / conflict), and call submit_assignment again for the same assignment to retry the push (retriedPush: true).',
    inputSchema: object({ assignment, message: { type: 'string', maxLength: 2000, description: 'Commit message. Default: generated from the changed files.' } }, ['assignment']),
    annotations: { title: 'Submit (commit and push) an assignment', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  {
    name: 'list_memos',
    description: 'List the student\'s memos (备忘录, stored on this computer): unfinished first. Each has an id, title, content, done, and reminder time.',
    inputSchema: object({}),
    annotations: { title: 'List memos', ...READ }
  },
  {
    name: 'add_memo',
    description: 'Add a memo (备忘) to the app\'s 备忘录. Optional reminder: the app shows a system notification at that time.',
    inputSchema: object(
      {
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Title (one line, up to 200 characters).' },
        content: { type: 'string', maxLength: 20000, description: 'Notes (plain text, up to 20000 characters).' },
        remind_at: remindAt
      },
      ['title']
    ),
    annotations: { title: 'Add a memo', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'update_memo',
    description: 'Change a memo: only the given fields change. remind_at "" (empty string) removes the reminder.',
    inputSchema: object(
      {
        id: memoId,
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'New title.' },
        content: { type: 'string', maxLength: 20000, description: 'New notes (replaces the old ones).' },
        remind_at: remindAt
      },
      ['id']
    ),
    annotations: { title: 'Update a memo', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'set_memo_done',
    description: 'Mark a memo as done (打勾), or not done with done: false.',
    inputSchema: object({ id: memoId, done: { type: 'boolean', description: 'Default true.' } }, ['id']),
    annotations: { title: 'Mark a memo done', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'delete_memo',
    description: 'Delete a memo (with its images). The student can undo it from the notice in the app for a short while; after that it is gone.',
    inputSchema: object({ id: memoId }, ['id']),
    annotations: { title: 'Delete a memo', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'list_manual_assignments',
    description:
      'List the assignments the student added by hand (「添加作业」 on the board; not from a teacher\'s repository): one-off or weekly, with the course they belong to and their periods (cycle id, deadline, state current / overdue / done / missed).',
    inputSchema: object({}),
    annotations: { title: 'List hand-added assignments', ...READ }
  },
  {
    name: 'add_manual_assignment',
    description:
      'Add an assignment by hand (「添加作业」), e.g. one a teacher announced in class. Give exactly one schedule: deadline (one-off) or weekdays + time (every week). course attaches it to a course (it can then get a folder in that course\'s repository).',
    inputSchema: object(
      {
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Name (up to 200 characters).' },
        note: { type: 'string', maxLength: 2000, description: 'Description (up to 2000 characters).' },
        course: { ...course, description: 'Course code to attach it to (from list_courses). Default: no course.' },
        deadline,
        weekdays,
        time,
        folder
      },
      ['title']
    ),
    annotations: { title: 'Add an assignment by hand', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'update_manual_assignment',
    description:
      'Change an assignment added by hand: only the given fields change. To change the schedule give deadline, or weekdays + time. course "" (empty string) detaches it from its course. Changing the schedule starts counting periods from now (old completions are kept).',
    inputSchema: object(
      {
        id: manualId,
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'New name.' },
        note: { type: 'string', maxLength: 2000, description: 'New description.' },
        course: { type: 'string', maxLength: 200, description: 'Course code from list_courses, or "" (empty string) for no course.' },
        deadline,
        weekdays,
        time,
        folder
      },
      ['id']
    ),
    annotations: { title: 'Update a hand-added assignment', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'set_manual_assignment_done',
    description:
      'Mark one period of an assignment added by hand as done (完成), or not done with done: false. cycle is the period id from list_manual_assignments; it can be left out when only one period fits (the one on the board that is not done yet, or the only done one when undoing).',
    inputSchema: object(
      {
        id: manualId,
        cycle: { type: 'string', minLength: 1, maxLength: 64, description: 'Period id (cycle) from list_manual_assignments.' },
        done: { type: 'boolean', description: 'Default true.' }
      },
      ['id']
    ),
    annotations: { title: 'Mark a hand-added assignment done', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'delete_manual_assignment',
    description:
      'PERMANENTLY delete an assignment added by hand, with all its periods and completion records; it cannot be undone (the app asks the student to confirm this, you do not). Only call it when the student explicitly asked to delete it. Its folder in the course repository (if any) is kept.',
    inputSchema: object({ id: manualId }, ['id']),
    annotations: { title: 'Delete a hand-added assignment', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  }
]

/** 名字 → 操作 */
export const AGENT_TOOL_MAP: ReadonlyMap<string, AgentTool> = new Map(AGENT_TOOLS.map((t) => [t.name, t]))

/** 只用来回答「应用在不在、是哪个版本」，不在 MCP 的工具里 */
export const AGENT_PING = 'ping'

const typeName: Record<string, string> = { string: '文字', boolean: 'true / false', integer: '整数', array: '列表', object: '对象' }

function typeOf(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

/** 按 schema 检查一个值（只认 AGENT_TOOLS 里用到的这些写法）；不对时抛 invalid_args，name 是参数名 */
function check(schema: JsonSchema, v: unknown, name: string): void {
  const t = typeOf(v)
  if (schema.type && schema.type !== t)
    throw new AgentError('invalid_args', `参数「${name}」应该是${typeName[schema.type] ?? schema.type}${t === 'null' && schema.type === 'string' ? '（要清掉写 ""）' : ''}`)
  if (typeof v === 'string') {
    if (schema.minLength !== undefined && v.length < schema.minLength) throw new AgentError('invalid_args', schema.minLength <= 1 ? `参数「${name}」不能是空的` : `参数「${name}」至少 ${schema.minLength} 个字`)
    if (schema.maxLength !== undefined && v.length > schema.maxLength) throw new AgentError('invalid_args', `参数「${name}」最多 ${schema.maxLength} 个字`)
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) throw new AgentError('invalid_args', `参数「${name}」的格式不对`)
  }
  if (typeof v === 'number') {
    if ((schema.minimum !== undefined && v < schema.minimum) || (schema.maximum !== undefined && v > schema.maximum))
      throw new AgentError('invalid_args', schema.maximum === undefined ? `参数「${name}」不能小于 ${schema.minimum}` : `参数「${name}」应该在 ${schema.minimum} 到 ${schema.maximum} 之间`)
  }
  if (Array.isArray(v)) {
    if (schema.minItems !== undefined && v.length < schema.minItems) throw new AgentError('invalid_args', `参数「${name}」至少要有 ${schema.minItems} 项`)
    if (schema.maxItems !== undefined && v.length > schema.maxItems) throw new AgentError('invalid_args', `参数「${name}」最多 ${schema.maxItems} 项`)
    if (schema.uniqueItems && new Set(v).size !== v.length) throw new AgentError('invalid_args', `参数「${name}」里有重复的`)
    if (schema.items) v.forEach((x, i) => check(schema.items!, x, `${name}[${i}]`))
  }
  if (t === 'object' && schema.properties) {
    const o = v as Record<string, unknown>
    for (const key of Object.keys(o)) {
      if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
        if (schema.additionalProperties === false) throw new AgentError('invalid_args', `不认识的参数「${key}」，能用的是：${Object.keys(schema.properties).join('、') || '（没有参数）'}`)
        continue
      }
      // undefined 当没传（JSON 里本来就没有 undefined）
      if (o[key] !== undefined) check(schema.properties[key], o[key], key)
    }
    for (const key of schema.required ?? []) if (o[key] === undefined) throw new AgentError('invalid_args', `缺少参数「${key}」`)
  }
}

/** 这个操作的参数对不对（不传参数 = {}）；对的话原样返回 */
export function validateArgs(tool: AgentTool, args: unknown): Record<string, unknown> {
  const a = args === undefined || args === null ? {} : args
  if (typeOf(a) !== 'object') throw new AgentError('invalid_args', '参数应该是一个对象')
  check(tool.inputSchema, a, '参数')
  return a as Record<string, unknown>
}
