// 作业广场（#40）：同学把手动添加的作业发布到一个公开的 GitHub 仓库，大家按科目浏览、拉取到自己的看板、讨论、提出异议。
// 一条作业 = 仓库里的一个 issue：正文是给在 GitHub 网页上看的 Markdown + 一段隐藏的机器块（<!-- springsense-plaza v1 {...} -->）；
// 讨论 = issue 的评论；异议 = 带隐藏块的评论（改成什么 + 理由）；通过 / 拒绝 = 发布的人或管理员发的带隐藏块的评论（通过时同时改正文）。
// 内容都是别人写的：隐藏块严格校验（类型、长度），不对的整条不要；界面上只当纯文本显示，链接不自动打开。
// 时间（#44）：一次性的截止时间是带时区的时刻；每周的星期几和时间一律是北京时间（学校的时间；以前发布的也都是在北京发的）——
// 发布时本机时间的换成北京时间（plazaSchedule），拉取下来的带上 tz（manualSchedule），在哪个时区、夏令时都在同一个时刻截止。
// 这里是主进程和界面共用的类型和纯函数（不碰网络）；读写 GitHub 在 main/core/plaza.ts。
import { BEIJING_TZ, convertWeekly, MANUAL_NOTE_MAX, MANUAL_TITLE_MAX, sameSchedule, scheduleLabel, validTime, type ManualSchedule } from './manualAssignments'
import { parseRepoUrl } from './githubUrl'

/** 作业广场的仓库（公开）：管理员发布前建好；还没建时界面显示「作业广场还没开放」。测试用 SPRINGSENSE_PLAZA_REPO 换掉 */
export const PLAZA_REPO = 'Kevinnb66699/SpringSense-Homework-Plaza'
/** 异议的理由最多这么多个字 */
export const PLAZA_REASON_MAX = 1000
/** 一条评论最多这么多个字 */
export const PLAZA_COMMENT_MAX = 5000
/** 没有课程库的科目（语文、体育……）发布时自己填的科目名最多几个字 */
export const PLAZA_SUBJECT_MAX = 20

/** 一条作业的内容（发布、异议、修改的都是这几项；和手动作业一样的规则；每周的是北京时间，不写 tz） */
export interface PlazaFields {
  title: string
  note: string
  schedule: ManualSchedule
}
export type PlazaFieldKey = keyof PlazaFields

/** 正文里的隐藏块：内容 + 课程（所有同学都一样的课程代号，如 2026-CSF）+ 这一版的时间（每次改正文都换，拉取的那份据此跟着改） */
export interface PlazaBlock extends PlazaFields {
  course: string
  updatedAt: string
}

/** 界面上的一条作业 */
export interface PlazaItem extends PlazaBlock {
  number: number
  /** GitHub 上的这条（在浏览器里打开） */
  url: string
  /** 发布的人（GitHub 用户名） */
  author: string
  createdAt: string
  /** 评论数（含异议和处理结果） */
  comments: number
  /** closed = 已经删掉了（从作业广场拿下来了） */
  state: 'open' | 'closed'
}

/** 现在用的 GitHub 账号在作业广场能做什么 */
export interface PlazaViewer {
  /** 连着的 Token 的用户名；没有 Token 为 null（只能看、拉取） */
  login: string | null
  /** 能发布、评论、提出异议 */
  canWrite: boolean
  /** 不能的原因（没有 Token、Token 读不出来、没有 public_repo 权限、Token 失效了） */
  writeHint: string | null
  /** 管理员：对作业广场的仓库有 push 权限（能处理所有人的异议、修改、删除） */
  admin: boolean
}

export interface PlazaList {
  /** ok = 读到了；closed = 作业广场还没开放（仓库不存在） */
  state: 'ok' | 'closed'
  /** owner/name */
  repo: string
  /** 仓库在 GitHub 上的地址 */
  repoUrl: string
  /** 新发布的在前（只有还在的） */
  items: PlazaItem[]
  /** 这次没读到（连不上、次数用完了）：显示的是之前读到的，这里是原因 */
  stale: string | null
  /** 什么时候读到的 */
  fetchedAt: string | null
  viewer: PlazaViewer
}

/** 一条异议：提议改成的内容、理由，和处理结果 */
export interface PlazaObjection {
  fields: PlazaFields
  reason: string
  /** 提出时作业广场上那一版的时间（之后又改过的话界面提示一句） */
  base: string | null
  status: 'pending' | 'approved' | 'rejected'
  /** 谁处理的 */
  decidedBy: string | null
  /** 处理之后提出的人在 GitHub 上又改过这条异议：fields 是当时处理的内容（处理结果里记着的），不是评论里现在写的；理由可能也改过 */
  edited: boolean
}

/** 讨论里的一条：普通评论、异议、处理结果（通过 / 拒绝） */
export interface PlazaComment {
  id: number
  author: string
  createdAt: string
  kind: 'comment' | 'objection' | 'decision'
  /** 普通评论：去掉隐藏块后的文字；异议：理由；处理结果：空 */
  text: string
  objection?: PlazaObjection
  decision?: { objection: number; approve: boolean }
}

export interface PlazaDetail {
  item: PlazaItem
  /** 从早到晚 */
  comments: PlazaComment[]
  /** 能处理异议、修改、删除：发布的人或管理员 */
  canModerate: boolean
  /** 这次没读到：显示的是之前读到的，这里是原因 */
  stale: string | null
  viewer: PlazaViewer
}

const ITEM_TAG = 'springsense-plaza'
const OBJECTION_TAG = 'springsense-plaza-objection'
const DECISION_TAG = 'springsense-plaza-decision'
/** 隐藏块里的 JSON 最多这么长（比最长的内容还长不少）；更长的不读 */
const BLOCK_MAX = 20000
const COURSE_RE = /^[A-Za-z0-9_.-]{1,100}$/
/** 自己填的科目名里不能有的：方括号（标题前面的 [科目]）、尖括号、斜杠、换行和别的控制字符 */
const SUBJECT_BAD = /[[\]<>/\\\u0000-\u001f\u007f]/
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/
/** 能处理异议的人发的「通过 / 拒绝」才算：发布的人，或仓库的所有者、协作者（有 push 权限的管理员） */
const TRUSTED_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR']

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 带时区的 ISO 时间，统一写成 UTC；不合法返回 null */
export function plazaIso(v: unknown): string | null {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** owner/name（拼进接口的路径里：只能是 GitHub 仓库名用得到的字符，不能是 . 或 ..） */
export function validPlazaRepo(v: unknown): v is string {
  return typeof v === 'string' && REPO_RE.test(v) && v.split('/').every((s) => s !== '.' && s !== '..')
}

export function validLogin(v: unknown): v is string {
  return typeof v === 'string' && LOGIN_RE.test(v)
}

/** 两个仓库名（owner/name）是不是同一个（不分大小写） */
export function samePlazaRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * 课程在作业广场上的代号：所有同学都一样的课程库仓库名（如 2026-CSF）；没关联课程库（或认不出来）时用自己作业库的名字（fork 默认和课程库同名）。
 * 认不出来返回 null（不能发布）
 */
export function plazaCourseKey(course: { upstreamUrl: string | null; repo: string }): string | null {
  const up = course.upstreamUrl ? parseRepoUrl(course.upstreamUrl) : null
  const key = up?.repo ?? course.repo
  return COURSE_RE.test(key) ? key : null
}

/** 自己填的科目名（没有课程库的作业发布时用）：去掉两头空白后 1–20 个字、没有方括号、尖括号、斜杠和换行；不对返回 null */
export function plazaSubject(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  const n = Array.from(s).length
  return n >= 1 && n <= PLAZA_SUBJECT_MAX && !SUBJECT_BAD.test(s) ? s : null
}

/** 作业广场上一条作业的科目：课程库的仓库名（大家都一样，如 2026-CSF），或者没有课程库时自己填的科目名（如 语文） */
export function validPlazaKey(v: unknown): v is string {
  return typeof v === 'string' && (COURSE_RE.test(v) || plazaSubject(v) === v)
}

export function sameCourseKey(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * 发布、评论、提出异议要 Token（只看、拉取不用）：不能时说原因，能（或看不出来，fine-grained Token 没有 scopes）返回 null。
 * classic Token 要有 public_repo 或 repo 权限
 */
export function plazaWriteHint(g: { hasToken: boolean; tokenUnreadable: boolean; scopes: string[] }): string | null {
  if (g.tokenUnreadable) return '之前保存的 GitHub Token 读不出来了，在设置里重新导入 Token 后才能发布、评论和提出异议'
  if (!g.hasToken) return '在设置里连接 GitHub Token 后才能发布、评论和提出异议（只看和拉取不需要）'
  if (g.scopes.length && !g.scopes.some((s) => s === 'repo' || s === 'public_repo'))
    return '你的 GitHub Token 没有 public_repo 权限，不能在作业广场发布和评论；在设置里换一个勾选了 public_repo（或 repo）的 Token'
  return null
}

/** 能处理异议、修改、删除这一条：发布的人或管理员 */
export function canModerate(viewer: Pick<PlazaViewer, 'login' | 'admin'>, author: string): boolean {
  return !!viewer.login && (viewer.admin || viewer.login.toLowerCase() === author.toLowerCase())
}

/** 评论里的「通过 / 拒绝」算不算数：发布的人发的，或仓库的所有者、协作者发的（GitHub 给每条评论标的 author_association） */
export function trustedDecider(c: { author: string; association: string }, issueAuthor: string): boolean {
  return c.author.toLowerCase() === issueAuthor.toLowerCase() || TRUSTED_ASSOCIATIONS.includes(c.association)
}

// ---------------- 北京时间（#44） ----------------

/** 作业广场上的循环规则 → 看板上的（拉取、跟着改时）：每周的按北京时间算（带上 tz） */
export function manualSchedule(s: ManualSchedule): ManualSchedule {
  return s.kind === 'weekly' ? { kind: 'weekly', weekdays: [...s.weekdays], time: s.time, tz: BEIJING_TZ } : { kind: 'once', deadline: s.deadline }
}

/** 看板上的循环规则 → 作业广场上的（发布、比较时）：每周的换成北京时间的星期几和时间（按下一期那时的时差，星期几可能跟着变），不写 tz */
export function plazaSchedule(s: ManualSchedule, now: Date): ManualSchedule {
  if (s.kind === 'once') return { kind: 'once', deadline: s.deadline }
  const b = convertWeekly(s, BEIJING_TZ, now)
  return { kind: 'weekly', weekdays: b.weekdays, time: b.time }
}

/**
 * 发布本机时间的每周作业、本机又不在北京时间时：说一句作业广场上是北京时间的几点（发布后看板上的这份也按北京时间算，截止的时刻不变）；
 * 不用换返回 null
 */
export function plazaPublishNote(s: ManualSchedule, now: Date): string | null {
  if (s.kind !== 'weekly') return null
  const b = plazaSchedule(s, now)
  if (b.kind !== 'weekly' || (b.time === s.time && b.weekdays.join() === [...s.weekdays].sort((x, y) => x - y).join())) return null
  return `作业广场按北京时间：${scheduleLabel(b)}（就是这台电脑上的${scheduleLabel(s)}）。发布后你看板上的这份也按北京时间算，截止的时刻不变。`
}

/**
 * 能不能删掉讨论里的这一条（#47）：自己发的评论、自己提的还没处理的异议（撤回）能删；管理员（作业广场仓库的 push 权限）什么都能删。
 * 处理过的异议、处理结果只有管理员能删（发布的人也不行）：不然处理过的记录对不上。GitHub 也只让发的人和管理员删
 */
export function canDeleteComment(viewer: Pick<PlazaViewer, 'login' | 'admin' | 'canWrite'>, c: Pick<PlazaComment, 'author' | 'kind' | 'objection'>): boolean {
  if (!viewer.login || !viewer.canWrite) return false
  if (viewer.admin) return true
  if (c.author.toLowerCase() !== viewer.login.toLowerCase() || c.kind === 'decision') return false
  return c.kind === 'comment' || c.objection?.status === 'pending'
}

/** 删这一条就是撤回自己提的、还没处理的异议（按钮、提示说「撤回」） */
export function withdrawsObjection(viewer: Pick<PlazaViewer, 'login'>, c: Pick<PlazaComment, 'author' | 'kind' | 'objection'>): boolean {
  return c.kind === 'objection' && c.objection?.status === 'pending' && !!viewer.login && c.author.toLowerCase() === viewer.login.toLowerCase()
}

/**
 * 删掉讨论里的这条处理结果后，它处理的那条异议会变回待处理：那条异议还在，也没有别的处理结果（讨论里的处理结果都是算数的，见 plazaThread）。
 * 异议已经删掉了、还有别的处理结果时不会（删除前的提示据此说）
 */
export function reopensObjection(comments: Pick<PlazaComment, 'id' | 'kind' | 'decision'>[], c: Pick<PlazaComment, 'id' | 'kind' | 'decision'>): boolean {
  const target = c.kind === 'decision' ? c.decision?.objection : undefined
  if (target === undefined) return false
  return comments.some((x) => x.id === target && x.kind === 'objection') && !comments.some((x) => x.id !== c.id && x.kind === 'decision' && x.decision?.objection === target)
}

/** 不能删时的说明（canDeleteComment 为 false 时） */
export function deleteCommentDenied(c: Pick<PlazaComment, 'kind' | 'objection'>): string {
  if (c.kind === 'decision') return '处理结果只有作业广场的管理员能删除'
  if (c.kind === 'objection' && c.objection?.status !== 'pending') return '这条异议已经处理过了，只有作业广场的管理员能删除'
  return '只能删除自己发的评论（作业广场的管理员能删除所有评论）'
}

// ---------------- 内容的校验 ----------------

/** 循环规则：只认这一版知道的两种，只留认识的字段（别人写的，不原样带着走） */
function readSchedule(v: unknown): ManualSchedule | null {
  if (!isObj(v)) return null
  if (v.kind === 'once') {
    const deadline = plazaIso(v.deadline)
    return deadline ? { kind: 'once', deadline } : null
  }
  if (v.kind === 'weekly') {
    if (typeof v.time !== 'string' || !validTime(v.time) || !Array.isArray(v.weekdays) || !v.weekdays.length || v.weekdays.length > 7) return null
    if (!v.weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return null
    const days = [...new Set(v.weekdays as number[])].sort((a, b) => a - b)
    if (days.length !== v.weekdays.length) return null
    return { kind: 'weekly', weekdays: days, time: v.time }
  }
  return null
}

/** 名称、说明、循环规则：类型、长度都对才要（名称不能空、不能换行；说明的换行统一成 \n） */
export function readPlazaFields(v: unknown): PlazaFields | null {
  if (!isObj(v) || typeof v.title !== 'string' || typeof v.note !== 'string') return null
  const title = v.title.trim()
  if (!title || title.length > MANUAL_TITLE_MAX || /[\r\n]/.test(title)) return null
  const note = v.note.replace(/\r\n?/g, '\n').trim()
  if (note.length > MANUAL_NOTE_MAX) return null
  const schedule = readSchedule(v.schedule)
  return schedule ? { title, note, schedule } : null
}

/** 两份内容哪几项不一样（界面上逐项显示「原来 → 改为」） */
export function changedFields(a: PlazaFields, b: PlazaFields): PlazaFieldKey[] {
  const out: PlazaFieldKey[] = []
  if (a.title !== b.title) out.push('title')
  if (!sameSchedule(a.schedule, b.schedule)) out.push('schedule')
  if (a.note !== b.note) out.push('note')
  return out
}

/**
 * 提出异议的表单是按 seen（打开表单时的内容）填好的，这期间作业又改成了 current：只提自己改了的那几项（和 seen 比），别的照 current——
 * 不把这期间别人改的又改回去（没动过的「说明」不会变成「说明：新的 → 旧的」）
 */
export function rebaseFields(current: PlazaFields, seen: PlazaFields, fields: PlazaFields): PlazaFields {
  const mine = changedFields(seen, fields)
  return {
    title: mine.includes('title') ? fields.title : current.title,
    note: mine.includes('note') ? fields.note : current.note,
    schedule: mine.includes('schedule') ? fields.schedule : current.schedule
  }
}

export const PLAZA_FIELD_LABELS: Record<PlazaFieldKey, string> = { title: '名称', schedule: '截止时间', note: '说明' }

// ---------------- 隐藏块 ----------------

/** JSON 里的 < > & 写成 < 这样：内容里有「-->」也不会提前结束注释（JSON.parse 照样读回来） */
function safeJson(v: unknown): string {
  return JSON.stringify(v).replace(/[<>&]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function hiddenBlock(tag: string, data: unknown): string {
  return `<!-- ${tag} v1 ${safeJson(data)} -->`
}

/** 正文里这个标记的最后一个隐藏块（JSON 对象）；没有、太长、不是 JSON 对象返回 null */
function readBlock(body: unknown, tag: string): Record<string, unknown> | null {
  if (typeof body !== 'string') return null
  const re = new RegExp(`<!-- ${tag} v1 ([^\\n]*?) -->`, 'g')
  let last: string | null = null
  for (const m of body.matchAll(re)) last = m[1]
  if (last === null || last.length > BLOCK_MAX) return null
  try {
    const v: unknown = JSON.parse(last)
    return isObj(v) ? v : null
  } catch {
    return null
  }
}

/** 去掉所有隐藏块（普通评论显示的文字）：一直去到没有为止（嵌套着写的，去掉里面那个后外面的会拼成一个完整的） */
export function stripHiddenBlocks(body: string): string {
  let out = body
  for (let prev = ''; prev !== out; ) {
    prev = out
    out = out.replace(/<!-- springsense-plaza[a-z-]* v\d+ [^\n]*? -->/g, '')
  }
  return out.trim()
}

/** issue 正文里的作业；没有、不对的返回 null（这一条不显示） */
export function parseItemBlock(body: unknown): PlazaBlock | null {
  const raw = readBlock(body, ITEM_TAG)
  if (!raw || !validPlazaKey(raw.course)) return null
  const fields = readPlazaFields(raw)
  const updatedAt = plazaIso(raw.updatedAt)
  return fields && updatedAt ? { course: raw.course, ...fields, updatedAt } : null
}

export interface ParsedObjection {
  fields: PlazaFields
  reason: string
  base: string | null
}

/** 评论里的异议；不是异议、内容不对返回 null（当普通评论显示） */
export function parseObjection(body: unknown): ParsedObjection | null {
  const raw = readBlock(body, OBJECTION_TAG)
  if (!raw || typeof raw.reason !== 'string') return null
  const fields = readPlazaFields(raw)
  const reason = raw.reason.replace(/\r\n?/g, '\n').trim()
  if (!fields || !reason || reason.length > PLAZA_REASON_MAX) return null
  return { fields, reason, base: plazaIso(raw.base) }
}

/** 评论里的处理结果（通过 / 拒绝哪条异议，处理的是什么内容）；不是返回 null */
export function parseDecision(body: unknown): { objection: number; approve: boolean; fields: PlazaFields } | null {
  const raw = readBlock(body, DECISION_TAG)
  if (!raw || !Number.isSafeInteger(raw.objection) || (raw.objection as number) <= 0) return null
  if (raw.decision !== 'approved' && raw.decision !== 'rejected') return null
  const fields = readPlazaFields(raw.fields)
  return fields ? { objection: raw.objection as number, approve: raw.decision === 'approved', fields } : null
}

// ---------------- 写到 GitHub 上的正文 ----------------

const pad = (n: number): string => String(n).padStart(2, '0')

/** 按北京时间写（作业广场上的时间都是北京时间）：「2026年11月20日 21:00（北京时间）」/「每周四 21:00（北京时间）」 */
export function plazaScheduleText(s: ManualSchedule): string {
  if (s.kind === 'weekly') return `${scheduleLabel(s)}（北京时间）`
  const d = new Date(Date.parse(s.deadline) + 8 * 3600e3)
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}（北京时间）`
}

/** 放进代码块：里面的字不会被当成 Markdown、HTML，@ 也不会去提醒别人；围栏比里面最长的一串 ` 还长 */
function codeBlock(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}text\n${text}\n${fence}`
}

/** issue 的标题：前面带上课程（在 GitHub 网页上按课程看得出来；GitHub 的标题最多 256 个字） */
export function plazaIssueTitle(b: Pick<PlazaBlock, 'course' | 'title'>): string {
  return Array.from(`[${b.course}] ${b.title}`).slice(0, 250).join('')
}

/** issue 的正文：给在 GitHub 网页上看的说明 + 隐藏块 */
export function plazaItemBody(b: PlazaBlock): string {
  return [
    `**科目**：${b.course}`,
    '',
    `**截止**：${plazaScheduleText(b.schedule)}`,
    ...(b.note ? ['', codeBlock(b.note)] : []),
    '',
    '---',
    '由 SpringSense Homework 发布到作业广场。在应用左侧的「作业广场」里可以把它拉取到自己的看板、参与讨论、提出异议。请不要手动修改下面这行隐藏的数据。',
    hiddenBlock(ITEM_TAG, { course: b.course, title: b.title, note: b.note, schedule: b.schedule, updatedAt: b.updatedAt })
  ].join('\n')
}

/** 异议的评论：给在网页上看的「原来 → 改为」和理由 + 隐藏块 */
export function plazaObjectionBody(current: PlazaFields & { updatedAt: string }, fields: PlazaFields, reason: string): string {
  const keys = changedFields(current, fields)
  const show = (k: PlazaFieldKey, f: PlazaFields): string => (k === 'schedule' ? plazaScheduleText(f.schedule) : f[k] || '（空）')
  const lines = keys.map((k) => `${PLAZA_FIELD_LABELS[k]}：\n  原来：${show(k, current).replace(/\n/g, '\n        ')}\n  改为：${show(k, fields).replace(/\n/g, '\n        ')}`)
  return [
    `**提出异议**：建议修改${keys.map((k) => PLAZA_FIELD_LABELS[k]).join('、')}`,
    '',
    codeBlock([...lines, `理由：${reason}`].join('\n')),
    '',
    '发布这条作业的人或管理员可以在 SpringSense Homework 的「作业广场」里通过或拒绝。',
    hiddenBlock(OBJECTION_TAG, { title: fields.title, note: fields.note, schedule: fields.schedule, reason, base: current.updatedAt })
  ].join('\n')
}

/** 处理结果的评论（不 @ 提出的人，只给那条异议的链接）。fields：处理的是异议里的什么内容（提出的人之后在 GitHub 上改了异议也看得出来） */
export function plazaDecisionBody(repo: string, issue: number, objection: number, approve: boolean, fields: PlazaFields): string {
  const url = plazaCommentUrl(repo, issue, objection)
  return [
    approve ? `已通过这条异议：${url}，作业已经按它修改。` : `没有通过这条异议：${url}`,
    hiddenBlock(DECISION_TAG, { objection, decision: approve ? 'approved' : 'rejected', fields: { title: fields.title, note: fields.note, schedule: fields.schedule } })
  ].join('\n')
}

/** GitHub 上一条评论的地址 */
export function plazaCommentUrl(repo: string, issue: number, comment: number): string {
  return `https://github.com/${repo}/issues/${issue}#issuecomment-${comment}`
}

// ---------------- 读 GitHub 返回的 JSON ----------------

/** GitHub 接口返回的一个 issue → 一条作业；不是作业（PR、没有隐藏块、内容不对）返回 null */
export function plazaItemFromIssue(raw: unknown, repo: string): PlazaItem | null {
  if (!isObj(raw) || raw.pull_request !== undefined) return null
  const user = raw.user
  const number = raw.number
  if (!Number.isSafeInteger(number) || (number as number) <= 0 || !isObj(user) || !validLogin(user.login)) return null
  if (raw.state !== 'open' && raw.state !== 'closed') return null
  const block = parseItemBlock(raw.body)
  const createdAt = plazaIso(raw.created_at)
  if (!block || !createdAt) return null
  const comments = Number.isSafeInteger(raw.comments) && (raw.comments as number) >= 0 ? (raw.comments as number) : 0
  return { ...block, number: number as number, url: `https://github.com/${repo}/issues/${number}`, author: user.login, createdAt, comments, state: raw.state }
}

/** GitHub 接口返回的一条评论；格式不对返回 null（不显示） */
export function plazaRawComment(raw: unknown): { id: number; author: string; association: string; createdAt: string; body: string } | null {
  if (!isObj(raw) || !Number.isSafeInteger(raw.id) || (raw.id as number) <= 0 || !isObj(raw.user) || !validLogin(raw.user.login)) return null
  const createdAt = plazaIso(raw.created_at)
  if (!createdAt || typeof raw.body !== 'string') return null
  return { id: raw.id as number, author: raw.user.login, association: typeof raw.author_association === 'string' ? raw.author_association : 'NONE', createdAt, body: raw.body }
}

/**
 * 一条作业下面的评论 → 讨论（异议带上处理结果：发布的人或管理员最后一次的通过 / 拒绝）。普通评论的文字最多留 PLAZA_COMMENT_MAX 的两倍。
 * 处理之后提出的人在 GitHub 上又改了异议（和处理结果里记着的内容不一样）：显示当时处理的内容，标上 edited
 */
export function plazaThread(rawComments: unknown[], issueAuthor: string): PlazaComment[] {
  const list = rawComments.map(plazaRawComment).filter((c): c is NonNullable<typeof c> => !!c)
  const decided = new Map<number, { approve: boolean; by: string; fields: PlazaFields }>()
  for (const c of list) {
    const d = parseDecision(c.body)
    if (d && trustedDecider(c, issueAuthor)) decided.set(d.objection, { approve: d.approve, by: c.author, fields: d.fields })
  }
  return list.map((c): PlazaComment => {
    const base = { id: c.id, author: c.author, createdAt: c.createdAt }
    const o = parseObjection(c.body)
    if (o) {
      const d = decided.get(c.id)
      const edited = !!d && changedFields(d.fields, o.fields).length > 0
      const status = d ? (d.approve ? 'approved' : 'rejected') : 'pending'
      return { ...base, kind: 'objection', text: o.reason, objection: { ...o, fields: edited ? d.fields : o.fields, status, decidedBy: d?.by ?? null, edited } }
    }
    const d = parseDecision(c.body)
    if (d && trustedDecider(c, issueAuthor)) return { ...base, kind: 'decision', text: '', decision: { objection: d.objection, approve: d.approve } }
    return { ...base, kind: 'comment', text: Array.from(stripHiddenBlocks(c.body)).slice(0, PLAZA_COMMENT_MAX * 2).join('') }
  })
}
