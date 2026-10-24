// 备忘录：学生自己记的事，每条有标题、内容（纯文本，可以换行）、完成标记和可选的提醒时间（到点发系统通知，见 memoReminders.ts）。
// 单独存在 userData/memos.json，不放进 config.json：经常改，不必每次重写整份配置；热更新退回的旧版本（0.2.5）也完全不碰这个文件。
// 旧版本的作业备忘（config.memos：作业 key → 文字）搬进来（migrateAssignmentMemos）；config.memos 原样留着，退回旧版本时还在。
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEMO_CONTENT_MAX, MEMO_TITLE_MAX, sortMemos } from '@shared/memos'
import type { AssignmentInfo, Memo, MemoInput } from '@shared/types'
import { scanCourseAssignments } from './assignments'
import type { AppContext } from './context'
import { UserError } from './errors'

interface MemoData {
  /** 文件的版本：以后的版本写的（大于 1）照原样写回去，不改小 */
  version: number
  items: Memo[]
  /** 已经搬进来的旧版本作业备忘（config.memos 的 key）：搬过的不再搬，在备忘录里删掉了也不会再出现 */
  migrated: string[]
  /** 文件里别的顶层字段（以后的版本加的）：原样写回去，热更新从以后的版本退回这一版时不丢 */
  extra: Record<string, unknown>
}

const fresh = (): MemoData => ({ version: 1, items: [], migrated: [], extra: {} })
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const stores = new WeakMap<AppContext, MemoData>()

function storeFile(ctx: AppContext): string {
  return join(ctx.paths.userData, 'memos.json')
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/** 带时区的 ISO 时间，统一写成 UTC（toISOString）；不合法返回 null */
function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** 文件里的一条：每一项都校验，手动改坏的那条不要，其余照常。不认识的字段（以后的版本加的）原样留着 */
function readItem(raw: unknown): Memo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const createdAt = isoOrNull(r.createdAt)
  if (typeof r.id !== 'string' || !r.id || typeof r.title !== 'string' || typeof r.content !== 'string' || !createdAt) return null
  const memo = {
    ...r,
    id: r.id,
    title: r.title,
    content: r.content,
    done: r.done === true,
    createdAt,
    updatedAt: isoOrNull(r.updatedAt) ?? createdAt,
    remindAt: isoOrNull(r.remindAt)
  } as Memo
  const remindedFor = isoOrNull(r.remindedFor)
  if (remindedFor) memo.remindedFor = remindedFor
  else delete memo.remindedFor
  if (remindedFor && r.remindSkipped === true) memo.remindSkipped = true
  else delete memo.remindSkipped
  if (typeof r.assignmentKey !== 'string' || !r.assignmentKey) delete memo.assignmentKey
  return memo
}

/**
 * 坏了的文件（不是 JSON、不是备忘录的样子）另存为 .bak（已经有 .bak 就另起一个名字，不覆盖以前留的），然后从空的开始。
 * 改名不行（被占着）就把读到的内容原样写一份；连这也不行就不往下走（抛错、不缓存）：没留底之前不能用空的覆盖它。
 * 从空的开始时 migrated 也是空的：config.memos 里的旧备忘会再搬一遍（备忘录里删掉过的也回来），这是坏文件之后唯一找得回来的内容
 */
function setAside(file: string, buf: Buffer, err: unknown): void {
  const bak = existsSync(`${file}.bak`) ? `${file}.${Date.now()}.bak` : `${file}.bak`
  try {
    renameSync(file, bak)
  } catch {
    try {
      writeFileSync(bak, buf)
    } catch (e) {
      throw new UserError('备忘录的文件坏了，也没能另存一份，请稍后再试', errText(e))
    }
  }
  console.error(`[memos] ${file} 读不出来，已另存为 ${bak}，从空的开始:`, err)
}

function parse(file: string, buf: Buffer): MemoData {
  try {
    const raw = JSON.parse(buf.toString('utf8')) as Record<string, unknown> | null
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('不是备忘录文件')
    const { version, items, migrated, ...extra } = raw
    const data: MemoData = { ...fresh(), extra }
    if (typeof version === 'number' && Number.isInteger(version) && version > 1) data.version = version
    const seen = new Set<string>()
    for (const r of items as unknown[]) {
      const memo = readItem(r)
      if (memo && !seen.has(memo.id)) {
        seen.add(memo.id)
        data.items.push(memo)
      }
    }
    if (Array.isArray(migrated)) data.migrated = migrated.filter((k): k is string => typeof k === 'string')
    return data
  } catch (err) {
    setAside(file, buf, err)
    return fresh()
  }
}

function load(ctx: AppContext): MemoData {
  const cached = stores.get(ctx)
  if (cached) return cached
  const file = storeFile(ctx)
  let buf: Buffer | null = null
  try {
    buf = readFileSync(file)
  } catch (err) {
    // 还没有这个文件就是还没写过备忘。别的读不出来（Windows 上杀毒软件、OneDrive、备份软件正占着它…）多半一会儿就好：
    // 不当成坏文件，不缓存（下次再读），更不能从空的开始再保存，那样会覆盖掉原来的备忘
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new UserError('备忘录暂时读不出来，请稍后再试', errText(err))
  }
  const data = buf ? parse(file, buf) : fresh()
  stores.set(ctx, data)
  return data
}

/** 先写文件（临时文件 + 改名），写成功了才换掉内存里的：写失败时内存里还是旧的 */
function save(ctx: AppContext, data: MemoData): void {
  const file = storeFile(ctx)
  try {
    mkdirSync(ctx.paths.userData, { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ ...data.extra, version: data.version, items: data.items, migrated: data.migrated }), 'utf8')
    renameSync(`${file}.tmp`, file)
  } catch (err) {
    throw new UserError('备忘没能保存到这台电脑上', errText(err))
  }
  stores.set(ctx, data)
}

/** 全部备忘（没排序；提醒的定时器用） */
export function memoItems(ctx: AppContext): readonly Memo[] {
  return load(ctx).items
}

function cleanTitle(v: unknown): string {
  if (typeof v !== 'string') throw new UserError('备忘的格式不对')
  const title = v.replace(/[\r\n]+/g, ' ').trim()
  if (!title) throw new UserError('请填写标题')
  if (title.length > MEMO_TITLE_MAX) throw new UserError(`标题最多 ${MEMO_TITLE_MAX} 个字`)
  return title
}

/** 内容：统一换行，去掉开头的空行和末尾的空白；第一行的缩进照留（贴进来的代码、缩进的列表），中间的原样 */
function tidyContent(v: string): string {
  return v.replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
}

function cleanContent(v: unknown): string {
  if (typeof v !== 'string') throw new UserError('备忘的格式不对')
  const content = tidyContent(v)
  if (content.length > MEMO_CONTENT_MAX) throw new UserError(`内容最多 ${MEMO_CONTENT_MAX} 个字`)
  return content
}

function cleanRemindAt(v: unknown): string | null {
  if (v === null) return null
  const iso = isoOrNull(v)
  if (!iso) throw new UserError('提醒时间的格式不对')
  return iso
}

const migrations = new WeakMap<AppContext, Promise<void>>()

/** 旧版本的作业备忘搬完了再读写备忘录（每次启动只搬一次；搬失败下次调用再试） */
export function ensureMemosMigrated(ctx: AppContext): Promise<void> {
  const running = migrations.get(ctx)
  if (running) return running
  const p = migrateAssignmentMemos(ctx).then(
    () => {},
    (err: unknown) => {
      console.error('[memos] 搬旧版本的作业备忘失败:', err)
      migrations.delete(ctx)
    }
  )
  migrations.set(ctx, p)
  return p
}

/**
 * 把旧版本的作业备忘（config.memos）搬进备忘录：每个作业一条，标题「作业标题（课程名）」（读不出作业标题时用文件夹名），
 * 内容是原来的备忘，记下是哪个作业（备忘上有「打开作业」）。空的不搬。搬过的 key 记在 migrated 里，以后不再搬，
 * config.memos 里那条后来又改了也不再搬；热更新退回旧版本期间新写的备忘（新的 key）下次启动时搬过来。返回搬了几条
 */
export async function migrateAssignmentMemos(ctx: AppContext): Promise<number> {
  const old = ctx.config.get().memos ?? {}
  const done = new Set(load(ctx).migrated)
  const keys = Object.keys(old)
    .filter((k) => !done.has(k) && typeof old[k] === 'string' && tidyContent(old[k]))
    .sort()
  if (!keys.length) return 0
  const courseOf = (key: string): string => key.slice(0, Math.max(key.indexOf('/'), 0))
  // 作业标题：一门课扫描一次（一次要跑好几个 git 命令，和这门课有几条旧备忘无关），几门课一起扫
  const infos = new Map<string, AssignmentInfo>()
  await Promise.all(
    [...new Set(keys.map(courseOf))].map(async (id) => {
      const course = ctx.config.course(id)
      const list = course ? await scanCourseAssignments(ctx, course).catch(() => []) : []
      for (const info of list) infos.set(info.key, info)
    })
  )
  const titles = new Map<string, string>()
  for (const key of keys) {
    const course = ctx.config.course(courseOf(key))
    const title = `${infos.get(key)?.title || key.slice(key.indexOf('/') + 1)}${course ? `（${course.name}）` : ''}`
    titles.set(key, title.length > MEMO_TITLE_MAX ? title.slice(0, MEMO_TITLE_MAX) : title)
  }
  // 等扫描的时候提醒的定时器可能记过提醒：在最新的数据上加
  const data = load(ctx)
  const now = ctx.now().toISOString()
  const added: Memo[] = keys.map((key) => ({
    id: randomUUID(),
    title: titles.get(key)!,
    content: tidyContent(old[key]).slice(0, MEMO_CONTENT_MAX),
    done: false,
    createdAt: now,
    updatedAt: now,
    remindAt: null,
    assignmentKey: key
  }))
  save(ctx, { ...data, items: [...data.items, ...added], migrated: [...data.migrated, ...keys] })
  ctx.emit({ type: 'memos-changed' })
  return added.length
}

/** 列表：没完成的在前（按提醒时间，再按新建时间），已完成的在后 */
export async function listMemos(ctx: AppContext): Promise<Memo[]> {
  await ensureMemosMigrated(ctx)
  return sortMemos(load(ctx).items)
}

export async function createMemo(ctx: AppContext, input: MemoInput): Promise<Memo> {
  if (!input || typeof input !== 'object') throw new UserError('备忘的格式不对')
  const title = cleanTitle(input.title)
  const content = cleanContent(input.content ?? '')
  const remindAt = cleanRemindAt(input.remindAt ?? null)
  await ensureMemosMigrated(ctx)
  const now = ctx.now().toISOString()
  const memo: Memo = { id: randomUUID(), title, content, done: false, createdAt: now, updatedAt: now, remindAt }
  const data = load(ctx)
  save(ctx, { ...data, items: [...data.items, memo] })
  ctx.emit({ type: 'memos-changed' })
  return memo
}

function requireMemo(data: MemoData, id: unknown): Memo {
  const memo = typeof id === 'string' ? data.items.find((m) => m.id === id) : undefined
  if (!memo) throw new UserError('找不到这条备忘，可能已经删掉了')
  return memo
}

/** 只改传了的项；改了提醒时间就重新提醒（清掉 remindedFor、remindSkipped）。什么都没变时不写文件 */
export async function updateMemo(ctx: AppContext, id: string, patch: Partial<MemoInput> & { done?: boolean }): Promise<Memo> {
  if (!patch || typeof patch !== 'object') throw new UserError('备忘的格式不对')
  if (patch.done !== undefined && typeof patch.done !== 'boolean') throw new UserError('备忘的格式不对')
  const title = patch.title === undefined ? undefined : cleanTitle(patch.title)
  const content = patch.content === undefined ? undefined : cleanContent(patch.content)
  const remindAt = patch.remindAt === undefined ? undefined : cleanRemindAt(patch.remindAt)
  await ensureMemosMigrated(ctx)
  const data = load(ctx)
  const cur = requireMemo(data, id)
  const next: Memo = { ...cur, title: title ?? cur.title, content: content ?? cur.content, done: patch.done ?? cur.done }
  if (remindAt !== undefined && remindAt !== cur.remindAt) {
    next.remindAt = remindAt
    delete next.remindedFor
    delete next.remindSkipped
  }
  if (next.title === cur.title && next.content === cur.content && next.done === cur.done && next.remindAt === cur.remindAt) return cur
  next.updatedAt = ctx.now().toISOString()
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  ctx.emit({ type: 'memos-changed' })
  return next
}

/** 已经删掉了（别的窗口、重复点）也算成功 */
export async function deleteMemo(ctx: AppContext, id: string): Promise<void> {
  await ensureMemosMigrated(ctx)
  const data = load(ctx)
  if (!data.items.some((m) => m.id === id)) return
  save(ctx, { ...data, items: data.items.filter((m) => m.id !== id) })
  ctx.emit({ type: 'memos-changed' })
}

/**
 * 记下这些备忘按当时的提醒时间提醒过了（提醒的定时器在发通知之前调用）；之间改了提醒时间的不记。
 * 已完成的不发通知，只记下并标上 remindSkipped：之后取消完成，界面上说「当时已完成，没有提醒」，不说「已提醒」
 */
export function markMemosReminded(ctx: AppContext, list: readonly Memo[]): void {
  const data = load(ctx)
  const due = new Map(list.map((m) => [m.id, m.remindAt]))
  const mark = (m: Memo): Memo => {
    const next: Memo = { ...m, remindedFor: m.remindAt! }
    if (m.done) next.remindSkipped = true
    else delete next.remindSkipped
    return next
  }
  const items = data.items.map((m) => (m.remindAt && due.get(m.id) === m.remindAt ? mark(m) : m))
  save(ctx, { ...data, items })
  ctx.emit({ type: 'memos-changed' })
}
