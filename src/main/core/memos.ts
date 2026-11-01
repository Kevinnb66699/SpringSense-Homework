// 备忘录：学生自己记的事，每条有标题、内容（纯文本，可以换行）、完成标记和可选的提醒时间（到点发系统通知，见 memoReminders.ts）。
// 单独存在 userData/memos.json，不放进 config.json：经常改，不必每次重写整份配置；热更新退回的旧版本（0.2.5）也完全不碰这个文件。
// 旧版本的作业备忘（config.memos：作业 key → 文字）搬进来（migrateAssignmentMemos）；config.memos 原样留着，退回旧版本时还在。
// 每条可以加图片（文件在 userData/memo-images，见 memoImages.ts）：删掉备忘、删掉图片后先留着文件一会儿，这之间可以撤销。
// 热更新退回的 0.2.15–0.2.19 读写 memos.json 时把不认识的字段（images、doneAt）原样留着；它们删备忘时不删图片，下次启动时清理
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fromMemoImageUrl } from '@shared/fileUrl'
import { MEMO_CONTENT_MAX, MEMO_IMAGE_MAX_BYTES, MEMO_IMAGES_MAX, MEMO_TITLE_MAX, memoImageLabel, memoImagesFull, memoImageTooBig, sortMemos } from '@shared/memos'
import type { AssignmentInfo, Memo, MemoImagesResult, MemoInput, MemoPrefs } from '@shared/types'
import { scanCourseAssignments } from './assignments'
import type { AppContext } from './context'
import { UserError } from './errors'
import { checkMemoImage, MEMO_ID_RE, MEMO_IMAGE_RE, readMemoImage, removeMemoImages, sweepMemoImages, writeMemoImage, type MemoImageType } from './memoImages'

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
/** 这次启动时 memos.json 好好地读出来了（不是没有这个文件、不是坏了从空的开始）：只有这样才敢清理没人用的图片 */
const readFromFile = new WeakSet<AppContext>()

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
  // 打勾的时间只对完成了的有用（旧版本取消勾时不会去掉它）
  const doneAt = memo.done ? isoOrNull(r.doneAt) : null
  if (doneAt) memo.doneAt = doneAt
  else delete memo.doneAt
  // 图片只认这里起的文件名（不能拿别的字拼路径），重复的去掉
  const images = Array.isArray(r.images) ? [...new Set(r.images.filter((n): n is string => typeof n === 'string' && MEMO_IMAGE_RE.test(n)))] : []
  if (images.length) memo.images = images
  else delete memo.images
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

/** 读出来的内容；坏了（已经另存了一份）返回 null */
function parse(file: string, buf: Buffer): MemoData | null {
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
    return null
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
  const parsed = buf ? parse(file, buf) : null
  if (parsed) readFromFile.add(ctx)
  const data = parsed ?? fresh()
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

/** 列表：没完成的在前（按新建的先后），已完成的在后 */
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
  if (next.done !== cur.done) {
    if (next.done) next.doneAt = next.updatedAt
    else delete next.doneAt
  }
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  ctx.emit({ type: 'memos-changed' })
  return next
}

/** 删掉的备忘、图片留多久（毫秒）：这之间可以撤销（界面上的「撤销」只显示几秒），过了才真的删掉图片文件 */
export const MEMO_UNDO_HOLD_MS = 60_000

interface Holds {
  /** 删掉的备忘：id → 删之前的样子和位置 */
  memos: Map<string, { memo: Memo; index: number; timer: ReturnType<typeof setTimeout> }>
  /** 删掉的图片：`${备忘的 id}/${文件名}` → 原来是第几张 */
  images: Map<string, { index: number; timer: ReturnType<typeof setTimeout> }>
}
const holdsOf = new WeakMap<AppContext, Holds>()

function holds(ctx: AppContext): Holds {
  let h = holdsOf.get(ctx)
  if (!h) holdsOf.set(ctx, (h = { memos: new Map(), images: new Map() }))
  return h
}

/** 过 MEMO_UNDO_HOLD_MS 再做（不拖着应用不让退出：没做就退出了的，下次启动时清理） */
function later(fn: () => void): ReturnType<typeof setTimeout> {
  const timer = setTimeout(fn, MEMO_UNDO_HOLD_MS)
  timer.unref?.()
  return timer
}

/** 现在还有这条备忘（name：还列着这张图片）；读不出来时按还在算，不删 */
function inUse(ctx: AppContext, id: string, name?: string): boolean {
  try {
    const memo = load(ctx).items.find((m) => m.id === id)
    return !!memo && (name === undefined || !!memo.images?.includes(name))
  } catch {
    return true
  }
}

/** 已经删掉了（别的窗口、重复点）也算成功。图片先留着，MEMO_UNDO_HOLD_MS 之内可以 restoreMemo */
export async function deleteMemo(ctx: AppContext, id: string): Promise<void> {
  await ensureMemosMigrated(ctx)
  const data = load(ctx)
  const index = data.items.findIndex((m) => m.id === id)
  if (index < 0) return
  const memo = data.items[index]
  save(ctx, { ...data, items: data.items.filter((m) => m.id !== id) })
  const h = holds(ctx)
  clearTimeout(h.memos.get(id)?.timer)
  h.memos.set(id, {
    memo,
    index,
    timer: later(() => {
      h.memos.delete(id)
      if (!inUse(ctx, id)) removeMemoImages(ctx, id)
    })
  })
  ctx.emit({ type: 'memos-changed' })
}

/**
 * 撤销删除：放回删掉的那一条（同一个 id、原来的位置，图片、提醒时间和提醒过没有、作业都和删之前一样）。
 * patch = 删的时候正在写、还没存的标题和备注（标题空着的不用）。已经放回去了（重复点）返回那一条；删掉太久了报错
 */
export async function restoreMemo(ctx: AppContext, id: string, patch: { title?: string; content?: string } = {}): Promise<Memo> {
  if (!patch || typeof patch !== 'object') throw new UserError('备忘的格式不对')
  const title = typeof patch.title === 'string' && patch.title.trim() ? cleanTitle(patch.title) : undefined
  const content = patch.content === undefined ? undefined : cleanContent(patch.content)
  await ensureMemosMigrated(ctx)
  const data = load(ctx)
  const existing = data.items.find((m) => m.id === id)
  if (existing) return existing
  const h = holds(ctx)
  const held = h.memos.get(id)
  if (!held) throw new UserError('删掉太久了，这条备忘找不回来了')
  const memo: Memo = { ...held.memo, title: title ?? held.memo.title, content: content ?? held.memo.content }
  if (memo.title !== held.memo.title || memo.content !== held.memo.content) memo.updatedAt = ctx.now().toISOString()
  const items = [...data.items]
  items.splice(Math.min(held.index, items.length), 0, memo)
  save(ctx, { ...data, items })
  clearTimeout(held.timer)
  h.memos.delete(id)
  ctx.emit({ type: 'memos-changed' })
  return memo
}

/** 能加图片的那条备忘（id 能当文件夹名） */
function imageMemo(data: MemoData, id: unknown): Memo {
  const memo = requireMemo(data, id)
  if (!MEMO_ID_RE.test(memo.id)) throw new UserError('这条备忘加不了图片（memos.json 被改过），可以新建一条再加')
  return memo
}

/** 存好图片、记进这条备忘（同步做完：中间不会插进启动时的清理）；存不进去时删掉已经写了的，备忘不变 */
function attachImages(ctx: AppContext, data: MemoData, cur: Memo, images: { type: MemoImageType; data: Uint8Array }[]): Memo {
  const names: string[] = []
  try {
    for (const img of images) names.push(writeMemoImage(ctx, cur.id, img.type, img.data))
    const next: Memo = { ...cur, images: [...(cur.images ?? []), ...names], updatedAt: ctx.now().toISOString() }
    save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
    ctx.emit({ type: 'memos-changed' })
    return next
  } catch (err) {
    for (const name of names) removeMemoImages(ctx, cur.id, name)
    throw err instanceof UserError ? err : new UserError('图片没能保存到这台电脑上', errText(err))
  }
}

/** 加一张图片（粘贴、拖进来的）：按内容认类型（PNG / JPG / GIF / WebP），每张最多 20MB，每条最多 20 张；不收的报错说明原因 */
export async function addMemoImage(ctx: AppContext, id: string, fileName: string, data: Uint8Array): Promise<Memo> {
  if (!(data instanceof Uint8Array)) throw new UserError('图片的内容不对')
  await ensureMemosMigrated(ctx)
  const store = load(ctx)
  const cur = imageMemo(store, id)
  if ((cur.images?.length ?? 0) >= MEMO_IMAGES_MAX) throw new UserError(memoImagesFull(1))
  const check = checkMemoImage(fileName, data)
  if ('problem' in check) throw new UserError(check.problem)
  return attachImages(ctx, store, cur, [{ type: check.type, data }])
}

/**
 * 「添加图片」：弹出选文件的对话框（只能选图片），选好的一张一张加到这条；不收的（类型不对、太大、满了）各说一句原因。取消返回 null。
 * 一张一张地读（不卡住主进程，选了很多张大图也不会一起读进内存），读好一张就存好、记进 memos.json
 */
export async function pickMemoImages(ctx: AppContext, id: string): Promise<MemoImagesResult | null> {
  await ensureMemosMigrated(ctx)
  imageMemo(load(ctx), id)
  const paths = await ctx.shell.pickFiles({
    title: '选择要加到备忘里的图片',
    filterName: '图片',
    // 带上 HEIC：选得到，加的时候说清楚为什么不行（不然在对话框里是灰的，不知道为什么）
    extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif']
  })
  if (!paths.length) return null
  const rejected: string[] = []
  let full = 0
  // 选文件、读文件的时候这条可能被删掉、加了图片：每一张都按现在的算
  const isFull = (memo: Memo): boolean => (memo.images?.length ?? 0) >= MEMO_IMAGES_MAX
  for (const path of paths) {
    const name = basename(path)
    if (isFull(imageMemo(load(ctx), id))) {
      full++
      continue
    }
    let buf: Buffer
    try {
      // 太大的不读进内存
      const size = (await stat(path)).size
      if (size > MEMO_IMAGE_MAX_BYTES) {
        rejected.push(memoImageTooBig(name, size))
        continue
      }
      buf = await readFile(path)
    } catch {
      rejected.push(`${memoImageLabel(name)}读不出来，没有加上`)
      continue
    }
    const check = checkMemoImage(name, buf)
    if ('problem' in check) {
      rejected.push(check.problem)
      continue
    }
    const store = load(ctx)
    const cur = imageMemo(store, id)
    if (isFull(cur)) full++
    else attachImages(ctx, store, cur, [{ type: check.type, data: buf }])
  }
  if (full) rejected.push(memoImagesFull(full))
  return { memo: imageMemo(load(ctx), id), rejected }
}

/** 删掉一张图片（已经删掉了也算成功）：文件先留着，MEMO_UNDO_HOLD_MS 之内可以 restoreMemoImage */
export async function deleteMemoImage(ctx: AppContext, id: string, name: string): Promise<Memo> {
  await ensureMemosMigrated(ctx)
  const data = load(ctx)
  const cur = requireMemo(data, id)
  const index = cur.images?.indexOf(name) ?? -1
  if (index < 0) return cur
  const next: Memo = { ...cur, images: cur.images!.filter((n) => n !== name), updatedAt: ctx.now().toISOString() }
  if (!next.images!.length) delete next.images
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  const h = holds(ctx)
  const key = `${id}/${name}`
  clearTimeout(h.images.get(key)?.timer)
  h.images.set(key, {
    index,
    timer: later(() => {
      h.images.delete(key)
      // 这之间整条备忘被删了（还能撤销）：图片跟着那条一起留着
      if (!inUse(ctx, id, name) && !h.memos.get(id)?.memo.images?.includes(name)) removeMemoImages(ctx, id, name)
    })
  })
  ctx.emit({ type: 'memos-changed' })
  return next
}

/** 撤销删掉的图片：放回原来的位置；已经放回去了返回这条；删掉太久了报错 */
export async function restoreMemoImage(ctx: AppContext, id: string, name: string): Promise<Memo> {
  await ensureMemosMigrated(ctx)
  const data = load(ctx)
  const cur = requireMemo(data, id)
  if (cur.images?.includes(name)) return cur
  const h = holds(ctx)
  const key = `${id}/${name}`
  const held = h.images.get(key)
  if (!held) throw new UserError('删掉太久了，这张图片找不回来了')
  if ((cur.images?.length ?? 0) >= MEMO_IMAGES_MAX) throw new UserError(memoImagesFull(1))
  const images = [...(cur.images ?? [])]
  images.splice(Math.min(held.index, images.length), 0, name)
  const next: Memo = { ...cur, images, updatedAt: ctx.now().toISOString() }
  save(ctx, { ...data, items: data.items.map((m) => (m.id === cur.id ? next : m)) })
  clearTimeout(held.timer)
  h.images.delete(key)
  ctx.emit({ type: 'memos-changed' })
  return next
}

/** 坏了另存的 memos.json（.bak，见 setAside）里写着的 id 和图片的文件名（不管还能不能读成 JSON）；.bak 读不出来返回 null */
function setAsideNames(ctx: AppContext): Set<string> | null {
  const names = new Set<string>()
  try {
    for (const file of readdirSync(ctx.paths.userData)) {
      if (!/^memos\.json(\.\d+)?\.bak$/.test(file)) continue
      for (const word of readFileSync(join(ctx.paths.userData, file), 'utf8').match(/[\w-]+(\.(png|jpg|gif|webp))?/g) ?? []) names.add(word)
    }
  } catch {
    return null
  }
  return names
}

/**
 * 启动时清理：删掉没有备忘在用的图片（删掉的备忘、旧版本删备忘时留下的、写到一半没记进 memos.json 的）。
 * 只在 memos.json 好好地读出来时做：文件不在、坏了另存成 .bak（图片可能是 .bak 里那些备忘的）、一时读不出来时都不删。
 * 以前坏了另存的 .bak 里列着的图片一直留着（之后又存了新的 memos.json 也是）：把 .bak 改回来找回那些备忘时图片还在；.bak 读不出来时这次不清理
 */
export function cleanupMemoImages(ctx: AppContext): void {
  let data: MemoData
  try {
    data = load(ctx)
  } catch {
    return
  }
  if (!readFromFile.has(ctx)) return
  const bak = setAsideNames(ctx)
  if (!bak) return
  const live = new Map(data.items.map((m) => [m.id, new Set(m.images ?? [])]))
  const h = holds(ctx)
  sweepMemoImages(ctx, (id, name) => {
    const held = h.memos.get(id)
    if (name === undefined) return live.has(id) || !!held || bak.has(id)
    return !!live.get(id)?.has(name) || !!held?.memo.images?.includes(name) || h.images.has(`${id}/${name}`) || bak.has(name)
  })
}

/** hwfile://memo/<id>/<文件名>：只给还在的备忘列着的图片；名字不对、没列着、删掉了的一律 404 */
export function serveMemoImage(ctx: AppContext, url: string): Response {
  const p = fromMemoImageUrl(url)
  if (!p) return new Response('bad request', { status: 400 })
  let shown: boolean
  try {
    shown = !!load(ctx).items.find((m) => m.id === p.memoId)?.images?.includes(p.name)
  } catch {
    return new Response('busy', { status: 503 })
  }
  const img = shown ? readMemoImage(ctx, p.memoId, p.name) : null
  if (!img) return new Response('not found', { status: 404 })
  return new Response(new Uint8Array(img.data), { headers: { 'content-type': img.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } })
}

/** 备忘录的偏好（存在 config.json） */
export function memoPrefs(ctx: AppContext): MemoPrefs {
  const v = ctx.config.get().memoAutoSort
  return { autoSort: typeof v === 'boolean' ? v : null }
}

export function setMemoAutoSort(ctx: AppContext, on: boolean): MemoPrefs {
  if (typeof on !== 'boolean') throw new UserError('设置的格式不对')
  ctx.config.update((c) => {
    c.memoAutoSort = on
  })
  return memoPrefs(ctx)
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
