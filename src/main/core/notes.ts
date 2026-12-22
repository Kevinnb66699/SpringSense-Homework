// 「笔记」页的文件夹：这台电脑上的一个普通文件夹，和课程、作业、GitHub 都无关。
// 文件操作和作业的共用 files.ts / fileHistory.ts / fileMove.ts：用一个假的「课程编号」（见 notesId）代替课程，作业文件夹是 ''（整个笔记文件夹）。
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { Course, NotesFolder } from '@shared/types'
import type { AppContext } from './context'
import { UserError } from './errors'
import { isInside, sameDir } from './localFolder'

/** 文件操作要用的：在哪、叫什么（课程的仓库，或笔记文件夹） */
export interface FolderRef extends Pick<Course, 'id' | 'name' | 'localPath'> {
  /** 不能动 abs 时报错（见 courseGuard）。entry：动的是这一项本身（改名、移动、删除），它里面的也算 */
  check?: ((abs: string, entry?: boolean) => void) | undefined
}

/** 课程编号是「组织__仓库」，不会以 ~ 开头 */
const PREFIX = '~notes-'
/** 换成别的文件夹时，里面的文件和文件夹最多这么多（防止选了「文稿」这种很大的文件夹，文件栏打开很慢） */
const MAX_ENTRIES = 10_000

const rootOf = (ctx: AppContext): string => ctx.config.get().notesFolder ?? ctx.paths.notes
/** 编号跟着文件夹走：换了文件夹之后，拿旧编号来保存、撤销的一律不认，不会写到新的文件夹里 */
const notesId = (root: string): string => PREFIX + createHash('sha256').update(root).digest('hex').slice(0, 12)

export const isNotesId = (id: string): boolean => id.startsWith(PREFIX)

/**
 * 默认的文件夹这次运行期间见过（在用）：之后不见了（在 Finder 里移走、改了名）和自己选的一样说找不到，不悄悄再建一个空的——
 * 不然原来的改不回这个名字。选「重新建一个」（setNotesFolder(null)）才重新开始
 */
const seenDefault = new WeakSet<AppContext>()

const isDir = (p: string): boolean => !!statSync(p, { throwIfNoEntry: false })?.isDirectory()

/**
 * 正好放在笔记文件夹里面的课程仓库（文件树里不显示）不从「笔记」页动：里面的不读不写（作业在作业工作区里改，和同步互相等），
 * 装着仓库的文件夹（在这里看上去是空的）不改名、不移动、不删除——会连没提交的作业一起拿走
 */
function courseGuard(ctx: AppContext, root: string): FolderRef['check'] {
  const repos = ctx.config.get().courses.filter((c) => existsSync(c.localPath) && isInside(c.localPath, root))
  if (!repos.length) return undefined
  return (abs, entry = false) => {
    const own = repos.find((c) => isInside(abs, c.localPath))
    if (own) throw new UserError(`这是课程「${own.name}」的仓库，请在作业工作区里打开`)
    const held = entry ? repos.find((c) => isInside(c.localPath, abs)) : undefined
    if (held) throw new UserError(`里面有课程「${held.name}」的仓库，不能在「笔记」页里移动、改名或删除它`)
  }
}

/**
 * 编号 id 的笔记文件夹。默认的文件夹还没有时建出来（create 为 false 时不建：只是打开「笔记」页看看，不往个人主目录里放东西）；
 * 自己选的找不到了（移走了、移动硬盘没插）就报错，不在原来的位置建一个空的
 */
export function requireNotesFolder(ctx: AppContext, id: string, create = true): FolderRef {
  const root = rootOf(ctx)
  if (id !== notesId(root)) throw new UserError('笔记文件夹已经换了，请重新打开「笔记」页')
  if (!isDir(root)) {
    if (ctx.config.get().notesFolder || seenDefault.has(ctx)) throw new UserError(`找不到笔记文件夹：${root}`)
    if (create) mkdirSync(root, { recursive: true })
  }
  if (!ctx.config.get().notesFolder && isDir(root)) seenDefault.add(ctx)
  return { id, name: basename(root), localPath: root, check: courseGuard(ctx, root) }
}

/** 笔记的文件树里不显示的：以 . 开头的（.obsidian、.trash 等），和正好放在里面的课程仓库（作业在作业工作区里改） */
export function hiddenInNotes(ctx: AppContext): (name: string, abs: string) => boolean {
  const repos = new Set(ctx.config.get().courses.map((c) => resolve(c.localPath)))
  return (name, abs) => name.startsWith('.') || repos.has(abs)
}

export function notesFolder(ctx: AppContext): NotesFolder {
  const root = rootOf(ctx)
  const custom = !!ctx.config.get().notesFolder
  return { id: notesId(root), path: root, name: basename(root), isDefault: !custom, missing: (custom || seenDefault.has(ctx)) && !isDir(root) }
}

/** 里面的文件和文件夹（不显示的不算）是不是比 max 多 */
function hasMoreThan(ctx: AppContext, root: string, max: number): boolean {
  const hidden = hiddenInNotes(ctx)
  let count = 0
  const todo = [root]
  for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue // 里面有打不开的文件夹：不算
    }
    for (const e of entries) {
      const abs = join(dir, e.name)
      if (hidden(e.name, abs)) continue
      if (++count > max) return true
      if (e.isDirectory()) todo.push(abs)
    }
  }
  return false
}

/** 换笔记文件夹（原来的那个和里面的笔记都不动）：必须是已有的、能写的文件夹；null = 用回默认的 */
export function setNotesFolder(ctx: AppContext, path: unknown): NotesFolder {
  let next: string | undefined
  if (path !== null) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new UserError('请选择一个文件夹')
    const dir = resolve(path)
    if (!isDir(dir)) throw new UserError(`找不到这个文件夹：${dir}`)
    try {
      accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK)
    } catch {
      throw new UserError(`没有权限在这个文件夹里写东西：${dir}，请换一个文件夹`)
    }
    if (isInside(ctx.paths.home, dir)) throw new UserError('这个文件夹太大了，请选它里面的一个文件夹，或者新建一个')
    if (isInside(dir, ctx.paths.userData)) throw new UserError('这是应用自己的数据文件夹，里面的东西可能会被应用清理掉。请换一个文件夹')
    const course = ctx.config.get().courses.find((c) => existsSync(c.localPath) && isInside(dir, c.localPath))
    if (course) throw new UserError(`这个文件夹在课程「${course.name}」的仓库里面，笔记会和作业一起提交。请换一个`)
    if (hasMoreThan(ctx, dir, MAX_ENTRIES)) throw new UserError(`这个文件夹里的东西太多了（超过 ${MAX_ENTRIES} 个文件），请选一个专门放笔记的文件夹`)
    if (!(existsSync(ctx.paths.notes) && sameDir(dir, ctx.paths.notes))) next = dir
  }
  seenDefault.delete(ctx)
  ctx.config.update((c) => {
    if (next) c.notesFolder = next
    else delete c.notesFolder
  })
  return notesFolder(ctx)
}
