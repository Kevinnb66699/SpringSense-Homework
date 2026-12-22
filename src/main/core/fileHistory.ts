// 文件栏的撤销 / 重做（⌘Z / ⇧⌘Z、提示里的「撤销」）：移动、删除、重命名、新建、复制进来（从 Finder 拖进来、粘贴）都能撤销，撤销了的能重做。
// 每份作业（课程 + 作业文件夹）记最近 20 步，只记在主进程的内存里（和打开的标签一样：重新加载页面还在，退出应用就没了）；有了新的操作，撤销了的就不能再重做。
// 删掉的、替换掉的、撤销掉的新建 / 复制进来的都先放在应用数据目录的 move-held/<这一步>/<序号>/<原来的名字> 里，不直接删：
// 这一步不再记着了（挤出了 20 步、有了新的操作不能再重做了）、退出应用时、上次没来得及（应用崩溃了）就在下次启动时才移到废纸篓。
// 撤销 / 重做都在工作区锁里做，每个路径都重新检查（在作业文件夹里、不经过符号链接、不碰 .git）；不覆盖任何东西：
// 那里已经有同名的、在别的程序里换掉 / 删掉了的不动，说清楚原因，做成了的照样记着（下次撤销 / 重做只管它们）
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { FileActionKind, FileHistoryStep, FileUndoResult, ImportResult, RemoveResult } from '@shared/types'
import { withWorktreeLock, type AppContext } from './context'
import { UserError } from './errors'
import * as files from './files'
import { existsNoFollow, normalizeRepoPath, requireFolder, scheduleNotify } from './files'
import { isNotesId, type FolderRef } from './notes'

/** 每份作业最多记这么多步 */
export const MAX_STEPS = 20
/** 一次最多移动 / 删除这么多项 */
export const MAX_ITEMS = 2000

/** 放着的东西都在这里：<这一步的 id>/<序号>/<原来的名字>（移到废纸篓时还是原来的名字） */
export const heldRoot = (ctx: AppContext): string => join(ctx.paths.userData, 'move-held')
export const parentOf = (rel: string): string => rel.slice(0, Math.max(0, rel.lastIndexOf('/')))
/** path 等于 base 或在 base 里面（base 是 '' = 仓库根时什么都在里面） */
export const inside = (path: string, base: string): boolean => !base || path === base || path.startsWith(`${base}/`)
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
/** 这一项是磁盘上的哪一个（磁盘号:inode，不跟随符号链接；同一块磁盘上改名、在原处保存都不变）；不在了是 null */
export const idOf = async (abs: string): Promise<string | null> => {
  const st = await fsp.lstat(abs, { bigint: true }).catch(() => null)
  return st ? `${st.dev}:${st.ino}` : null
}

/** 移动 / 删除不了的原因（给学生看）；verb：「移动」「删除」 */
export function moveError(err: unknown, name: string, verb = '移动'): string {
  if (err instanceof UserError) return err.message
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'EACCES' || code === 'EPERM') return `没有权限${verb}「${name}」`
  if (code === 'EBUSY') return `「${name}」正在被别的程序使用`
  if (code === 'ENOENT') return `「${name}」不存在或已被删除`
  return errText(err)
}

/**
 * rel（不存在时从它最近的已存在的上级算）和它的每一级上级都不是符号链接：解析链接后的真实位置就是字面上的位置。
 * 经过链接的话会挪到别的地方去（链接指到仓库里别的作业、仓库外面都不行）
 */
export function assertNoLinks(root: string, realRoot: string, rel: string): void {
  for (let p = rel; ; p = parentOf(p)) {
    let real: string
    try {
      real = realpathSync(join(root, p))
    } catch {
      // 不存在就看上一级；存在却解析不了的是悬空 / 循环的链接
      if (p && !existsNoFollow(join(root, p))) continue
      throw new UserError('非法路径')
    }
    if (real !== (p ? join(realRoot, p) : realRoot)) throw new UserError('不能经过符号链接（替身）移动')
    return
  }
}

/** 放到另一处：同一块磁盘上直接改名；应用数据目录和课程文件夹不在同一块磁盘上（EXDEV）时复制过去再删掉原来的，复制失败就删掉复制了一半的 */
export async function moveEntry(from: string, to: string): Promise<void> {
  try {
    await fsp.rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    try {
      await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true })
    } catch (copyErr) {
      await fsp.rm(to, { recursive: true, force: true }).catch(() => {})
      throw copyErr
    }
    await fsp.rm(from, { recursive: true, force: true })
  }
}

// ---------------- 历史 ----------------

/** 一项东西在哪：仓库里的路径，或者放着的地方（这一步的暂存文件夹里的第几格，用原来的名字） */
export type Place = { path: string } | { slot: number; name: string }

/** 一步里的一项：做的时候从 a 到 b，撤销时从 b 回到 a。id：它现在是磁盘上的哪一个（见 idOf），从仓库里拿走时认这个（读不出来是 null，只认路径） */
export interface Step {
  a: Place
  b: Place
  id: string | null
}

/** 历史里的一步；held = 它的暂存文件夹（move-held/<id>） */
export interface Entry {
  id: string
  courseId: string
  dir: string
  kind: FileActionKind
  /** 这一步的项目（名字，提示「移动「笔记.md」」用） */
  names: string[]
  steps: Step[]
  held: string
}

interface History {
  undo: Entry[]
  redo: Entry[]
}

/** 每个应用（测试里每个 ctx）一份：`${courseId}/${dir}` → 这份作业的历史 */
const stores = new WeakMap<AppContext, Map<string, History>>()

function historyOf(ctx: AppContext, courseId: string, dir: string): History {
  let all = stores.get(ctx)
  if (!all) stores.set(ctx, (all = new Map()))
  const key = `${courseId}/${dir}`
  let h = all.get(key)
  if (!h) all.set(key, (h = { undo: [], redo: [] }))
  return h
}

const isPath = (p: Place): p is { path: string } => 'path' in p
const nameOf = (p: Place): string => (isPath(p) ? posix.basename(p.path) : p.name)

/** 新的一步（还没记到历史里）：做的时候往 steps 里加做好了的 */
export function newEntry(ctx: AppContext, courseId: string, dir: string, kind: FileActionKind): Entry {
  const id = randomUUID()
  return { id, courseId, dir, kind, names: [], steps: [], held: join(heldRoot(ctx), id) }
}

/** 这一步里放着的地方 */
export const slotPath = (entry: Pick<Entry, 'held'>, p: { slot: number; name: string }): string => join(entry.held, String(p.slot), p.name)

/** 删掉这一步暂存文件夹里空了的文件夹（只删空的：移到废纸篓失败、还留在里面的不动） */
async function prune(ctx: AppContext, held: string): Promise<void> {
  for (const n of await fsp.readdir(held).catch(() => [])) await fsp.rmdir(join(held, n)).catch(() => {})
  await fsp.rmdir(held).catch(() => {})
  await fsp.rmdir(heldRoot(ctx)).catch(() => {})
}

/** 这一步不再记着了：放着的都移到废纸篓；移不了的留在暂存文件夹里（不删），退出应用、下次启动时再试 */
async function trashHeld(ctx: AppContext, held: string): Promise<void> {
  for (const n of await fsp.readdir(held).catch(() => []))
    for (const name of await fsp.readdir(join(held, n)).catch(() => []))
      await ctx.shell.trash(join(held, n, name)).catch((err) => console.error('[files] 放着的移到废纸篓失败', join(held, n, name), err))
  await prune(ctx, held)
}

/**
 * 做好了一步（在工作区锁里调用）：记到这份作业的历史最上面。撤销了的不能再重做了、超过 20 步时最早的那步不再记着：它们放着的移到废纸篓。
 * 一项都没做成的不记
 */
export async function record(ctx: AppContext, entry: Entry): Promise<void> {
  await prune(ctx, entry.held)
  if (!entry.steps.length) return
  const h = historyOf(ctx, entry.courseId, entry.dir)
  const dropped = h.redo.splice(0)
  h.undo.push(entry)
  dropped.push(...h.undo.splice(0, Math.max(0, h.undo.length - MAX_STEPS)))
  for (const e of dropped) await trashHeld(ctx, e.held)
}

/** 撤销 / 重做时用的：仓库在哪、这份作业的文件夹、这一步的暂存文件夹 */
interface Where {
  root: string
  realRoot: string
  dir: string
  held: string
  /** 提示里怎么叫最外面那个文件夹 */
  topName: string
  check: FolderRef['check']
}

function whereOf(ctx: AppContext, courseId: string, dir: string, held: string): Where {
  const { localPath: root, check } = requireFolder(ctx, courseId)
  return { root, realRoot: realpathSync(root), dir, held, check, topName: isNotesId(courseId) ? '笔记文件夹' : '作业文件夹' }
}

const absOf = (w: Where, p: Place): string => (isPath(p) ? join(w.root, p.path) : slotPath(w, p))

/** 仓库里的一个位置（每次都重新检查）：在作业文件夹里（不是它本身）、不在 .git 里、上级不经过符号链接 */
function checkPath(w: Where, path: string): void {
  if (normalizeRepoPath(path) !== path || path === w.dir || !inside(path, w.dir)) throw new UserError('非法路径')
  assertNoLinks(w.root, w.realRoot, parentOf(path))
  w.check?.(join(w.root, path), true)
}

/** 放到 to 时那里已经有了：说是哪个文件夹（作业文件夹在仓库根时说「作业文件夹」，笔记说「笔记文件夹」） */
const folderOf = (w: Where, to: Place): string => {
  const parent = isPath(to) ? parentOf(to.path) : ''
  return parent ? posix.basename(parent) : w.topName
}

/**
 * 要放过去的是文件夹、to 那里是个空文件夹：去掉空的那个，返回 true。空的多半是之后的操作顺手建出来的上级文件夹、撤销后留下的
 * （删掉的文件夹在树里还显示着，又往里移了、新建了东西）；rmdir 只删空的，这时里面又有了东西就失败（不覆盖）
 */
async function clearEmptyDir(src: string, dst: string): Promise<boolean> {
  if (!(await fsp.lstat(src).catch(() => null))?.isDirectory()) return false
  return fsp.rmdir(dst).then(() => true, () => false)
}

/** 把一项从 from 挪到 to（仓库里的路径或这一步放着的地方），返回它到了那里之后是哪一个（见 idOf）。从仓库里拿走的认 id；不覆盖 to 那里已有的 */
async function transfer(w: Where, from: Place, to: Place, id: string | null): Promise<string | null> {
  if (isPath(from)) checkPath(w, from.path)
  if (isPath(to)) checkPath(w, to.path)
  const src = absOf(w, from)
  const dst = absOf(w, to)
  const cur = await idOf(src)
  if (!cur) throw new UserError(`「${nameOf(from)}」已经不在了（可能在别的程序里移动或删除了）`)
  // 那里现在是别的（在别的程序里替换过，或者之后又移动、替换过）：不把别的挪走
  if (isPath(from) && id && cur !== id) throw new UserError(`「${nameOf(from)}」已经被换掉了（在别的程序里替换过，或者之后又移动、替换过），没有动它`)
  const there = await idOf(dst)
  // 不区分大小写的磁盘上只改大小写时，那里就是它自己
  if (there && there !== cur && !(await clearEmptyDir(src, dst))) throw new UserError(`「${folderOf(w, to)}」里已经有「${nameOf(to)}」了，没有覆盖它`)
  await fsp.mkdir(dirname(dst), { recursive: true })
  if (isPath(from) && isPath(to)) await fsp.rename(src, dst)
  else await moveEntry(src, dst)
  return idOf(dst)
}

/** 放着的放不回去时说的是哪一个（不和那里已经有的那个混在一起） */
const HELD_WHAT: Record<FileActionKind, string> = { delete: '删掉的那个', move: '被替换掉的那个', create: '新建的那个', import: '复制进来的那个', rename: '放着的那个', edit: '放着的那一版' }

/** 这一步的名字（提示「删除 2 项」用）：每一项原来的名字；移动只算移动了的，不算替换掉的；修改是同一个文件的两版，算一项 */
const namesOf = (kind: FileActionKind, steps: Step[]): string[] => {
  const names = steps.filter((s) => kind !== 'move' || (isPath(s.a) && isPath(s.b))).map((s) => nameOf(s.a))
  return kind === 'edit' ? [...new Set(names)] : names
}

/**
 * 撤销（back）/ 重做这一步：倒着（重做时顺着）一项一项挪回去 / 再挪一次。做不成的说原因、不再记着它（放着的放不回去就移到废纸篓，不会丢），
 * 做成了的留在这一步里
 */
async function apply(ctx: AppContext, w: Where, entry: Entry, back: boolean): Promise<FileUndoResult> {
  const out: FileUndoResult = { kind: entry.kind, names: entry.names, moves: [], restored: [], removed: [], failed: [] }
  const ok = new Set<Step>()
  for (const s of back ? [...entry.steps].reverse() : entry.steps) {
    const [from, to] = back ? [s.b, s.a] : [s.a, s.b]
    try {
      s.id = await transfer(w, from, to, s.id)
      ok.add(s)
      if (isPath(from) && isPath(to)) out.moves.push({ from: from.path, to: to.path })
      else if (isPath(to)) out.restored.push(to.path)
      else if (isPath(from)) out.removed.push(from.path)
    } catch (err) {
      let error = moveError(err, nameOf(from))
      // 放着的放不回去（那里已经有同名的了等）：不再记着它，现在就移到废纸篓（不会丢）
      const held = isPath(from) ? null : absOf(w, from)
      if (held && existsNoFollow(held)) {
        const which = `${HELD_WHAT[entry.kind]}「${nameOf(from)}」`
        const trashed = await ctx.shell.trash(held).then(() => true, () => false)
        error += trashed ? `；${which}已经移到废纸篓，可以从废纸篓里拖回来` : `；${which}还放在应用的数据文件夹里，退出应用时会移到废纸篓`
      }
      out.failed.push({ path: isPath(from) ? from.path : isPath(to) ? to.path : '', error })
    }
  }
  const kept = entry.steps.filter((s) => ok.has(s))
  // 有不再记着的：之后的提示只说留下的（这次的提示 out 还是说整步）
  if (kept.length !== entry.steps.length) entry.names = namesOf(entry.kind, kept)
  entry.steps = kept
  await prune(ctx, w.held)
  return out
}

/** 下一次撤销（back）/ 重做的是哪一步、会动到哪些 */
function summary(e: Entry | undefined, back: boolean): FileHistoryStep | null {
  if (!e) return null
  const moving: string[] = []
  const holding: string[] = []
  for (const s of e.steps) {
    const [from, to] = back ? [s.b, s.a] : [s.a, s.b]
    if (isPath(from)) (isPath(to) ? moving : holding).push(from.path)
  }
  return { id: e.id, kind: e.kind, names: e.names, moving, holding }
}

/** 作业文件夹（来自渲染进程） */
function checkDir(dir: unknown): string {
  if (typeof dir !== 'string') throw new UserError('参数不对')
  return normalizeRepoPath(dir, true)
}

/** 作业文件夹 dir 里的一项（不是它本身） */
function inDir(path: unknown, dir: string, what: string): string {
  if (typeof path !== 'string') throw new UserError('参数不对')
  const n = normalizeRepoPath(path)
  if (n === dir || !inside(n, dir)) throw new UserError(what)
  return n
}

/** 这份作业的历史：下一次撤销 / 重做的是哪一步（没有是 null） */
export function peek(ctx: AppContext, courseId: string, dir: unknown): { undo: FileHistoryStep | null; redo: FileHistoryStep | null } {
  const h = stores.get(ctx)?.get(`${courseId}/${checkDir(dir)}`)
  return { undo: summary(h?.undo.at(-1), true), redo: summary(h?.redo.at(-1), false) }
}

async function undoOrRedo(ctx: AppContext, courseId: string, dirIn: unknown, id: unknown, back: boolean): Promise<FileUndoResult> {
  const dir = checkDir(dirIn)
  if (typeof id !== 'string') throw new UserError('参数不对')
  const result = await withWorktreeLock(ctx, courseId, async () => {
    const h = historyOf(ctx, courseId, dir)
    const [from, to] = back ? [h.undo, h.redo] : [h.redo, h.undo]
    const entry = from.at(-1)
    if (!entry || entry.id !== id) throw new UserError(`这一步已经${back ? '撤销' : '重做'}过了，或者之后又有了别的操作`)
    const w = whereOf(ctx, courseId, dir, entry.held)
    from.pop()
    const out = await apply(ctx, w, entry, back)
    if (entry.steps.length) to.push(entry)
    else await trashHeld(ctx, entry.held)
    return out
  })
  if (result.moves.length || result.restored.length || result.removed.length) scheduleNotify(ctx, courseId)
  return result
}

/** 撤销这份作业最近的一步（id = peek 看到的那一步，换了就不做） */
export const undo = (ctx: AppContext, courseId: string, dir: unknown, id: unknown): Promise<FileUndoResult> => undoOrRedo(ctx, courseId, dir, id, true)
/** 重做最近撤销的一步 */
export const redo = (ctx: AppContext, courseId: string, dir: unknown, id: unknown): Promise<FileUndoResult> => undoOrRedo(ctx, courseId, dir, id, false)

// ---------------- 记下文件栏里的操作 ----------------

/** 新建的、复制进来的（paths）：撤销 = 拿走放着，重做 = 放回来（连同后来写进去的内容）。在工作区锁里调用 */
async function recordArrived(ctx: AppContext, courseId: string, dir: string, kind: FileActionKind, paths: string[]): Promise<void> {
  const root = requireFolder(ctx, courseId).localPath
  const entry = newEntry(ctx, courseId, dir, kind)
  for (const [i, path] of paths.entries()) {
    entry.names.push(posix.basename(path))
    entry.steps.push({ a: { slot: i, name: posix.basename(path) }, b: { path }, id: await idOf(join(root, path)) })
  }
  await record(ctx, entry)
}

/** 文件栏里新建（见 Api['files']['create']）：建好后记一步 */
export async function create(ctx: AppContext, courseId: string, path: unknown, type: 'file' | 'dir', dir: unknown): Promise<void> {
  const d = checkDir(dir)
  const p = inDir(path, d, '只能建在这份作业的文件夹里')
  await files.create(ctx, courseId, p, type, () => recordArrived(ctx, courseId, d, 'create', [p]))
}

/** 文件栏里重命名（见 Api['files']['rename']）：改好后记一步 */
export async function rename(ctx: AppContext, courseId: string, from: unknown, to: unknown, dir: unknown): Promise<void> {
  const d = checkDir(dir)
  const f = inDir(from, d, '只能改这份作业文件夹里的文件和文件夹')
  const t = inDir(to, d, '只能改这份作业文件夹里的文件和文件夹')
  await files.rename(ctx, courseId, f, t, async () => {
    if (f === t) return
    const entry = newEntry(ctx, courseId, d, 'rename')
    entry.names.push(posix.basename(f))
    entry.steps.push({ a: { path: f }, b: { path: t }, id: await idOf(join(requireFolder(ctx, courseId).localPath, t)) })
    await record(ctx, entry)
  })
}

/** 复制进文件栏（从 Finder 拖进来、粘贴）：先检查复制到的文件夹在作业文件夹 dir 里，返回复制好之后（还在工作区锁里）记一步的 */
export function importTracker(ctx: AppContext, courseId: string, dir: unknown, destDir: unknown): (r: ImportResult) => Promise<void> {
  const d = checkDir(dir)
  if (typeof destDir !== 'string') throw new UserError('参数不对')
  if (!inside(normalizeRepoPath(destDir, true), d)) throw new UserError('只能复制到这份作业的文件夹里')
  return (r) => recordArrived(ctx, courseId, d, 'import', r.items.map((i) => i.path))
}

/**
 * AI 工具写文件（见 agentOps.ts 的 write_file）：只能写在作业文件夹 dir 里，路径的每一级都不能是符号链接，文件本身也不能是。
 * 没有这个文件：建好（缺的上级文件夹一起建），记一步「新建」（撤销 = 拿走放着，和文件栏里新建一样）。
 * 已经有了：新的内容先写在这一步的暂存文件夹里，原来的那个放进去、新的放到原处（权限照原来的），记一步「修改」——
 * 文件栏里 ⌘Z 换回原来的那个，⇧⌘Z 再换成新的（之后在编辑器里又改过的照样跟着这个文件走）。返回是不是新建的。
 * guard：拿到工作区锁之后、动文件之前再查一次（等锁的时候学生可能在编辑器里改了这个文件），抛错就不写
 */
export async function writeTracked(
  ctx: AppContext,
  courseId: string,
  dir: unknown,
  path: unknown,
  content: string,
  guard?: () => void
): Promise<{ created: boolean }> {
  const d = checkDir(dir)
  const p = inDir(path, d, '只能写这份作业文件夹里的文件')
  if (typeof content !== 'string') throw new UserError('参数不对')
  const name = posix.basename(p)
  const result = await withWorktreeLock(ctx, courseId, async () => {
    guard?.()
    const entry = newEntry(ctx, courseId, d, 'create')
    const w = whereOf(ctx, courseId, d, entry.held)
    checkPath(w, p)
    const abs = join(w.root, p)
    const st = await fsp.lstat(abs).catch(() => null)
    if (st?.isSymbolicLink()) throw new UserError(`「${name}」是符号链接（替身），不能通过它写文件`)
    if (st && !st.isFile()) throw new UserError(`「${name}」是一个文件夹，不是文件`)
    if (!st) {
      await fsp.mkdir(dirname(abs), { recursive: true })
      await fsp.writeFile(abs, content, { flag: 'wx' })
      entry.names.push(name)
      entry.steps.push({ a: { slot: 0, name }, b: { path: p }, id: await idOf(abs) })
      await record(ctx, entry)
      return { created: true }
    }
    entry.kind = 'edit'
    const fresh = slotPath(entry, { slot: 1, name })
    await fsp.mkdir(dirname(fresh), { recursive: true })
    await fsp.writeFile(fresh, content, { flag: 'wx' })
    await fsp.chmod(fresh, st.mode & 0o777)
    const old: Step = { a: { path: p }, b: { slot: 0, name }, id: null }
    const next: Step = { a: { slot: 1, name }, b: { path: p }, id: null }
    try {
      old.id = await transfer(w, old.a, old.b, null)
      try {
        next.id = await transfer(w, next.a, next.b, null)
      } catch (err) {
        // 新的放不过去：原来的放回去，什么都没改
        await transfer(w, old.b, old.a, old.id).catch(() => {})
        throw err
      }
    } catch (err) {
      await fsp.rm(fresh, { force: true }).catch(() => {})
      await prune(ctx, entry.held)
      throw err
    }
    entry.names.push(name)
    entry.steps.push(old, next)
    await record(ctx, entry)
    return { created: false }
  })
  scheduleNotify(ctx, courseId)
  return result
}

/**
 * 文件栏里删除（见 Api['files']['remove']）：不问，一项一项放到这一步的暂存文件夹里（撤销时放回来，不再记着时才移到废纸篓）；
 * 选了文件夹又选了它里面的只删文件夹；删不了的说原因，别的照常删。一次删几项算一步。
 * guard：拿到工作区锁之后、动文件之前调用（AI 工具删除时再查一次编辑器里有没保存的），抛错就什么都不删
 */
export async function remove(ctx: AppContext, courseId: string, input: unknown, guard?: () => void): Promise<RemoveResult> {
  const i = input as { dir?: unknown; paths?: unknown } | null
  if (!i || typeof i !== 'object' || !Array.isArray(i.paths)) throw new UserError('参数不对')
  const dir = checkDir(i.dir)
  if (!i.paths.length || i.paths.length > MAX_ITEMS) throw new UserError(`一次最多删除 ${MAX_ITEMS} 项`)
  const all = [...new Set(i.paths.map((p: unknown) => inDir(p, dir, '只能删除这份作业文件夹里的文件和文件夹')))]
  const top = all.filter((p) => !all.some((q) => q !== p && inside(p, q)))
  const result = await withWorktreeLock(ctx, courseId, async () => {
    guard?.()
    const entry = newEntry(ctx, courseId, dir, 'delete')
    const w = whereOf(ctx, courseId, dir, entry.held)
    const out: RemoveResult = { removed: [], failed: [], undoId: null }
    for (const path of top) {
      const name = posix.basename(path)
      const step: Step = { a: { path }, b: { slot: entry.steps.length, name }, id: null }
      try {
        step.id = await transfer(w, step.a, step.b, null)
        entry.steps.push(step)
        entry.names.push(name)
        out.removed.push(path)
      } catch (err) {
        out.failed.push({ path, error: moveError(err, name, '删除') })
      }
    }
    await record(ctx, entry)
    if (entry.steps.length) out.undoId = entry.id
    return out
  })
  if (result.removed.length) scheduleNotify(ctx, courseId)
  return result
}

// ---------------- 退出、启动时 ----------------

/** 有没有放着的（退出应用前看要不要先移到废纸篓） */
export function hasHeldFiles(ctx: AppContext): boolean {
  return existsSync(heldRoot(ctx))
}

/**
 * 退出应用时、启动时：都不再能撤销 / 重做，放着的都移到废纸篓（各门课在工作区锁里，不和正在进行的撤销撞车）；
 * 上次没来得及（应用崩溃了）留在应用数据目录里的也是
 */
export async function trashHeldFiles(ctx: AppContext): Promise<void> {
  const all = stores.get(ctx)
  stores.delete(ctx)
  for (const h of all?.values() ?? []) for (const e of [...h.undo, ...h.redo]) await withWorktreeLock(ctx, e.courseId, () => trashHeld(ctx, e.held))
  // 这之后才记下的（启动时马上就删了东西）不是留下的
  const live = (id: string): boolean => [...(stores.get(ctx)?.values() ?? [])].some((h) => [...h.undo, ...h.redo].some((e) => e.id === id))
  for (const id of await fsp.readdir(heldRoot(ctx)).catch(() => [])) if (!live(id)) await trashHeld(ctx, join(heldRoot(ctx), id))
}
