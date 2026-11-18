// AI 工具能做的事（allowlist，名字和参数见 shared/agentTools.ts）：每一个都调用界面用的同一个 core 函数，
// 校验、撤销历史、事件、保存都和在应用里点一样。改了东西的在界面上提示一下（agent-activity 事件）。
// 回复里不带 Token、Key 等（只挑要的字段返回；agentRedactor 再兜一层）
import { realpathSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { join, posix, sep, win32 } from 'node:path'
import {
  AGENT_PROTOCOL,
  AgentError,
  type AgentAssignment,
  type AgentAssignmentDetail,
  type AgentCourse,
  type AgentDeleteResult,
  type AgentFile,
  type AgentFileContent,
  type AgentFileList,
  type AgentManual,
  type AgentMemo,
  type AgentRefreshResult,
  type AgentSubmitResult,
  type AgentWriteResult
} from '@shared/agent'
import { AGENT_LIST_DEFAULT, AGENT_PING, AGENT_READ_DEFAULT, AGENT_TOOL_MAP, AGENT_WRITE_MAX, validateArgs } from '@shared/agentTools'
import { buildCommitMessage } from '@shared/commitMessage'
import { manualCards, scheduleLabel, scheduleZone, type ManualAssignment, type ManualSchedule } from '@shared/manualAssignments'
import type { AssignmentInfo, Course, FileNode, Memo } from '@shared/types'
import { compareAssignments, findScanned, listAssignments, listManualFolders, README_MAX_CHARS } from './assignments'
import { getGithubToken, type AppContext } from './context'
import { getCourseStatus, listCourseStatuses } from './courses'
import { GitError, UserError } from './errors'
import { remove as removeTracked, writeTracked } from './fileHistory'
import { requireRepoCourse, resolveInRepo, tree } from './files'
import { createManualAssignment, deleteManualAssignment, listManualAssignments, setManualDone, updateManualAssignment } from './manualAssignments'
import { createMemo, deleteMemo, listMemos, updateMemo } from './memos'
import { refreshAll } from './refresh'
import { listChanges, push, submit } from './submit'

export interface AgentDeps {
  /** 应用的编辑器里有没保存的修改的文件（这门课的仓库内路径；渲染进程报上来的，见 main/index.ts） */
  unsavedFiles(courseId: string): string[]
  /** 应用的窗口现在看得到（没关掉、不是在后台打开还没显示、没最小化）：看不到时提交、删除这些还发一条系统通知 */
  windowShown(): boolean
  /** 应用代码的版本（ping 时回给命令行工具） */
  version: string
}

/** 找不到作业时列出这么多个能用的名字 */
const SUGGEST_MAX = 20

type Args = Record<string, unknown>
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** 课程代号：作业库名去掉开头的年份（2026-CSF → CSF），和界面上的课程标签一样（renderer/src/ui/courseColors.ts） */
export function courseCode(courseId: string): string {
  const repo = courseId.includes('__') ? courseId.slice(courseId.lastIndexOf('__') + 2) : courseId
  return repo.replace(/^\d{4}-/, '')
}

/**
 * 说这门课用的名字（作业的名字「CSF/assignment-6」的前一半）：一般是课程代号；两门课的代号一样（2025-CSF 和 2026-CSF）时用作业库名，
 * 作业库名也一样（不同的人的同一个库）时用 id——每个作业的名字都只指一个作业
 */
function courseRef(ctx: AppContext, courseId: string): string {
  const courses = ctx.config.get().courses
  const code = courseCode(courseId)
  if (courses.filter((c) => courseCode(c.id) === code).length <= 1) return code
  const repo = ctx.config.course(courseId)?.repo
  if (repo && courses.filter((c) => c.repo.toLowerCase() === repo.toLowerCase()).length <= 1) return repo
  return courseId
}

const assignmentName = (ctx: AppContext, a: Pick<AssignmentInfo, 'courseId' | 'dir'>): string => `${courseRef(ctx, a.courseId)}/${a.dir}`

/** 这门课能不能叫 ref：id、课程代号、作业库名、显示名（不分大小写） */
function courseMatches(ctx: AppContext, courseId: string, ref: string): boolean {
  const q = ref.trim().toLowerCase()
  const c = ctx.config.course(courseId)
  return [courseId, courseCode(courseId), c?.repo ?? '', c?.name ?? ''].some((x) => x.toLowerCase() === q)
}

function resolveCourse(ctx: AppContext, ref: string): Course {
  const courses = ctx.config.get().courses
  const hit = courses.filter((c) => courseMatches(ctx, c.id, ref))
  const names = courses.map((c) => `${courseRef(ctx, c.id)}（${c.name}）`).join('、')
  if (hit.length === 1) return hit[0]
  if (hit.length > 1) throw new AgentError('ambiguous', `「${ref}」说的不止一门课：${hit.map((c) => c.id).join('、')}，请用课程的 id`)
  throw new AgentError('not_found', courses.length ? `找不到课程「${ref}」。现在的课程有：${names}` : '还没有添加任何课程：请先在 SpringSense Homework 的「课程管理」里添加')
}

/** 看板上的作业 + 建好了文件夹的手动作业（和应用里一样能打开、编辑、提交），一起按截止时间排（同看板） */
async function allAssignments(ctx: AppContext): Promise<AssignmentInfo[]> {
  const [list, manual] = await Promise.all([listAssignments(ctx), listManualFolders(ctx)])
  return [...list, ...manual].sort(compareAssignments)
}

/** 「CSF/assignment-6」、id、唯一的文件夹名或标题 → 作业；找不到、不止一个时说能用的名字 */
async function resolveAssignment(ctx: AppContext, ref: string): Promise<AssignmentInfo> {
  const all = await allAssignments(ctx)
  const r = ref.trim()
  const lower = r.toLowerCase()
  const exact = all.find((a) => a.key === r) ?? all.find((a) => assignmentName(ctx, a).toLowerCase() === lower)
  if (exact) return exact
  const slash = r.indexOf('/')
  let hit: AssignmentInfo[]
  if (slash > 0) {
    const dir = r.slice(slash + 1).toLowerCase()
    hit = all.filter((a) => a.dir.toLowerCase() === dir && courseMatches(ctx, a.courseId, r.slice(0, slash)))
  } else {
    hit = all.filter((a) => a.dir.toLowerCase() === lower)
    if (!hit.length) hit = all.filter((a) => a.title.trim().toLowerCase() === lower)
  }
  if (hit.length === 1) return hit[0]
  if (hit.length > 1)
    throw new AgentError('ambiguous', `「${ref}」说的不止一个作业：${hit.map((a) => `${assignmentName(ctx, a)}（id ${a.key}）`).join('、')}。请用上面的名字或者 id`)
  const shown = all.filter((a) => !a.hidden)
  const names = shown.slice(0, SUGGEST_MAX).map((a) => assignmentName(ctx, a)).join('、')
  throw new AgentError(
    'not_found',
    shown.length ? `找不到作业「${ref}」。可以用的有：${names}${shown.length > SUGGEST_MAX ? ` 等 ${shown.length} 个（用 list_assignments 看全部）` : ''}` : `找不到作业「${ref}」：还没有作业，可以先刷新一下`
  )
}

function agentAssignment(ctx: AppContext, a: AssignmentInfo): AgentAssignment {
  const source = a.deadlineSource === 'ai' || a.deadlineSource === 'regex' ? 'readme' : a.deadlineSource
  return {
    name: assignmentName(ctx, a),
    id: a.key,
    course: courseRef(ctx, a.courseId),
    courseName: a.courseName,
    folder: a.dir,
    title: a.title,
    deadline: a.deadline,
    deadlineSource: a.deadline ? source : null,
    category: a.category,
    status: a.status,
    submitted: a.status === 'submitted' || a.status === 'modified_after_submit',
    lastSubmittedAt: a.lastSubmittedAt,
    unsubmittedChanges: a.changedFiles,
    hidden: a.hidden,
    manual: !!a.manualId
  }
}

/**
 * AI 给的路径（相对作业文件夹）→ 仓库内路径。不能是绝对路径、不能用 \、不能有 ..、不能碰 .git；
 * 符号链接的检查在读写的地方（files.resolveInRepo、fileHistory.writeTracked）
 */
function inFolder(dir: string, rel: string): string {
  if (rel.includes('\0') || rel.includes('\\') || posix.isAbsolute(rel) || win32.isAbsolute(rel))
    throw new AgentError('invalid_args', `路径「${rel}」不对：要写相对作业文件夹的路径，用 / 分隔（如 answer.md）`)
  const segs = rel.split('/').filter((s) => s && s !== '.')
  if (segs.includes('..')) throw new AgentError('invalid_args', `路径「${rel}」不对：只能是这个作业文件夹里的文件，路径里不能有 ..`)
  if (segs.some((s) => s.toLowerCase() === '.git')) throw new AgentError('invalid_args', '不能读写 .git 里的东西')
  if (!segs.length) throw new AgentError('invalid_args', '要写文件的路径，不能是作业文件夹本身')
  return `${dir}/${segs.join('/')}`
}

/** 仓库内路径 → 相对作业文件夹 */
const relOf = (dir: string, repoPath: string): string => repoPath.slice(dir.length + 1)

const isInside = (root: string, p: string): boolean => p === root || p.startsWith(root + sep)

/** 把出错换成给 AI 看的：应用的中文说明原样给（UserError、git 的错误），别的交给服务当成 internal */
function asAgentError(err: unknown): unknown {
  if (err instanceof AgentError) return err
  if (err instanceof UserError || err instanceof GitError) return new AgentError('failed', err.message)
  return err
}

/** 带时区的 ISO 时间，或者不带时区的「2026-11-20 21:00」（按这台电脑的时间）→ toISOString；不对时报 invalid_args */
export function agentTime(v: string, what: string): string {
  const s = v.trim()
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const ms = Date.parse(s)
    if (Number.isFinite(ms)) return new Date(ms).toISOString()
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (m) {
    const [y, mo, d, h, mi, sec] = m.slice(1).map((x) => Number(x ?? 0))
    const t = new Date(y, mo - 1, d, h, mi, sec)
    if (t.getFullYear() === y && t.getMonth() === mo - 1 && t.getDate() === d && t.getHours() === h && t.getMinutes() === mi) return t.toISOString()
  }
  throw new AgentError('invalid_args', `${what}的格式不对：要写成 2026-11-20T21:00:00+08:00，或者 2026-11-20 21:00（这台电脑的时间）`)
}

function agentMemo(m: Memo): AgentMemo {
  return { id: m.id, title: m.title, content: m.content, done: m.done, remindAt: m.remindAt, createdAt: m.createdAt, updatedAt: m.updatedAt, images: m.images?.length ?? 0 }
}

/** id 或者唯一的开头（至少 4 个字，命令行里打完整的 id 太长） */
function byId<T extends { id: string }>(items: T[], ref: string, what: string): T {
  const exact = items.find((x) => x.id === ref)
  if (exact) return exact
  const hit = ref.length >= 4 ? items.filter((x) => x.id.startsWith(ref)) : []
  if (hit.length === 1) return hit[0]
  if (hit.length > 1) throw new AgentError('ambiguous', `以「${ref}」开头的${what}不止一个，请写完整的 id`)
  throw new AgentError('not_found', `找不到${what}「${ref}」（可能已经删掉了）`)
}

function agentManual(ctx: AppContext, m: ManualAssignment, now: Date): AgentManual {
  const cards = manualCards(m, now)
  const ongoing = cards.filter((c) => c.category === 'ongoing')
  const history = cards.filter((c) => c.category === 'history').slice(0, 3)
  const s = m.schedule
  return {
    id: m.id,
    title: m.title,
    note: m.note,
    course: m.courseId ? courseRef(ctx, m.courseId) : null,
    schedule: s.kind === 'once' ? { kind: 'once', deadline: s.deadline } : { kind: 'weekly', weekdays: s.weekdays, time: s.time, timeZone: scheduleZone(s) },
    scheduleText: s.kind === 'once' ? `一次性，截止 ${new Date(s.deadline).toLocaleString('zh-CN', { hour12: false })}` : scheduleLabel(s, now),
    folder: m.folder?.created && ctx.config.course(m.folder.courseId) ? assignmentName(ctx, m.folder) : null,
    cycles: [...ongoing, ...history].map((c) => ({ cycle: c.cycle, deadline: c.deadline, state: c.state }))
  }
}

/** 手动作业的截止时间：deadline（一次性）或 weekdays + time（每周），只能选一种；都没给时 required 才报错，否则返回 null（不改） */
function scheduleOf(a: Args, required: boolean): ManualSchedule | null {
  const deadline = str(a.deadline)
  const weekly = a.weekdays !== undefined || a.time !== undefined
  if (deadline !== undefined && weekly) throw new AgentError('invalid_args', 'deadline（一次性）和 weekdays + time（每周）只能选一种')
  if (deadline !== undefined) return { kind: 'once', deadline: agentTime(deadline, '截止时间') }
  if (weekly) {
    if (a.weekdays === undefined || a.time === undefined) throw new AgentError('invalid_args', '每周的作业要同时给 weekdays（星期几）和 time（几点）')
    return { kind: 'weekly', weekdays: a.weekdays as number[], time: a.time as string }
  }
  if (required) throw new AgentError('invalid_args', '要给截止时间：deadline（一次性），或者 weekdays + time（每周）')
  return null
}

/** buf 最后一个字没读完整（截在一个字的中间）时，那半个字有几个字节 */
function partialTail(buf: Buffer): number {
  for (let i = 1; i <= Math.min(4, buf.length); i++) {
    const b = buf[buf.length - i]
    // 10xxxxxx 是一个字后面的字节，接着往前找这个字的第一个字节
    if ((b & 0xc0) === 0x80) continue
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    return need > i ? i : 0
  }
  return 0
}

/** 比较路径时不分大小写、不分 Unicode 的写法（macOS 的磁盘默认不分大小写：Answer.md 和 answer.md 是同一个文件） */
const samePathKey = (p: string): string => p.normalize('NFC').toLowerCase()

interface Notice {
  tone?: 'success' | 'warning'
  /** 提示里「打开」这个作业（系统通知点了也打开它） */
  open?: { courseId: string; dir: string }
  /** 提交、删除：提示不被后面的换掉，窗口看不到时还发系统通知（只做成一部分的 warning 也是） */
  important?: boolean
  /** 删掉的备忘：提示里可以「撤销」 */
  undoMemo?: string
}

export function createAgentHandler(ctx: AppContext, deps: AgentDeps): (op: string, args: unknown) => Promise<unknown> {
  const notify = (text: string, n: Notice = {}): void => {
    const tone = n.tone ?? 'success'
    const important = !!n.important || tone === 'warning'
    const extra = { ...(n.open ? { open: n.open } : {}), ...(important ? { important } : {}), ...(n.undoMemo ? { undoMemo: n.undoMemo } : {}) }
    ctx.emit({ type: 'agent-activity', text, tone, ...extra })
    // 窗口关掉了（macOS 上关了窗口应用还在）、在后台打开了还没显示：窗口里的提示没人看得到，提交、删除这些发系统通知
    if (important && !deps.windowShown()) ctx.shell.notify({ title: 'AI 工具', body: text, ...(n.open ? { open: n.open } : {}) })
  }

  /** repoPath（文件或文件夹）或它里面的文件在编辑器里有没保存的修改：不动它 */
  const refuseUnsaved = (courseId: string, repoPath: string, what: string): void => {
    const key = samePathKey(repoPath)
    const dirty = deps.unsavedFiles(courseId).filter((p) => {
      const k = samePathKey(p)
      return k === key || k.startsWith(`${key}/`)
    })
    if (!dirty.length) return
    const names = dirty.map((p) => `「${posix.basename(p)}」`).join('、')
    throw new AgentError('unsaved', `${names}在 SpringSense Homework 的编辑器里还有没保存的修改，${what}。请先在应用里保存（⌘S）或者撤销这些修改，再试一次`)
  }

  const ops: Record<string, (a: Args) => Promise<unknown>> = {
    async list_courses(): Promise<AgentCourse[]> {
      return (await listCourseStatuses(ctx)).map((s) => {
        const st = s.state
        return {
          code: courseRef(ctx, s.course.id),
          id: s.course.id,
          name: s.course.name,
          repo: `${s.course.owner}/${s.course.repo}`,
          localPath: s.course.localPath,
          state: st.kind,
          ...(st.kind === 'error' || st.kind === 'busy' ? { stateMessage: st.message } : {}),
          uncommittedFiles: s.dirtyFiles,
          unpushedCommits: s.myUnpushedCommits
        }
      })
    },

    async list_assignments(a): Promise<AgentAssignment[]> {
      const course = str(a.course) ? resolveCourse(ctx, a.course as string) : null
      return (await allAssignments(ctx))
        .filter((x) => !x.hidden && (a.include_history === true || x.category === 'ongoing') && (!course || x.courseId === course.id))
        .map((x) => agentAssignment(ctx, x))
    },

    async get_assignment(a): Promise<AgentAssignmentDetail> {
      const info = await resolveAssignment(ctx, a.assignment as string)
      const found = await findScanned(ctx, info.key)
      const course = requireRepoCourse(ctx, info.courseId)
      const readme = info.manualId ? info.summary : (found?.input.readme ?? null)
      const readmePath = found?.readmePath?.startsWith(`${info.dir}/`) ? relOf(info.dir, found.readmePath) : null
      return {
        ...agentAssignment(ctx, info),
        summary: info.summary,
        requirements: info.requirements,
        readme,
        // 作业说明最多给 README_MAX_CHARS 个字（见 assignments.ts）：正好这么长的就是截掉了
        readmeTruncated: !info.manualId && !!readme && readme.length >= README_MAX_CHARS,
        readmePath,
        localFolder: join(course.localPath, info.dir)
      }
    },

    async list_files(a): Promise<AgentFileList> {
      const info = await resolveAssignment(ctx, a.assignment as string)
      const root = await tree(ctx, info.courseId, info.dir)
      const all: AgentFile[] = []
      const walk = (n: FileNode): void => {
        for (const c of n.children ?? []) {
          if (c.type === 'dir') walk(c)
          else all.push({ path: relOf(info.dir, c.path), size: c.size ?? null, ...(c.gitStatus ? { gitStatus: c.gitStatus } : {}) })
        }
      }
      walk(root)
      // 一次只给一页（AI 工具一次收不了太多），后面的从 nextOffset 接着列
      const offset = (a.offset as number | undefined) ?? 0
      const end = offset + ((a.limit as number | undefined) ?? AGENT_LIST_DEFAULT)
      const more = end < all.length
      return { assignment: assignmentName(ctx, info), files: all.slice(offset, end), total: all.length, truncated: more, ...(more ? { nextOffset: end } : {}) }
    },

    async read_file(a): Promise<AgentFileContent> {
      const info = await resolveAssignment(ctx, a.assignment as string)
      const path = a.path as string
      const repoPath = inFolder(info.dir, path)
      const course = requireRepoCourse(ctx, info.courseId)
      const abs = resolveInRepo(course, repoPath)
      let real: string
      try {
        real = realpathSync(abs)
      } catch {
        throw new AgentError('not_found', `「${info.dir}」里没有「${path}」（可以用 list_files 看有哪些文件）`)
      }
      // 经过符号链接指到作业文件夹外面的不读
      if (!isInside(realpathSync(join(course.localPath, info.dir)), real)) throw new AgentError('failed', `「${path}」是指到作业文件夹外面的符号链接，没有读它`)
      const st = await fsp.stat(real)
      if (st.isDirectory()) throw new AgentError('failed', `「${path}」是文件夹：用 list_files 看里面的文件`)
      const name = assignmentName(ctx, info)
      // 一次读一段（默认 40 KB，见 AGENT_READ_DEFAULT）：从 offset 开始，多读 3 个字节，offset 在一个字的中间时跳到下一个字
      const offset = (a.offset as number | undefined) ?? 0
      const max = (a.max_bytes as number | undefined) ?? AGENT_READ_DEFAULT
      if (offset > st.size) throw new AgentError('invalid_args', `offset 超过了文件的大小（${st.size} 字节）`)
      const fh = await fsp.open(real, 'r')
      let buf: Buffer
      let head: Buffer
      try {
        const read = async (at: number, n: number): Promise<Buffer> => {
          const b = Buffer.alloc(n)
          return b.subarray(0, (await fh.read(b, 0, n, at)).bytesRead)
        }
        buf = await read(offset, Math.min(st.size - offset, max + 3))
        // 是不是二进制看整个文件的开头（从中间读的这一段里没有 0 也一样）
        head = offset === 0 ? buf : await read(0, Math.min(st.size, 8000))
      } finally {
        await fh.close()
      }
      if (head.subarray(0, 8000).includes(0)) return { assignment: name, path, kind: 'binary', size: st.size }
      let skip = 0
      while (skip < 3 && skip < buf.length && (buf[skip] & 0xc0) === 0x80) skip++
      let part = buf.subarray(skip, skip + max)
      const start = offset + skip
      const truncated = start + part.length < st.size
      // 截在一个字的中间时这次不要那半个字，下次从它开始（max_bytes 至少 1024，去掉半个字后还有内容）
      if (truncated) part = part.subarray(0, part.length - partialTail(part))
      const content = part.toString('utf8')
      return { assignment: name, path, kind: 'text', content, size: st.size, offset: start, truncated, ...(truncated ? { nextOffset: start + part.length } : {}) }
    },

    async write_file(a): Promise<AgentWriteResult> {
      const content = a.content as string
      const bytes = Buffer.byteLength(content, 'utf8')
      if (bytes > AGENT_WRITE_MAX) throw new AgentError('invalid_args', `内容有 ${(bytes / 1024 / 1024).toFixed(1)} MB，一次最多写 2 MB`)
      const info = await resolveAssignment(ctx, a.assignment as string)
      const path = a.path as string
      const repoPath = inFolder(info.dir, path)
      const guard = (): void => refuseUnsaved(info.courseId, repoPath, '没有改它')
      guard()
      // 拿到工作区锁之后再查一次：等锁（刷新、同步）的时候学生可能开始在编辑器里改它了
      const { created } = await writeTracked(ctx, info.courseId, info.dir, repoPath, content, guard)
      notify(`AI 工具${created ? '新建' : '修改'}了「${posix.basename(repoPath)}」（${info.dir}），在文件栏里按 ⌘Z 可以撤销`, { open: { courseId: info.courseId, dir: info.dir } })
      return { assignment: assignmentName(ctx, info), path: relOf(info.dir, repoPath), created, bytes }
    },

    async delete_file(a): Promise<AgentDeleteResult> {
      const info = await resolveAssignment(ctx, a.assignment as string)
      const path = a.path as string
      const repoPath = inFolder(info.dir, path)
      const course = requireRepoCourse(ctx, info.courseId)
      if (!(await fsp.lstat(join(course.localPath, repoPath)).catch(() => null))) throw new AgentError('not_found', `「${info.dir}」里没有「${path}」`)
      const guard = (): void => refuseUnsaved(info.courseId, repoPath, '没有删它')
      guard()
      const r = await removeTracked(ctx, info.courseId, { dir: info.dir, paths: [repoPath] }, guard)
      if (!r.removed.length) throw new AgentError('failed', r.failed[0]?.error ?? `没能删除「${path}」`)
      notify(`AI 工具删除了「${posix.basename(repoPath)}」（${info.dir}），在文件栏里按 ⌘Z 可以撤销`, { open: { courseId: info.courseId, dir: info.dir }, important: true })
      return { assignment: assignmentName(ctx, info), path: relOf(info.dir, repoPath) }
    },

    async refresh_courses(): Promise<AgentRefreshResult> {
      const before = new Set((await allAssignments(ctx)).map((x) => x.key))
      // 编辑器里有没保存的修改：不像顶栏的「刷新」那样替学生保存、暂存后合并（学生没在看着，可能正打到一半），
      // 和定时自动刷新一样谨慎合并、有没保存的就先不合并（只下载）；正在运行的谨慎的定时刷新也不会因为这次变成照常合并
      const unsaved = (): boolean => ctx.config.get().courses.some((c) => deps.unsavedFiles(c.id).length > 0)
      const careful = unsaved()
      const results = await refreshAll(ctx, undefined, careful ? { cautiousMerge: true, deferMerge: unsaved } : {})
      const fresh = (await allAssignments(ctx)).filter((x) => !before.has(x.key) && !x.hidden).map((x) => assignmentName(ctx, x))
      // 下载了、还没合并的（课程库 / 作业库上还有本地没有的提交）
      const behind = async (courseId: string): Promise<boolean> => {
        try {
          const st = await getCourseStatus(ctx, courseId)
          return st.behindUpstream + st.behindOrigin > 0
        } catch {
          return false
        }
      }
      const held = new Set<string>()
      for (const r of results) if (r.ok && !r.conflict && (await behind(r.courseId))) held.add(r.courseId)
      const failed = results.filter((r) => !r.ok && !r.conflict).length
      const why = careful ? '编辑器里有没保存的修改，' : ''
      notify(
        `AI 工具刷新了课程${fresh.length ? `，发现 ${fresh.length} 个新作业` : ''}${failed ? `，${failed} 门课同步失败` : ''}${held.size ? `；${why}${held.size} 门课的更新只下载了、还没合并` : ''}`,
        { tone: failed || results.some((r) => r.conflict) ? 'warning' : 'success' }
      )
      return {
        courses: results.map((r) => ({
          course: courseRef(ctx, r.courseId),
          ok: r.ok,
          newCommits: r.newCommits,
          conflict: !!r.conflict,
          ...(held.has(r.courseId) ? { heldBack: true } : {}),
          ...(r.error ? { error: r.error } : {}),
          ...(r.notice ? { notice: r.notice } : {})
        })),
        newAssignments: fresh,
        ...(held.size
          ? {
              note: why
                ? '编辑器里有没保存的修改：老师的更新这次只下载了、没有合并（heldBack 的课程），免得改动学生正在写的文件。请学生先在 SpringSense Homework 里保存（⌘S），再刷新一次'
                : '老师的更新这次只下载了、没有合并（heldBack 的课程）：请学生在 SpringSense Homework 里看看这门课的卡片，或者再刷新一次'
            }
          : {})
      }
    },

    async submit_assignment(a): Promise<AgentSubmitResult> {
      const info = await resolveAssignment(ctx, a.assignment as string)
      const course = requireRepoCourse(ctx, info.courseId)
      refuseUnsaved(info.courseId, info.dir, '没有提交')
      // 和提交面板默认勾选的一样：作业文件夹里的改动 + 根目录有改动的 .gitignore（重命名的连原路径一起）
      const picked = (await listChanges(ctx, course, info.dir)).filter((f) => f.inAssignment || f.ignoreRules)
      const open = { courseId: info.courseId, dir: info.dir }
      if (!picked.filter((f) => !f.ignoreRules).length) {
        // 没有新的改动，但上次提交了没推送上去（网络、远端拒绝）：和提交面板的「重试推送」一样再推一次，老师才看得到
        if (info.status !== 'unpushed') throw new AgentError('failed', `「${assignmentName(ctx, info)}」里没有要提交的改动`)
        const r = await push(ctx, info.courseId)
        if (r.pushed) notify(`AI 工具推送了 ${info.dir} 上次没推送上去的提交`, { open, important: true })
        else notify(`AI 工具重试推送 ${info.dir}，还是没推送上去：${r.conflict ? '合并作业库时有冲突，请在应用里解决' : (r.pushError ?? '推送失败')}`, { tone: 'warning', open })
        return {
          assignment: assignmentName(ctx, info),
          retriedPush: true,
          files: [],
          message: '',
          committed: false,
          commit: null,
          pushed: r.pushed,
          ...(r.pushError ? { pushError: r.pushError } : {}),
          conflict: !!r.conflict,
          ...(r.notice ? { notice: r.notice } : {})
        }
      }
      const paths = picked.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]))
      const message = str(a.message)?.trim() || buildCommitMessage(info.dir, picked)
      const r = await submit(ctx, info.courseId, { paths, message })
      const n = picked.length
      if (r.pushed) notify(`AI 工具提交了 ${info.dir}（${n} 个文件）`, { open, important: true })
      else if (r.conflict) notify(`AI 工具提交了 ${info.dir}（${n} 个文件），但推送前合并作业库时有冲突，请在应用里解决`, { tone: 'warning', open })
      else notify(`AI 工具提交了 ${info.dir}（${n} 个文件），但还没推送上去：${r.pushError ?? '推送失败'}`, { tone: 'warning', open })
      return {
        assignment: assignmentName(ctx, info),
        files: picked.map((f) => f.path),
        message,
        committed: r.committed,
        commit: r.commit ?? null,
        pushed: r.pushed,
        ...(r.pushError ? { pushError: r.pushError } : {}),
        conflict: !!r.conflict,
        ...(r.notice ? { notice: r.notice } : {})
      }
    },

    async list_memos(): Promise<AgentMemo[]> {
      return (await listMemos(ctx)).map(agentMemo)
    },

    async add_memo(a): Promise<AgentMemo> {
      const remind = !a.remind_at ? null : agentTime(a.remind_at as string, '提醒时间')
      const memo = await createMemo(ctx, { title: a.title as string, content: str(a.content) ?? '', remindAt: remind })
      notify(`AI 工具添加了备忘「${memo.title}」`)
      return agentMemo(memo)
    },

    async update_memo(a): Promise<AgentMemo> {
      const cur = byId(await listMemos(ctx), a.id as string, '备忘')
      const patch: Parameters<typeof updateMemo>[2] = {}
      if (a.title !== undefined) patch.title = a.title as string
      if (a.content !== undefined) patch.content = a.content as string
      // "" = 不提醒了
      if (a.remind_at !== undefined) patch.remindAt = a.remind_at === '' ? null : agentTime(a.remind_at as string, '提醒时间')
      const memo = await updateMemo(ctx, cur.id, patch)
      notify(`AI 工具修改了备忘「${memo.title}」`)
      return agentMemo(memo)
    },

    async set_memo_done(a): Promise<AgentMemo> {
      const cur = byId(await listMemos(ctx), a.id as string, '备忘')
      const done = a.done !== false
      const memo = await updateMemo(ctx, cur.id, { done })
      notify(done ? `AI 工具把备忘「${memo.title}」标成了已完成` : `AI 工具把备忘「${memo.title}」改回了没完成`)
      return agentMemo(memo)
    },

    async delete_memo(a): Promise<{ id: string; deleted: true }> {
      const cur = byId(await listMemos(ctx), a.id as string, '备忘')
      await deleteMemo(ctx, cur.id)
      // 和在备忘录里删一样：一会儿之内可以撤销（restoreMemo）
      notify(`AI 工具删除了备忘「${cur.title}」`, { important: true, undoMemo: cur.id })
      return { id: cur.id, deleted: true }
    },

    async list_manual_assignments(): Promise<AgentManual[]> {
      const now = ctx.now()
      return listManualAssignments(ctx).map((m) => agentManual(ctx, m, now))
    },

    async add_manual_assignment(a): Promise<AgentManual> {
      const schedule = scheduleOf(a, true)!
      const courseId = str(a.course) ? resolveCourse(ctx, a.course as string).id : null
      const m = createManualAssignment(ctx, { title: a.title as string, note: str(a.note) ?? '', courseId, schedule, ...(a.folder !== undefined ? { folder: a.folder as string } : {}) })
      notify(`AI 工具添加了作业「${m.title}」`)
      return agentManual(ctx, m, ctx.now())
    },

    async update_manual_assignment(a): Promise<AgentManual> {
      const cur = byId(listManualAssignments(ctx), a.id as string, '手动添加的作业')
      // "" = 不属于任何课
      const courseId = a.course === undefined ? cur.courseId : a.course === '' ? null : resolveCourse(ctx, a.course as string).id
      const m = updateManualAssignment(ctx, cur.id, {
        title: str(a.title) ?? cur.title,
        note: str(a.note) ?? cur.note,
        courseId,
        schedule: scheduleOf(a, false) ?? cur.schedule,
        ...(a.folder !== undefined ? { folder: a.folder as string } : {})
      })
      notify(`AI 工具修改了作业「${m.title}」`)
      return agentManual(ctx, m, ctx.now())
    },

    async set_manual_assignment_done(a): Promise<AgentManual> {
      const cur = byId(listManualAssignments(ctx), a.id as string, '手动添加的作业')
      const done = a.done !== false
      const now = ctx.now()
      let cycle = str(a.cycle)
      if (cycle === undefined) {
        const cards = manualCards(cur, now)
        const fits = done ? cards.filter((c) => c.state === 'current' || c.state === 'overdue') : cards.filter((c) => c.state === 'done' && !c.legacy)
        if (!fits.length) throw new AgentError('failed', done ? `「${cur.title}」现在没有要完成的一期` : `「${cur.title}」没有完成了的一期`)
        if (fits.length > 1)
          throw new AgentError('ambiguous', `「${cur.title}」有 ${fits.length} 期可以选，请用 cycle 说是哪一期：${fits.map((c) => `${c.cycle}（截止 ${c.deadline}）`).join('、')}`)
        cycle = fits[0].cycle
      }
      const m = setManualDone(ctx, cur.id, cycle, done)
      notify(done ? `AI 工具把作业「${m.title}」标成了已完成` : `AI 工具把作业「${m.title}」改回了没完成`)
      return agentManual(ctx, m, now)
    },

    async delete_manual_assignment(a): Promise<{ id: string; deleted: true }> {
      const cur = byId(listManualAssignments(ctx), a.id as string, '手动添加的作业')
      deleteManualAssignment(ctx, cur.id)
      notify(`AI 工具删除了作业「${cur.title}」`, { important: true })
      return { id: cur.id, deleted: true }
    }
  }

  return async (op, raw) => {
    if (op === AGENT_PING) return { app: 'SpringSense Homework', version: deps.version, protocol: AGENT_PROTOCOL }
    const tool = AGENT_TOOL_MAP.get(op)
    if (!tool || !Object.prototype.hasOwnProperty.call(ops, op)) throw new AgentError('unknown_op', `不认识的操作「${op}」`)
    const args = validateArgs(tool, raw)
    try {
      return await ops[op](args)
    } catch (err) {
      throw asAgentError(err)
    }
  }
}

/**
 * 回复发出去之前：把这台电脑上存着的 Token、Key（解密后的和加密存着的）、免费 AI 的设备编号都换成 ***。
 * 上面的操作本来就只挑要的字段返回，这是万一哪条报错信息里带出来时的兜底
 */
export function agentRedactor(ctx: AppContext): (text: string) => string {
  return (text) => {
    const c = ctx.config.get()
    const secrets = new Set<string>()
    const add = (s: string | null | undefined): void => {
      if (s && s.length >= 6) secrets.add(s)
    }
    const token = getGithubToken(ctx)
    add(token)
    if (token) add(Buffer.from(`x-access-token:${token}`).toString('base64'))
    add(c.github.tokenEnc)
    add(c.deepseek.relayDevice)
    for (const enc of [c.deepseek.apiKeyEnc, ...(c.deepseek.providers ?? []).map((p) => p.apiKeyEnc)]) {
      add(enc)
      if (enc)
        try {
          add(ctx.secrets.decrypt(enc))
        } catch {
          // 读不出来的就只有加密的样子
        }
    }
    let out = text
    for (const s of secrets) out = out.split(s).join('***')
    return out
  }
}
