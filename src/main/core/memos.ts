// 备忘录：学生自己记的事，每条有标题、内容（纯文本，可以换行）、完成标记和可选的提醒时间（到点发系统通知，见 memoReminders.ts）。
// 单独存在 userData/memos.json，不放进 config.json：经常改，不必每次重写整份配置；热更新退回的旧版本（0.2.5）也完全不碰这个文件。
// 旧版本的作业备忘（config.memos：作业 key → 文字）搬进来（migrateAssignmentMemos）；config.memos 原样留着，退回旧版本时还在。
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEMO_CONTENT_MAX, MEMO_TITLE_MAX, sortMemos } from '@shared/memos'
import type { Memo, MemoInput } from '@shared/types'
import { findScanned } from './assignments'
import type { AppContext } from './context'
import { UserError } from './errors'

interface MemoData {
  items: Memo[]
  /** 已经搬进来的旧版本作业备忘（config.memos 的 key）：搬过的不再搬，在备忘录里删掉了也不会再出现 */
  migrated: string[]
}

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

/** 文件里的一条：每一项都校验，手动改坏的那条不要，其余照常 */
function readItem(raw: unknown): Memo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const createdAt = isoOrNull(r.createdAt)
  if (typeof r.id !== 'string' || !r.id || typeof r.title !== 'string' || typeof r.content !== 'string' || !createdAt) return null
  const memo: Memo = {
    id: r.id,
    title: r.title,
    content: r.content,
    done: r.done === true,
    createdAt,
    updatedAt: isoOrNull(r.updatedAt) ?? createdAt,
    remindAt: isoOrNull(r.remindAt)
  }
  const remindedFor = isoOrNull(r.remindedFor)
  if (remindedFor) memo.remindedFor = remindedFor
  if (typeof r.assignmentKey === 'string' && r.assignmentKey) memo.assignmentKey = r.assignmentKey
  return memo
}

/** 读不出来的文件另存为 .bak（已经有 .bak 就另起一个名字，不覆盖以前留的），然后从空的开始 */
function setAside(file: string, err: unknown): void {
  const bak = existsSync(`${file}.bak`) ? `${file}.${Date.now()}.bak` : `${file}.bak`
  try {
    renameSync(file, bak)
  } catch {
    // 挪不走（没有权限）：下次保存时照样用临时文件 + 改名整个换掉
  }
  console.error(`[memos] ${file} 读不出来，已另存为 ${bak}，从空的开始:`, err)
}

function load(ctx: AppContext): MemoData {
  let data = stores.get(ctx)
  if (data) return data
  data = { items: [], migrated: [] }
  const file = storeFile(ctx)
  let text: string | null = null
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    // 还没有这个文件就是还没写过备忘
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') setAside(file, err)
  }
  if (text !== null) {
    try {
      const raw = JSON.parse(text) as { items?: unknown; migrated?: unknown }
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('不是备忘录文件')
      const seen = new Set<string>()
      for (const r of raw.items) {
        const memo = readItem(r)
        if (memo && !seen.has(memo.id)) {
          seen.add(memo.id)
          data.items.push(memo)
        }
      }
      if (Array.isArray(raw.migrated)) data.migrated = raw.migrated.filter((k): k is string => typeof k === 'string')
    } catch (err) {
      setAside(file, err)
    }
  }
  stores.set(ctx, data)
  return data
}

/** 先写文件（临时文件 + 改名），写成功了才换掉内存里的：写失败时内存里还是旧的 */
function save(ctx: AppContext, data: MemoData): void {
  const file = storeFile(ctx)
  try {
    mkdirSync(ctx.paths.userData, { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, items: data.items, migrated: data.migrated }), 'utf8')
    renameSync(`${file}.tmp`, file)
  } catch (err) {
    throw new UserError('备忘没能保存到这台电脑上', err instanceof Error ? err.message : String(err))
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

function cleanContent(v: unknown): string {
  if (typeof v !== 'string') throw new UserError('备忘的格式不对')
  const content = v.replace(/\r\n?/g, '\n').trim()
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
    .filter((k) => !done.has(k) && typeof old[k] === 'string' && old[k].trim())
    .sort()
  if (!keys.length) return 0
  const titles = new Map<string, string>()
  for (const key of keys) {
    const dir = key.slice(key.indexOf('/') + 1)
    const course = ctx.config.course(key.slice(0, key.indexOf('/')))
    const info = course ? await findScanned(ctx, key).then((s) => s?.info ?? null, () => null) : null
    const title = `${info?.title || dir}${course ? `（${course.name}）` : ''}`
    titles.set(key, title.length > MEMO_TITLE_MAX ? title.slice(0, MEMO_TITLE_MAX) : title)
  }
  // 等扫描的时候提醒的定时器可能记过提醒：在最新的数据上加
  const data = load(ctx)
  const now = ctx.now().toISOString()
  const added: Memo[] = keys.map((key) => ({
    id: randomUUID(),
    title: titles.get(key)!,
    content: old[key].trim().slice(0, MEMO_CONTENT_MAX),
    done: false,
    createdAt: now,
    updatedAt: now,
    remindAt: null,
    assignmentKey: key
  }))
  save(ctx, { items: [...data.items, ...added], migrated: [...data.migrated, ...keys] })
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

/** 只改传了的项；改了提醒时间就重新提醒（清掉 remindedFor）。什么都没变时不写文件 */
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

/** 记下这些备忘按当时的提醒时间发过提醒了（提醒的定时器在发通知之前调用）；之间改了提醒时间的不记 */
export function markMemosReminded(ctx: AppContext, list: readonly Memo[]): void {
  const data = load(ctx)
  const due = new Map(list.map((m) => [m.id, m.remindAt]))
  const items = data.items.map((m) => (m.remindAt && due.get(m.id) === m.remindAt ? { ...m, remindedFor: m.remindAt } : m))
  save(ctx, { ...data, items })
  ctx.emit({ type: 'memos-changed' })
}
