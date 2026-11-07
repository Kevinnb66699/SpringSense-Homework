// 文件树里拖动移动文件、文件夹（#38）：一次移动几项、重名时替换 / 保留两者 / 不移动、撤销。
// 来自渲染进程的路径都在这里重新校验：只在作业文件夹里移动，不经过符号链接，替换掉的先放在应用数据目录里，撤销时放回，之后移到废纸篓（不会直接删掉）
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { keepBothName } from '@shared/fileMove'
import type { MoveChoice, MoveConflict, MoveResult, UndoMoveResult } from '@shared/types'
import { withWorktreeLock, type AppContext } from './context'
import { UserError } from './errors'
import { existsNoFollow, normalizeRepoPath, requireRepoCourse, scheduleNotify } from './files'

/** 一次最多移动这么多项 */
const MAX_ITEMS = 2000
/** 渲染进程一直没说提示收起了（页面重新载入了等）：过了这么久也不再能撤销，替换掉的移到废纸篓 */
const UNDO_TTL_MS = 10 * 60 * 1000
const CHOICES = new Set<unknown>(['replace', 'keepBoth', 'skip'] satisfies MoveChoice[])

/** 替换掉、暂时放着的一项：path = 它在仓库里原来的位置，abs = 放在哪（应用数据目录的 move-held/<undoId>/<序号>/<原来的名字>，移到废纸篓时还是原来的名字） */
interface Held {
  path: string
  abs: string
}

interface MoveRecord {
  courseId: string
  /** id：移过去之后它是哪一个（磁盘号:inode，同一块磁盘上改名、在原处保存都不变）；撤销时认这个，不只认路径（读不出来是 null，只认路径） */
  moved: (MoveResult['moved'][number] & { id: string | null })[]
  held: Held[]
  timer: ReturnType<typeof setTimeout>
}

/** 还能撤销的移动（undoId → 记录）；撤销了、提示收起了就删掉 */
const pending = new Map<string, MoveRecord>()

const heldRoot = (ctx: AppContext): string => join(ctx.paths.userData, 'move-held')
const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name)
const parentOf = (rel: string): string => rel.slice(0, Math.max(0, rel.lastIndexOf('/')))
/** path 等于 base 或在 base 里面（base 是 '' = 仓库根时什么都在里面） */
const inside = (path: string, base: string): boolean => !base || path === base || path.startsWith(`${base}/`)
/** 名字撞不撞：不区分大小写、不管 Unicode 的写法（macOS 的磁盘默认这样） */
const fold = (name: string): string => name.normalize('NFC').toLowerCase()
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
/** 这一项是磁盘上的哪一个（不跟随符号链接）；不在了是 null */
const idOf = async (abs: string): Promise<string | null> => {
  const st = await fsp.lstat(abs, { bigint: true }).catch(() => null)
  return st ? `${st.dev}:${st.ino}` : null
}

/** 移动不了的原因（给学生看） */
function moveError(err: unknown, name: string): string {
  if (err instanceof UserError) return err.message
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'EACCES' || code === 'EPERM') return `没有权限移动「${name}」`
  if (code === 'EBUSY') return `「${name}」正在被别的程序使用`
  if (code === 'ENOENT') return `「${name}」不存在或已被删除`
  return errText(err)
}

/**
 * rel（不存在时从它最近的已存在的上级算）和它的每一级上级都不是符号链接：解析链接后的真实位置就是字面上的位置。
 * 经过链接的话会挪到别的地方去（链接指到仓库里别的作业、仓库外面都不行）
 */
function assertNoLinks(root: string, realRoot: string, rel: string): void {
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
async function moveEntry(from: string, to: string): Promise<void> {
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

/** 删掉一次移动的暂存文件夹里空了的文件夹（只删空的：移到废纸篓失败、还留在里面的不动） */
async function pruneHoldDir(ctx: AppContext, undoId: string): Promise<void> {
  const dir = join(heldRoot(ctx), undoId)
  for (const n of await fsp.readdir(dir).catch(() => [])) await fsp.rmdir(join(dir, n)).catch(() => {})
  await fsp.rmdir(dir).catch(() => {})
  await fsp.rmdir(heldRoot(ctx)).catch(() => {})
}

/** 替换掉的移到废纸篓；移不了的留在暂存文件夹里（不删），下次启动时再试 */
async function trashHeld(ctx: AppContext, undoId: string, held: Held[]): Promise<void> {
  for (const h of held) await ctx.shell.trash(h.abs).catch((err) => console.error('[move] 替换掉的移到废纸篓失败', h.abs, err))
  await pruneHoldDir(ctx, undoId)
}

interface Input {
  dir: string
  paths: string[]
  dest: string
  resolutions: Record<string, MoveChoice>
}

function checkInput(input: unknown): Input {
  const i = input as { dir?: unknown; paths?: unknown; dest?: unknown; resolutions?: unknown } | null
  if (!i || typeof i !== 'object' || typeof i.dir !== 'string' || typeof i.dest !== 'string' || !Array.isArray(i.paths)) throw new UserError('参数不对')
  if (!i.paths.length || i.paths.length > MAX_ITEMS) throw new UserError(`一次最多移动 ${MAX_ITEMS} 项`)
  const dir = normalizeRepoPath(i.dir, true)
  const dest = normalizeRepoPath(i.dest, true)
  if (!inside(dest, dir)) throw new UserError('只能移到这份作业的文件夹里')
  const paths = i.paths.map((p: unknown) => {
    if (typeof p !== 'string') throw new UserError('参数不对')
    const n = normalizeRepoPath(p)
    if (n === dir || !inside(n, dir)) throw new UserError('只能移动这份作业文件夹里的文件和文件夹')
    return n
  })
  const resolutions: Record<string, MoveChoice> = Object.create(null)
  if (i.resolutions !== undefined) {
    if (!i.resolutions || typeof i.resolutions !== 'object' || Array.isArray(i.resolutions)) throw new UserError('参数不对')
    for (const [k, v] of Object.entries(i.resolutions)) {
      if (!CHOICES.has(v)) throw new UserError('参数不对')
      resolutions[normalizeRepoPath(k)] = v as MoveChoice
    }
  }
  return { dir, paths, dest, resolutions }
}

interface Item {
  path: string
  name: string
  type: 'file' | 'dir'
}

async function moveLocked(ctx: AppContext, courseId: string, { paths, dest, resolutions }: Input): Promise<MoveResult> {
  const result: MoveResult = { conflicts: [], moved: [], replaced: [], skipped: [], failed: null, notMoved: [], undoId: null }
  const root = requireRepoCourse(ctx, courseId).localPath
  const realRoot = realpathSync(root)
  assertNoLinks(root, realRoot, dest)
  const destAbs = join(root, dest)

  // 选了文件夹又选了它里面的：只移动文件夹（里面的跟着走）；已经在这个文件夹里的不动
  const all = [...new Set(paths)]
  const items: Item[] = []
  for (const path of all.filter((p) => !all.some((q) => q !== p && inside(p, q)))) {
    if (parentOf(path) === dest) continue
    const name = posix.basename(path)
    assertNoLinks(root, realRoot, parentOf(path))
    const st = await fsp.lstat(join(root, path)).catch(() => null)
    if (!st) throw new UserError(`「${name}」不存在或已被删除`)
    const type = st.isDirectory() ? 'dir' : 'file'
    if (type === 'dir' && inside(dest, path)) throw new UserError(`不能把「${name}」移到它自己里面`)
    items.push({ path, name, type })
  }
  if (!items.length) return result
  for (const [i, a] of items.entries())
    if (items.some((b, j) => j < i && fold(b.name) === fold(a.name))) throw new UserError(`要移动的里面不止一个叫「${a.name}」，放不进同一个文件夹`)
  // 树里还显示着、磁盘上已经没有的文件夹（里面提交过的文件删掉了还没提交）：建出来（和复制进来一样）
  await fsp.mkdir(destAbs, { recursive: true }).catch(() => {})
  if (!(await fsp.lstat(destAbs).catch(() => null))?.isDirectory()) throw new UserError('要移到的位置不是文件夹')

  // 和目标文件夹里已有的重名（磁盘说了算：不区分大小写的磁盘上只是大小写不同也算）；已有的那个显示它在磁盘上的名字
  const destNames = await fsp.readdir(destAbs)
  const conflicts = new Map<string, MoveConflict>()
  for (const it of items) {
    const st = await fsp.lstat(join(destAbs, it.name)).catch(() => null)
    if (!st) continue
    const existing = joinRel(dest, destNames.find((n) => n === it.name) ?? destNames.find((n) => fold(n) === fold(it.name)) ?? it.name)
    conflicts.set(it.path, { from: it.path, type: it.type, existing, existingType: st.isDirectory() ? 'dir' : 'file', canReplace: !all.some((p) => inside(p, existing)) })
  }
  const open = [...conflicts.values()].filter((c) => !resolutions[c.from])
  if (open.length) return { ...result, conflicts: open }
  for (const c of conflicts.values())
    if (resolutions[c.from] === 'replace' && !c.canReplace) throw new UserError(`「${posix.basename(c.existing)}」里面有要移动的项目，不能替换它`)

  const undoId = randomUUID()
  const held: Held[] = []
  const ids: (string | null)[] = []
  // 保留两者的新名字不能用这次别的项目要用的名字（它们没重名、按自己的名字移过来）：不然排在后面的那一项会因为同名移不过来
  const ownNames = new Set(items.filter((it) => !conflicts.has(it.path)).map((it) => fold(it.name)))
  const taken = (n: string): boolean => existsNoFollow(join(destAbs, n)) || ownNames.has(fold(n))
  for (const [i, it] of items.entries()) {
    const c = conflicts.get(it.path)
    const choice = c ? resolutions[it.path] : undefined
    if (choice === 'skip') {
      result.skipped.push(it.path)
      continue
    }
    const to = joinRel(dest, choice === 'keepBoth' ? keepBothName(it.name, it.type === 'dir', taken) : it.name)
    let hold: Held | null = null
    try {
      if (choice === 'replace' && c) {
        hold = { path: c.existing, abs: join(heldRoot(ctx), undoId, String(held.length), posix.basename(c.existing)) }
        await fsp.mkdir(dirname(hold.abs), { recursive: true })
        await moveEntry(join(root, c.existing), hold.abs)
      }
      // 重名的上面都看过了，这时（持有工作区锁）还有同名的是别的程序刚放进来的：不覆盖（rename 会直接盖掉文件）
      if (existsNoFollow(join(root, to))) throw new UserError('目标文件夹里已经有同名的了')
      await fsp.rename(join(root, it.path), join(root, to))
      result.moved.push({ from: it.path, to, type: it.type })
      ids.push(await idOf(join(root, to)))
      if (hold) {
        held.push(hold)
        result.replaced.push(hold.path)
      }
    } catch (err) {
      // 这一项没移动成：替换掉的放回原处；放不回去就留着，之后和别的一起移到废纸篓（不会丢）
      if (hold && existsNoFollow(hold.abs) && !(await moveEntry(hold.abs, join(root, hold.path)).then(() => true, () => false))) held.push(hold)
      result.failed = { from: it.path, error: moveError(err, it.name) }
      for (const rest of items.slice(i + 1)) (conflicts.has(rest.path) && resolutions[rest.path] === 'skip' ? result.skipped : result.notMoved).push(rest.path)
      break
    }
  }
  if (result.moved.length || held.length) {
    const timer = setTimeout(() => void finishMove(ctx, courseId, undoId).catch((err) => console.error('[move] finish', err)), UNDO_TTL_MS)
    timer.unref?.()
    pending.set(undoId, { courseId, moved: result.moved.map((m, k) => ({ ...m, id: ids[k] })), held, timer })
    if (result.moved.length) result.undoId = undoId
  }
  if (!held.length) await pruneHoldDir(ctx, undoId)
  return result
}

/** 文件树里拖动移动（见 Api['files']['move']） */
export async function move(ctx: AppContext, courseId: string, input: unknown): Promise<MoveResult> {
  const checked = checkInput(input)
  const result = await withWorktreeLock(ctx, courseId, () => moveLocked(ctx, courseId, checked))
  if (result.moved.length) scheduleNotify(ctx, courseId)
  return result
}

/** 撤销一次拖动移动：倒着把移动了的放回原处，再把替换掉的放回来；放不回去的说原因（替换掉的放不回去就移到废纸篓） */
export async function undoMove(ctx: AppContext, courseId: string, undoId: unknown): Promise<UndoMoveResult> {
  if (typeof undoId !== 'string') throw new UserError('参数不对')
  const result = await withWorktreeLock(ctx, courseId, async () => {
    const rec = pending.get(undoId)
    if (!rec || rec.courseId !== courseId) throw new UserError('已经过了能撤销的时候')
    const root = requireRepoCourse(ctx, courseId).localPath
    pending.delete(undoId)
    clearTimeout(rec.timer)
    const realRoot = realpathSync(root)
    const out: UndoMoveResult = { restored: [], failed: [] }
    const putBack = async (from: string, to: string, how: (a: string, b: string) => Promise<void>): Promise<void> => {
      assertNoLinks(root, realRoot, parentOf(to))
      if (existsNoFollow(join(root, to))) throw new UserError('原来的位置又有了同名的')
      await fsp.mkdir(dirname(join(root, to)), { recursive: true })
      await how(from, join(root, to))
    }
    for (const m of [...rec.moved].reverse()) {
      try {
        assertNoLinks(root, realRoot, parentOf(m.to))
        const id = await idOf(join(root, m.to))
        if (!id) throw new UserError('它已经不在移过去的地方了')
        // 那里现在是别的（之后又有移动、替换把它换掉了）：不把别的放回原处
        if (m.id && id !== m.id) throw new UserError('移过去的那个已经被换掉了（之后又移动或替换过）')
        await putBack(join(root, m.to), m.from, fsp.rename)
        out.restored.push({ from: m.to, to: m.from })
      } catch (err) {
        out.failed.push({ path: m.from, error: moveError(err, posix.basename(m.from)) })
      }
    }
    for (const h of rec.held) {
      try {
        await putBack(h.abs, h.path, moveEntry)
      } catch (err) {
        const trashed = await ctx.shell.trash(h.abs).then(
          () => true,
          () => false
        )
        out.failed.push({ path: h.path, error: `${moveError(err, posix.basename(h.path))}${trashed ? '，被替换掉的那个已经移到废纸篓' : ''}` })
      }
    }
    await pruneHoldDir(ctx, undoId)
    return out
  })
  scheduleNotify(ctx, courseId)
  return result
}

/** 不再能撤销了（提示收起了）：这次替换掉的移到废纸篓 */
export async function finishMove(ctx: AppContext, courseId: string, undoId: unknown): Promise<void> {
  if (typeof undoId !== 'string') throw new UserError('参数不对')
  await withWorktreeLock(ctx, courseId, async () => {
    const rec = pending.get(undoId)
    if (!rec || rec.courseId !== courseId) return
    pending.delete(undoId)
    clearTimeout(rec.timer)
    await trashHeld(ctx, undoId, rec.held)
  })
}

/** 有没有替换掉、还放着的（退出应用前看要不要先移到废纸篓） */
export function hasHeldMoves(ctx: AppContext): boolean {
  return pending.size > 0 || existsSync(heldRoot(ctx))
}

/** 退出应用时、启动时：都不再能撤销，替换掉的都移到废纸篓；上次没来得及（应用崩溃了）留在应用数据目录里的也是 */
export async function trashHeldMoves(ctx: AppContext): Promise<void> {
  for (const [id, rec] of [...pending]) {
    pending.delete(id)
    clearTimeout(rec.timer)
    await trashHeld(ctx, id, rec.held)
  }
  for (const id of await fsp.readdir(heldRoot(ctx)).catch(() => [])) {
    const dir = join(heldRoot(ctx), id)
    const left: Held[] = []
    for (const n of await fsp.readdir(dir).catch(() => [])) for (const name of await fsp.readdir(join(dir, n)).catch(() => [])) left.push({ path: name, abs: join(dir, n, name) })
    await trashHeld(ctx, id, left)
  }
}
