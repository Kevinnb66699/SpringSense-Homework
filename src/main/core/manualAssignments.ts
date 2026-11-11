// 手动添加的作业（看板上「添加作业」）：标题、说明、属于哪门课、一次性或每周循环，以及完成了哪几期（每一期怎么排见 shared/manualAssignments.ts）。
// 单独存在 userData/manual-assignments.json（写法同备忘录的 memos.json）：热更新退回的旧版本完全不碰这个文件。
// 属于某门课的可以在那门课的作业库里建一个文件夹（第一次「打开」时），在作业工作区里写、提交并推送（ManualFolder）。
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  convertedTime,
  cycleKey,
  cycles,
  keyTime,
  MANUAL_FOLDER_MAX,
  MANUAL_NOTE_MAX,
  MANUAL_TITLE_MAX,
  manualCards,
  manualFolderName,
  nextDeadline,
  sameSchedule,
  scheduleZone,
  validCycleKey,
  validTime,
  validTimeZone,
  type ManualAssignment,
  type ManualAssignmentInput,
  type ManualFolder,
  type ManualSchedule,
  type PlazaLink
} from '@shared/manualAssignments'
import { validPlazaRepo } from '@shared/plaza'
import type { Course } from '@shared/types'
import { withWorktreeLock, type AppContext } from './context'
import { UserError } from './errors'
import { notifyRepoChanged, requireRepoCourse } from './files'
import { revParse } from './repo'

interface ManualData {
  /** 文件的版本：以后的版本写的（大于 1）照原样写回去，不改小 */
  version: number
  items: ManualAssignment[]
  /** 这一版认不出来的作业（以后的版本加的循环方式等）：不显示，原样写回去（热更新退回这一版时不丢） */
  unknown: unknown[]
  /** 文件里别的顶层字段（以后的版本加的）：原样写回去 */
  extra: Record<string, unknown>
}

/** 每个作业最多记这么多期的完成记录（最早的先丢；看板上的历史只显示最近 10 期） */
const DONE_MAX = 100

const fresh = (): ManualData => ({ version: 1, items: [], unknown: [], extra: {} })
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const stores = new WeakMap<AppContext, ManualData>()

function storeFile(ctx: AppContext): string {
  return join(ctx.paths.userData, 'manual-assignments.json')
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/** 带时区的 ISO 时间，统一写成 UTC（toISOString）；不合法返回 null */
function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** 循环规则：不合法返回 null。里面不认识的字段（以后的版本加的）原样留着；每周的时区（tz）认不得就不要（按本机时间，和旧版本一样） */
function readSchedule(v: unknown): ManualSchedule | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const s = v as Record<string, unknown>
  if (s.kind === 'once') {
    const deadline = isoOrNull(s.deadline)
    return deadline ? ({ ...s, kind: 'once', deadline } as ManualSchedule) : null
  }
  if (s.kind === 'weekly') {
    if (typeof s.time !== 'string' || !validTime(s.time) || !Array.isArray(s.weekdays)) return null
    const days = [...new Set(s.weekdays)]
    if (!days.length || !days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)) return null
    const out = { ...s, kind: 'weekly', weekdays: (days as number[]).sort((a, b) => a - b), time: s.time } as ManualSchedule & { tz?: unknown }
    if (!validTimeZone(out.tz)) delete out.tz
    return out
  }
  return null
}

/** 文件里的一个：每一项都校验，改坏的那个不要，其余照常。不认识的字段（以后的版本加的）原样留着 */
function readItem(raw: unknown): ManualAssignment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const schedule = readSchedule(r.schedule)
  const createdAt = isoOrNull(r.createdAt)
  if (typeof r.id !== 'string' || !r.id || typeof r.title !== 'string' || !schedule || !createdAt) return null
  const done: Record<string, string> = {}
  if (r.done && typeof r.done === 'object' && !Array.isArray(r.done))
    for (const [k, v] of Object.entries(r.done as Record<string, unknown>)) {
      const at = isoOrNull(v)
      if (validCycleKey(k) && at) done[k] = at
    }
  const carried = typeof r.carried === 'string' && validCycleKey(r.carried) ? r.carried : null
  const item = {
    ...r,
    id: r.id,
    title: r.title,
    note: typeof r.note === 'string' ? r.note : '',
    courseId: typeof r.courseId === 'string' && r.courseId ? r.courseId : null,
    schedule,
    since: isoOrNull(r.since) ?? createdAt,
    done,
    createdAt,
    updatedAt: isoOrNull(r.updatedAt) ?? createdAt
  } as ManualAssignment
  if (carried) item.carried = carried
  else delete item.carried
  const folder = readFolder(r.folder, item.courseId)
  if (folder) item.folder = folder
  else delete item.folder
  const plaza = readPlazaLink(r.plaza)
  if (plaza) item.plaza = plaza
  else delete item.plaza
  return item
}

/** 和作业广场上哪一条连着：格式不对的不要（当作没连着）。里面不认识的字段（以后的版本加的）原样留着 */
function readPlazaLink(v: unknown): PlazaLink | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const p = v as Record<string, unknown>
  const updatedAt = isoOrNull(p.updatedAt)
  if (!validPlazaRepo(p.repo) || !Number.isSafeInteger(p.number) || (p.number as number) <= 0 || !updatedAt) return null
  const link = { ...p, repo: p.repo, number: p.number as number, updatedAt } as PlazaLink
  const changedAt = isoOrNull(p.changedAt)
  if (changedAt) link.changedAt = changedAt
  else delete link.changedAt
  return link
}

/** 作业库里的文件夹：不是现在这门课的（在热更新退回的旧版本里改了课，旧版本原样留着它）、名字不对的不要 */
function readFolder(v: unknown, courseId: string | null): ManualFolder | null {
  if (!courseId || !v || typeof v !== 'object' || Array.isArray(v)) return null
  const f = v as Record<string, unknown>
  if (f.courseId !== courseId || typeof f.dir !== 'string' || !f.dir || manualFolderName(f.dir) !== f.dir || typeof f.created !== 'boolean') return null
  return { ...f, courseId, dir: f.dir, created: f.created } as ManualFolder
}

/**
 * 坏了的文件另存为 .bak（已经有 .bak 就另起一个名字），然后从空的开始。
 * 改名不行就把读到的内容原样写一份；连这也不行就不往下走（抛错、不缓存）：没留底之前不能用空的覆盖它
 */
function setAside(file: string, buf: Buffer, err: unknown): void {
  const bak = existsSync(`${file}.bak`) ? `${file}.${Date.now()}.bak` : `${file}.bak`
  try {
    renameSync(file, bak)
  } catch {
    try {
      writeFileSync(bak, buf)
    } catch (e) {
      throw new UserError('手动添加的作业的文件坏了，也没能另存一份，请稍后再试', errText(e))
    }
  }
  console.error(`[manual] ${file} 读不出来，已另存为 ${bak}，从空的开始:`, err)
}

function parse(file: string, buf: Buffer): ManualData {
  try {
    const raw = JSON.parse(buf.toString('utf8')) as Record<string, unknown> | null
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('不是手动作业的文件')
    const { version, items, ...extra } = raw
    const data: ManualData = { ...fresh(), extra }
    if (typeof version === 'number' && Number.isInteger(version) && version > 1) data.version = version
    const seen = new Set<string>()
    for (const r of items as unknown[]) {
      const item = readItem(r)
      const id = (r as { id?: unknown } | null)?.id
      if (item && !seen.has(item.id)) {
        seen.add(item.id)
        data.items.push(item)
      } else if (!item && typeof id === 'string' && id && !seen.has(id)) {
        // 认不出来但有编号的（以后的版本写的）：留着写回去
        seen.add(id)
        data.unknown.push(r)
      }
    }
    return data
  } catch (err) {
    setAside(file, buf, err)
    return fresh()
  }
}

function load(ctx: AppContext): ManualData {
  const cached = stores.get(ctx)
  if (cached) return cached
  const file = storeFile(ctx)
  let buf: Buffer | null = null
  try {
    buf = readFileSync(file)
  } catch (err) {
    // 还没有这个文件就是还没加过。别的读不出来（被别的程序占着）多半一会儿就好：不当成坏文件、不缓存，更不能从空的开始再保存
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new UserError('手动添加的作业暂时读不出来，请稍后再试', errText(err))
  }
  const data = buf ? parse(file, buf) : fresh()
  stores.set(ctx, data)
  return data
}

/** 先写文件（临时文件 + 改名），写成功了才换掉内存里的 */
function save(ctx: AppContext, data: ManualData): void {
  const file = storeFile(ctx)
  try {
    mkdirSync(ctx.paths.userData, { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ ...data.extra, version: data.version, items: [...data.items, ...data.unknown] }), 'utf8')
    renameSync(`${file}.tmp`, file)
  } catch (err) {
    throw new UserError('没能保存到这台电脑上', errText(err))
  }
  stores.set(ctx, data)
  ctx.emit({ type: 'manual-assignments-changed' })
}

/** 全部手动作业（新建的在前）；看板按当前时间算出每一期的卡片 */
export function listManualAssignments(ctx: AppContext): ManualAssignment[] {
  return [...load(ctx).items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** 校验填的内容，规范化（标题去掉换行和首尾空白，每周的星期几去重排好、截止时间写成 UTC）。keepCourse：修改时原来的课（课已经移除了也可以不改） */
function cleanInput(ctx: AppContext, input: unknown, keepCourse?: string | null): ManualAssignmentInput {
  if (!input || typeof input !== 'object') throw new UserError('作业的格式不对')
  const i = input as Record<string, unknown>
  if (typeof i.title !== 'string') throw new UserError('作业的格式不对')
  const title = i.title.replace(/[\r\n]+/g, ' ').trim()
  if (!title) throw new UserError('请填写作业名称')
  if (title.length > MANUAL_TITLE_MAX) throw new UserError(`作业名称最多 ${MANUAL_TITLE_MAX} 个字`)
  const note = typeof i.note === 'string' ? i.note.replace(/\r\n?/g, '\n').trim() : ''
  if (note.length > MANUAL_NOTE_MAX) throw new UserError(`说明最多 ${MANUAL_NOTE_MAX} 个字`)
  const courseId = i.courseId === null || i.courseId === undefined || i.courseId === '' ? null : i.courseId
  if (courseId !== null && (typeof courseId !== 'string' || (courseId !== keepCourse && !ctx.config.course(courseId)))) throw new UserError('找不到这门课')
  const schedule = readSchedule(i.schedule)
  if (!schedule) {
    const s = i.schedule as { kind?: unknown; weekdays?: unknown } | undefined
    throw new UserError(s?.kind === 'weekly' && Array.isArray(s.weekdays) && !s.weekdays.length ? '请选择每周哪几天截止' : '截止时间的格式不对')
  }
  // 作业库里的文件夹名：去掉不能用的字符；剩下空的 = 没填（用作业名称）
  const folder = typeof i.folder === 'string' ? manualFolderName(i.folder) : undefined
  return { title, note, courseId, schedule, ...(folder !== undefined ? { folder } : {}) }
}

/**
 * 修改后的作业库文件夹：不属于任何课了就没有；改了课就不算原来的了（建好的文件夹留在原来的作业库里，不删）；
 * 建好了的不改名；还没建好的用填的名字（name 为 undefined = 没传，照原样；'' = 用作业名称）
 */
function nextFolder(cur: ManualFolder | undefined, courseId: string | null, name: string | undefined): ManualFolder | undefined {
  if (!courseId) return undefined
  const same = cur?.courseId === courseId ? cur : undefined
  if (same?.created || name === undefined) return same
  return name ? { courseId, dir: name, created: false } : undefined
}

/** plaza：从作业广场拉取的（和那里的哪一条连着） */
export function createManualAssignment(ctx: AppContext, input: ManualAssignmentInput, plaza?: PlazaLink): ManualAssignment {
  const { folder: name, ...clean } = cleanInput(ctx, input)
  const now = ctx.now().toISOString()
  const item: ManualAssignment = { id: `m-${randomUUID()}`, ...clean, since: now, done: {}, createdAt: now, updatedAt: now }
  const folder = nextFolder(undefined, clean.courseId, name)
  if (folder) item.folder = folder
  if (plaza) item.plaza = plaza
  const data = load(ctx)
  save(ctx, { ...data, items: [...data.items, item] })
  return item
}

function requireItem(data: ManualData, id: unknown): ManualAssignment {
  const item = typeof id === 'string' ? data.items.find((m) => m.id === id) : undefined
  if (!item) throw new UserError('找不到这个作业，可能已经删掉了')
  return item
}

/**
 * 改内容。改了循环规则（或一次性的截止时间）就从现在开始重新算期；以前的完成记录留着（在历史里，对得上的期还算完成）：
 * - 每周改成每周（改时间、加减几天）时，上一期过了截止时间还没完成的照样留在看板上（carried），直到点完成；一次性的改截止时间（延期了）不留旧的；
 * - 这一期已经提前完成了（还没到截止时间）：完成记录挪到新规则的第一期上（改了时间、老师延期，这一期的作业还是做完了）；
 *   改成的一次性截止时间已经过了也挪过去（不丢）；
 * - 一次性和每周互相改：完成记录换成新规则的标识（同一个时刻还算同一期）
 */
export function updateManualAssignment(ctx: AppContext, id: string, input: ManualAssignmentInput): ManualAssignment {
  const data = load(ctx)
  const cur = requireItem(data, id)
  const { folder: name, ...clean } = cleanInput(ctx, input, cur.courseId)
  const next = revise(cur, clean, name, ctx.now())
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  return next
}

/** 改成填的内容（规则见 updateManualAssignment），不保存。follow：跟着作业广场改（见 followPlaza） */
function revise(cur: ManualAssignment, clean: Omit<ManualAssignmentInput, 'folder'>, name: string | undefined, now: Date, follow = false): ManualAssignment {
  const same = sameSchedule(cur.schedule, clean.schedule)
  // 规则没变：用存着的（里面可能有以后的版本加的字段）
  const next: ManualAssignment = { ...cur, ...clean, schedule: same ? cur.schedule : clean.schedule, updatedAt: now.toISOString() }
  const folder = nextFolder(cur.folder, clean.courseId, name)
  if (folder) next.folder = folder
  else delete next.folder
  if (!same) {
    next.since = now.toISOString()
    const cards = manualCards(cur, now)
    const overdue = cur.schedule.kind === 'weekly' && clean.schedule.kind === 'weekly' ? cards.find((c) => c.state === 'overdue') : undefined
    if (overdue) next.carried = cycleKey(clean.schedule, new Date(overdue.deadline))
    else delete next.carried
    let marks = { ...cur.done }
    // 要挪到新规则第一期上的完成记录：提前完成的这一期；跟着作业广场改一次性作业的截止时间时，完成了的就算（截止时间过了也算：同一个作业只是改了时间）
    const onceToOnce = follow && cur.schedule.kind === 'once' && clean.schedule.kind === 'once'
    const early = cards.find((c) => c.state === 'done' && !c.legacy && (onceToOnce || Date.parse(c.deadline) > now.getTime()))
    // 改成的一次性截止时间已经过了：挪到它上面（不然完成记录就没了）
    const first = nextDeadline(clean.schedule, now) ?? (clean.schedule.kind === 'once' ? new Date(clean.schedule.deadline) : null)
    if (early) delete marks[early.cycle]
    // 换了一次性 / 每周，或者换了时区（本机时间 → 北京时间）：完成记录按时刻换成新规则的标识
    if (cur.schedule.kind !== clean.schedule.kind || scheduleZone(cur.schedule) !== scheduleZone(clean.schedule)) marks = rekey(marks, cur.schedule, clean.schedule)
    if (early?.doneAt && first) marks[cycleKey(clean.schedule, first)] = early.doneAt
    next.done = marks
  }
  return next
}

/** 完成记录（期的标识 → 完成时间）换成另一个规则的标识：同一个时刻还是同一期（本机时间的周四 06:00 = 北京时间的周四 22:00） */
function rekey(marks: Record<string, string>, from: ManualSchedule, to: ManualSchedule): Record<string, string> {
  return Object.fromEntries(
    Object.entries(marks).map(([k, v]) => {
      const t = keyTime(k, scheduleZone(from))
      return [t ? cycleKey(to, t) : k, v]
    })
  )
}

/**
 * 发布到作业广场之后：和那里的这一条连着。schedule：作业广场上的循环规则（每周的按北京时间，见 shared/plaza.ts 的 manualSchedule）——
 * 本机时间的每周作业换成按北京时间算的这一份（同一个时刻截止，不算改了循环规则），之后跟着作业广场改时对得上。
 * 以前的每一期、since、完成记录、留下的那一期按 convertedTime 换（本机有夏令时、时差变之前完成的那几期还对得上同一期，不会变回没完成）
 */
export function linkManualToPlaza(ctx: AppContext, id: string, link: PlazaLink, schedule?: ManualSchedule): ManualAssignment {
  const data = load(ctx)
  const cur = requireItem(data, id)
  const next: ManualAssignment = { ...cur, plaza: link }
  if (schedule && cur.schedule.kind === 'weekly' && schedule.kind === 'weekly' && !sameSchedule(cur.schedule, schedule)) {
    const now = ctx.now()
    const from = cur.schedule
    const move = (t: Date): Date => convertedTime(t, from, scheduleZone(schedule), now)
    const key = (k: string): string => {
      const t = keyTime(k, scheduleZone(from))
      return t ? cycleKey(schedule, move(t)) : k
    }
    next.schedule = schedule
    next.since = move(new Date(cur.since)).toISOString()
    next.done = Object.fromEntries(Object.entries(cur.done).map(([k, v]) => [key(k), v]))
    if (cur.carried) next.carried = key(cur.carried)
    next.updatedAt = now.toISOString()
  }
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  return next
}

/**
 * 这一版之前拉取、发布的副本（#44）：每周的按本机时间存着，作业广场上的却是北京时间。ids：星期几和时间和作业广场上那条一样的这几个，
 * 改成按北京时间（tz）算——还是「周四 21:00 那期」，完成记录、留下的那一期照旧（标识是墙上的日期时间）；在北京的电脑上截止的时刻不变。返回改了几个
 */
export function zoneManualCopies(ctx: AppContext, ids: string[], tz: string): number {
  if (!validTimeZone(tz)) return 0
  const data = load(ctx)
  const hit = new Set(data.items.filter((m) => ids.includes(m.id) && m.schedule.kind === 'weekly' && !scheduleZone(m.schedule)).map((m) => m.id))
  if (!hit.size) return 0
  const now = ctx.now().toISOString()
  save(ctx, { ...data, items: data.items.map((m) => (hit.has(m.id) ? { ...m, schedule: { ...m.schedule, tz } as ManualSchedule, updatedAt: now } : m)) })
  return hit.size
}

/**
 * 作业广场上连着的那条改了：名称、说明、循环规则跟着改（和「编辑」里改一样：完成记录照旧，改了循环规则从现在开始算期），课和文件夹不动，记下跟到了哪一版。
 * 一次性的作业已经完成了（截止时间过了也算）：完成记录跟着挪到新的截止时间上，不变回没完成。
 * 一次保存；这期间删掉了、不再连着这一条、内容不合法的跳过。返回改了几个
 */
export function followPlaza(ctx: AppContext, changes: { id: string; title: string; note: string; schedule: ManualSchedule; link: PlazaLink }[]): number {
  const data = load(ctx)
  const now = ctx.now()
  const next = new Map<string, ManualAssignment>()
  for (const c of changes) {
    const cur = data.items.find((m) => m.id === c.id)
    if (!cur || cur.plaza?.number !== c.link.number || cur.plaza.repo.toLowerCase() !== c.link.repo.toLowerCase()) continue
    let clean: ManualAssignmentInput
    try {
      clean = cleanInput(ctx, { title: c.title, note: c.note, courseId: cur.courseId, schedule: c.schedule }, cur.courseId)
    } catch {
      continue
    }
    next.set(cur.id, { ...revise(cur, clean, undefined, now, true), plaza: c.link })
  }
  if (next.size) save(ctx, { ...data, items: data.items.map((m) => next.get(m.id) ?? m) })
  return next.size
}

/** 作业广场上的那条删掉了：和它连着的不再连着（作业本身、完成记录照旧）。返回改了几个 */
export function unlinkPlaza(ctx: AppContext, repo: string, number: number): number {
  const data = load(ctx)
  const linked = (m: ManualAssignment): boolean => m.plaza?.number === number && m.plaza.repo.toLowerCase() === repo.toLowerCase()
  const hit = data.items.filter(linked).length
  if (!hit) return 0
  save(ctx, {
    ...data,
    items: data.items.map((m) => {
      if (!linked(m)) return m
      const next = { ...m }
      delete next.plaza
      return next
    })
  })
  return hit
}

/** 已经删掉了也算成功。作业库里建好的文件夹不删（里面可能有你写的、已经提交的东西） */
export function deleteManualAssignment(ctx: AppContext, id: string): void {
  const data = load(ctx)
  if (!data.items.some((m) => m.id === id)) return
  save(ctx, { ...data, items: data.items.filter((m) => m.id !== id) })
}

/**
 * 完成 / 撤销完成某一期（cycle：卡片上的 cycle，见 cycleKey）。只能完成已经开始了的期（不能提前完成以后的）；
 * 撤销可以是历史里任何一条完成记录（包括改循环规则之前的）
 */
export function setManualDone(ctx: AppContext, id: string, cycle: string, done: boolean): ManualAssignment {
  if (typeof cycle !== 'string' || !validCycleKey(cycle) || typeof done !== 'boolean') throw new UserError('作业的格式不对')
  const data = load(ctx)
  const cur = requireItem(data, id)
  const now = ctx.now()
  const known = cycles(cur, now).some((d) => cycleKey(cur.schedule, d) === cycle) || (!done && !!cur.done[cycle])
  if (!known) throw new UserError('这一期已经不在了（可能改过循环规则），请刷新看板')
  if (!!cur.done[cycle] === done) return cur
  const marks = { ...cur.done }
  if (done) marks[cycle] = now.toISOString()
  else delete marks[cycle]
  // 只留最近的一些期
  const at = (k: string): number => keyTime(k, scheduleZone(cur.schedule))?.getTime() ?? 0
  const keep = Object.keys(marks)
    .sort((a, b) => at(a) - at(b))
    .slice(-DONE_MAX)
  const next: ManualAssignment = { ...cur, done: Object.fromEntries(keep.map((k) => [k, marks[k]])), updatedAt: now.toISOString() }
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  return next
}

/** 这门课里已经建好文件夹的手动作业：文件夹名 → 作业（扫描作业时用）。文件暂时读不出来（被别的程序占着）时当作没有 */
export function manualFolders(ctx: AppContext, courseId: string): Map<string, ManualAssignment> {
  let items: ManualAssignment[]
  try {
    items = load(ctx).items
  } catch (err) {
    console.error('[manual] 读手动添加的作业失败:', err)
    return new Map()
  }
  return new Map(items.filter((m) => m.courseId === courseId && m.folder?.created).map((m) => [m.folder!.dir, m]))
}

/** 文件夹里的 README.md：作业名称和说明（git 不能提交空文件夹） */
function folderReadme(m: ManualAssignment): string {
  return `# ${m.title}\n${m.note ? `\n${m.note}\n` : ''}`
}

/**
 * 新建文件夹不能用的名字（不区分大小写）：课程库（老师的作业）和作业库（包括在别的电脑上推上去、这里还没合并的）里已有的顶层文件夹、文件，
 * 本地仓库里的，别的手动作业的文件夹
 */
async function takenNames(ctx: AppContext, course: Course, items: ManualAssignment[], id: string): Promise<Set<string>> {
  const cwd = course.localPath
  const upstream = `upstream/${course.upstreamBranch}`
  const origin = `origin/${course.branch}`
  const refs = [
    'HEAD',
    ...((await revParse(ctx, cwd, origin)) ? [origin] : []),
    ...(course.upstreamUrl && (await revParse(ctx, cwd, upstream)) ? [upstream] : [])
  ]
  const names: string[] = readdirSync(cwd)
  for (const ref of refs) {
    const r = await ctx.git.run(['ls-tree', '--name-only', '-z', ref], { cwd })
    if (r.exitCode === 0) names.push(...r.stdout.split('\0'))
  }
  for (const m of items) if (m.id !== id && m.courseId === course.id && m.folder?.created) names.push(m.folder.dir)
  return new Set(names.filter(Boolean).map((n) => n.toLowerCase()))
}

/** names 里被作业库的 .gitignore 忽略的文件夹（里面的 README.md 和你写的文件都提交不了）。check-ignore 不认 --literal-pathspecs（名字里没有 : 开头的写法，关掉也一样） */
async function ignoredNames(ctx: AppContext, cwd: string, names: string[]): Promise<Set<string>> {
  const r = await ctx.git.run(['--no-literal-pathspecs', 'check-ignore', '--stdin', '-z'], { cwd, stdin: names.map((n) => `${n}/README.md\0`).join('') })
  // 退出码 1 = 一个都没有被忽略
  return new Set(r.exitCode === 0 ? r.stdout.split('\0').filter(Boolean).map((p) => p.slice(0, -'/README.md'.length)) : [])
}

/**
 * 「打开」：这个手动作业在它那门课的作业库里的文件夹，第一次打开时建好，放一个写着作业名称和说明的 README.md。
 * 名字用填的（没填用作业名称）；和课程库、作业库里已有的重名（老师的作业、你自己的文件夹）或者被 .gitignore 忽略了就加 -2、-3。
 * 建好了的再打开还是它（被删掉了就重新建）。返回课程和文件夹名，界面打开作业工作区
 */
export async function openManualFolder(ctx: AppContext, id: string): Promise<{ courseId: string; dir: string }> {
  const courseId = requireItem(load(ctx), id).courseId
  if (!courseId) throw new UserError('这个作业不属于任何课，没有作业库可以放文件。先在「编辑」里选一门课')
  let wrote = false
  const dir = await withWorktreeLock(ctx, courseId, async () => {
    // 按最新的：等锁、等 git 的时候可能又改过（点了完成、新建了作业、改了内容或属于哪门课）
    const latest = (): { data: ManualData; cur: ManualAssignment } => {
      const data = load(ctx)
      const cur = requireItem(data, id)
      if (cur.courseId !== courseId) throw new UserError('这个作业刚改了属于哪门课，请再点一次「打开」')
      return { data, cur }
    }
    const first = latest()
    const course = requireRepoCourse(ctx, courseId)
    const create = (m: ManualAssignment, name: string): void => {
      try {
        mkdirSync(join(course.localPath, name), { recursive: true })
        writeFileSync(join(course.localPath, name, 'README.md'), folderReadme(m), { flag: 'wx' })
      } catch (err) {
        throw new UserError('没能在作业库里建这个文件夹', errText(err))
      }
      wrote = true
    }
    const folder = first.cur.folder
    if (folder?.created) {
      if (!existsSync(join(course.localPath, folder.dir))) create(first.cur, folder.dir)
      return folder.dir
    }
    const base = folder?.dir || manualFolderName(first.cur.title) || '我的作业'
    // 同一门课的手动作业都在这把锁里建文件夹：别的手动作业的文件夹按刚才读到的就行
    const taken = await takenNames(ctx, course, first.data.items, id)
    // 加了 -2 也不超过 80 个字（超过的话下次读出来就不认了）
    const suffixed = (n: number): string => (n < 2 ? base : `${Array.from(base).slice(0, MANUAL_FOLDER_MAX - `-${n}`.length).join('')}-${n}`)
    // 没重名的前 10 个名字，一起问 git 哪些被忽略了
    const names: string[] = []
    for (let n = 1; names.length < 10; n++) if (!taken.has(suffixed(n).toLowerCase())) names.push(suffixed(n))
    const ignored = await ignoredNames(ctx, course.localPath, names)
    const name = names.find((n) => !ignored.has(n))
    if (!name) throw new UserError(`作业库的 .gitignore 忽略了「${base}」这样的文件夹（放在里面的文件提交不了），请在「编辑」里换个文件夹名`)
    // 从这里到保存不能再等（不然会盖掉等的时候别的修改）
    const { data, cur } = latest()
    // 先记下来再建：建到一半出错的话，下次打开时照样是这个文件夹（重新建），不会又换个名字另建一个
    save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? { ...cur, folder: { courseId, dir: name, created: true } } : m)) })
    create(cur, name)
    return name
  })
  if (wrote) await notifyRepoChanged(ctx, courseId)
  return { courseId, dir }
}
