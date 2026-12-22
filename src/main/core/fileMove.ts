// 文件树里拖动移动文件、文件夹（#38）：一次移动几项、重名时替换 / 保留两者 / 不移动。移动了的记到文件栏的撤销历史里（见 fileHistory.ts）。
// 来自渲染进程的路径都在这里重新校验：只在作业文件夹里移动，不经过符号链接；替换掉的先放在应用数据目录里，撤销时放回，不再能撤销时才移到废纸篓（不会直接删掉）
import { realpathSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { keepBothName } from '@shared/fileMove'
import type { MoveChoice, MoveConflict, MoveResult } from '@shared/types'
import { withWorktreeLock, type AppContext } from './context'
import { UserError } from './errors'
import { assertNoLinks, idOf, inside, MAX_ITEMS, moveEntry, moveError, newEntry, parentOf, record, slotPath, type Step } from './fileHistory'
import { existsNoFollow, normalizeRepoPath, requireFolder, scheduleNotify } from './files'

const CHOICES = new Set<unknown>(['replace', 'keepBoth', 'skip'] satisfies MoveChoice[])

const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name)
/** 名字撞不撞：不区分大小写、不管 Unicode 的写法（macOS 的磁盘默认这样） */
const fold = (name: string): string => name.normalize('NFC').toLowerCase()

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

async function moveLocked(ctx: AppContext, courseId: string, { dir, paths, dest, resolutions }: Input): Promise<MoveResult> {
  const result: MoveResult = { conflicts: [], moved: [], replaced: [], skipped: [], failed: null, notMoved: [], undoId: null }
  const { localPath: root, check } = requireFolder(ctx, courseId)
  const realRoot = realpathSync(root)
  assertNoLinks(root, realRoot, dest)
  const destAbs = join(root, dest)
  check?.(destAbs)

  // 选了文件夹又选了它里面的：只移动文件夹（里面的跟着走）；已经在这个文件夹里的不动
  const all = [...new Set(paths)]
  const items: Item[] = []
  for (const path of all.filter((p) => !all.some((q) => q !== p && inside(p, q)))) {
    if (parentOf(path) === dest) continue
    const name = posix.basename(path)
    assertNoLinks(root, realRoot, parentOf(path))
    const st = await fsp.lstat(join(root, path)).catch(() => null)
    if (!st) throw new UserError(`「${name}」不存在或已被删除`)
    check?.(join(root, path), true)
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
  for (const c of conflicts.values()) {
    if (resolutions[c.from] !== 'replace') continue
    if (!c.canReplace) throw new UserError(`「${posix.basename(c.existing)}」里面有要移动的项目，不能替换它`)
    check?.(join(root, c.existing), true)
  }

  // 撤销历史里的这一步：替换掉的先放到这一步的暂存文件夹里（原来的位置 → 放着的地方），移动了的（原来的位置 → 移过去的位置），按做的顺序
  const entry = newEntry(ctx, courseId, dir, 'move')
  let slots = 0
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
    let hold: { step: Step; abs: string; path: string } | null = null
    try {
      if (choice === 'replace' && c) {
        const slot = { slot: slots++, name: posix.basename(c.existing) }
        hold = { step: { a: { path: c.existing }, b: slot, id: null }, abs: slotPath(entry, slot), path: c.existing }
        await fsp.mkdir(dirname(hold.abs), { recursive: true })
        await moveEntry(join(root, c.existing), hold.abs)
      }
      // 重名的上面都看过了，这时（持有工作区锁）还有同名的是别的程序刚放进来的：不覆盖（rename 会直接盖掉文件）
      if (existsNoFollow(join(root, to))) throw new UserError('目标文件夹里已经有同名的了')
      await fsp.rename(join(root, it.path), join(root, to))
      result.moved.push({ from: it.path, to, type: it.type })
      if (hold) {
        entry.steps.push(hold.step)
        result.replaced.push(hold.path)
      }
      entry.steps.push({ a: { path: it.path }, b: { path: to }, id: await idOf(join(root, to)) })
      entry.names.push(it.name)
    } catch (err) {
      // 这一项没移动成：替换掉的放回原处；放不回去就留着（撤销时放回原处，不再记着时和别的一起移到废纸篓，不会丢）
      if (hold && existsNoFollow(hold.abs) && !(await moveEntry(hold.abs, join(root, hold.path)).then(() => true, () => false))) entry.steps.push(hold.step)
      result.failed = { from: it.path, error: moveError(err, it.name) }
      for (const rest of items.slice(i + 1)) (conflicts.has(rest.path) && resolutions[rest.path] === 'skip' ? result.skipped : result.notMoved).push(rest.path)
      break
    }
  }
  await record(ctx, entry)
  if (result.moved.length) result.undoId = entry.id
  return result
}

/** 文件树里拖动移动（见 Api['files']['move']）：移动了的记到撤销历史里（files.undo 撤销，替换掉的一起放回来） */
export async function move(ctx: AppContext, courseId: string, input: unknown): Promise<MoveResult> {
  const checked = checkInput(input)
  const result = await withWorktreeLock(ctx, courseId, () => moveLocked(ctx, courseId, checked))
  if (result.moved.length) scheduleNotify(ctx, courseId)
  return result
}
