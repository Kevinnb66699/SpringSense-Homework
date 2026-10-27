// 手动添加的作业（看板上「添加作业」）：标题、说明、属于哪门课、一次性或每周循环，以及完成了哪几期（每一期怎么排见 shared/manualAssignments.ts）。
// 单独存在 userData/manual-assignments.json（写法同备忘录的 memos.json）：热更新退回的旧版本完全不碰这个文件。
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  cycleKey,
  cycles,
  keyTime,
  MANUAL_NOTE_MAX,
  MANUAL_TITLE_MAX,
  manualCards,
  nextDeadline,
  sameSchedule,
  validCycleKey,
  validTime,
  type ManualAssignment,
  type ManualAssignmentInput,
  type ManualSchedule
} from '@shared/manualAssignments'
import type { AppContext } from './context'
import { UserError } from './errors'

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

/** 循环规则：不合法返回 null。里面不认识的字段（以后的版本加的）原样留着 */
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
    return { ...s, kind: 'weekly', weekdays: (days as number[]).sort((a, b) => a - b), time: s.time } as ManualSchedule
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
  return item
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
  return { title, note, courseId, schedule }
}

export function createManualAssignment(ctx: AppContext, input: ManualAssignmentInput): ManualAssignment {
  const clean = cleanInput(ctx, input)
  const now = ctx.now().toISOString()
  const item: ManualAssignment = { id: `m-${randomUUID()}`, ...clean, since: now, done: {}, createdAt: now, updatedAt: now }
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
 * - 一次性和每周互相改：完成记录换成新规则的标识（同一个时刻还算同一期）
 */
export function updateManualAssignment(ctx: AppContext, id: string, input: ManualAssignmentInput): ManualAssignment {
  const data = load(ctx)
  const cur = requireItem(data, id)
  const clean = cleanInput(ctx, input, cur.courseId)
  const now = ctx.now()
  const same = sameSchedule(cur.schedule, clean.schedule)
  // 规则没变：用存着的（里面可能有以后的版本加的字段）
  const next: ManualAssignment = { ...cur, ...clean, schedule: same ? cur.schedule : clean.schedule, updatedAt: now.toISOString() }
  if (!same) {
    next.since = now.toISOString()
    const cards = manualCards(cur, now)
    const overdue = cur.schedule.kind === 'weekly' && clean.schedule.kind === 'weekly' ? cards.find((c) => c.state === 'overdue') : undefined
    if (overdue) next.carried = cycleKey(clean.schedule, new Date(overdue.deadline))
    else delete next.carried
    let marks = { ...cur.done }
    const early = cards.find((c) => c.state === 'done' && !c.legacy && Date.parse(c.deadline) > now.getTime())
    const first = nextDeadline(clean.schedule, now)
    if (early) delete marks[early.cycle]
    if (cur.schedule.kind !== clean.schedule.kind)
      marks = Object.fromEntries(
        Object.entries(marks).map(([k, v]) => {
          const t = keyTime(k)
          return [t ? cycleKey(clean.schedule, t) : k, v]
        })
      )
    if (early?.doneAt && first) marks[cycleKey(clean.schedule, first)] = early.doneAt
    next.done = marks
  }
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  return next
}

/** 已经删掉了也算成功 */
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
  const at = (k: string): number => keyTime(k)?.getTime() ?? 0
  const keep = Object.keys(marks)
    .sort((a, b) => at(a) - at(b))
    .slice(-DONE_MAX)
  const next: ManualAssignment = { ...cur, done: Object.fromEntries(keep.map((k) => [k, marks[k]])), updatedAt: now.toISOString() }
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  return next
}
