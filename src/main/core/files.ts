// 课程仓库内的文件操作。来自渲染进程的路径一律经过 resolveInRepo 校验。
import { constants as fsConstants, lstatSync, realpathSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, resolve, sep, win32 } from 'node:path'
import type { Course, FileContent, FileGitStatus, FileNode, ImportResult } from '@shared/types'
import { topDirOf } from '@shared/fileUrl'
import { requireCourse, withWorktreeLock, type AppContext } from './context'
import { emitCourseStatus } from './courses'
import { UserError } from './errors'
import { isOsJunk } from './localFolder'
import { hiddenInNotes, isNotesId, requireNotesFolder, type FolderRef } from './notes'
import { hasMergeHead, isRepo, statusEntries } from './repo'

const MAX_TEXT_SIZE = 5 * 1024 * 1024
/** GitHub 拒收超过 100MB 的文件（GH001）：提交前检查；复制进仓库时也按这个上限 */
export const MAX_FILE_SIZE = 100 * 1024 * 1024
/** 一次复制进来的上限：防止不小心把很大的文件夹拖进来 */
const MAX_IMPORT_ENTRIES = 2000
const MAX_IMPORT_TOTAL = 1024 * 1024 * 1024
const BINARY_SNIFF = 8000
const SKIP_NAMES = new Set(['.git', '.DS_Store'])
const GENERIC_IMAGE_NAMES = new Set(['image', 'img', 'clipboard', '剪贴板', 'blob', 'untitled', '未命名'])

/** 校验并规范化仓库内相对路径（posix）。allowRoot 时空串 / '.' 表示仓库根，返回 '' */
export function normalizeRepoPath(rel: string, allowRoot = false): string {
  if (typeof rel !== 'string' || rel.includes('\\') || rel.includes('\0') || posix.isAbsolute(rel) || win32.isAbsolute(rel))
    throw new UserError('非法路径')
  const norm = posix.normalize(rel || '.').replace(/\/+$/, '')
  if (norm === '.' || norm === '') {
    if (allowRoot) return ''
    throw new UserError('非法路径')
  }
  const segs = norm.split('/')
  if (segs[0] === '..' || segs.some((s) => s.toLowerCase() === '.git')) throw new UserError('非法路径')
  return norm
}

/** 仓库内相对路径 → 绝对路径；拒绝空串（除非 allowRoot）、绝对路径、反斜杠、越界、.git，以及经符号链接指到仓库外的路径 */
export function resolveInRepo(course: Pick<FolderRef, 'localPath' | 'check'>, rel: string, allowRoot = false): string {
  const norm = normalizeRepoPath(rel, allowRoot)
  if (!norm) return course.localPath
  const abs = join(course.localPath, norm)
  assertRealInside(course.localPath, abs)
  course.check?.(abs)
  return abs
}

/**
 * 同 resolveInRepo，但不跟随最后一级的符号链接：用于移动、删除条目本身（改名、移到废纸篓、丢弃）。
 * 链接文件本身在仓库内即可，指到仓库外或悬空也可以删除、改名；读写仍须经 resolveInRepo。
 */
export function resolveEntryInRepo(course: Pick<FolderRef, 'localPath' | 'check'>, rel: string): string {
  const abs = join(course.localPath, normalizeRepoPath(rel))
  assertRealInside(course.localPath, dirname(abs))
  course.check?.(abs, true)
  return abs
}

export function existsNoFollow(p: string): boolean {
  try {
    lstatSync(p)
    return true
  } catch {
    return false
  }
}

/** 目标（不存在时取最近的已存在祖先）解析符号链接后必须仍在仓库内；悬空或循环的链接一律拒绝 */
function assertRealInside(root: string, abs: string): void {
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch {
    return // 仓库目录还不存在，后续操作自然会失败
  }
  for (let p = abs; ; p = dirname(p)) {
    let real: string
    try {
      real = realpathSync(p)
    } catch {
      // 不存在就看上一级；存在却解析不了的是悬空/循环链接，写入会跟到别处去
      if (existsNoFollow(p) || dirname(p) === p) break
      continue
    }
    if (real === realRoot || real.startsWith(realRoot + sep)) return
    break
  }
  throw new UserError('非法路径')
}

/** 课程存在且本地仓库已 clone */
export function requireRepoCourse(ctx: AppContext, courseId: string): Course {
  const course = requireCourse(ctx, courseId)
  if (!isRepo(course.localPath)) throw new UserError('这门课的仓库还没有下载到本地，请先在课程管理里同步')
  return course
}

/** 文件栏里的操作在哪个文件夹里做：课程的仓库（同 requireRepoCourse），或「笔记」页的文件夹（见 notes.ts；create：默认的还没有时建出来） */
export function requireFolder(ctx: AppContext, id: string, create = true): FolderRef {
  return isNotesId(id) ? requireNotesFolder(ctx, id, create) : requireRepoCourse(ctx, id)
}

/** 大于 5MB 或前 8000 字节含 \0 视为二进制 */
export function isBinary(buf: Buffer): boolean {
  return buf.length > MAX_TEXT_SIZE || buf.subarray(0, BINARY_SNIFF).includes(0)
}

/** 仓库状态变化后通知渲染进程；emitCourseStatus 理应自己吞错，这里再兜一层，保证不影响主操作 */
export async function notifyRepoChanged(ctx: AppContext, courseId: string): Promise<void> {
  ctx.emit({ type: 'assignments-changed' })
  await emitCourseStatus(ctx, courseId).catch(() => {})
}

const notifyTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** 编辑器频繁保存时防抖 1s 再通知；在工作区锁内计算状态，避免 git status 占用 index.lock 与提交/合并撞车。笔记和作业无关，不通知 */
export function scheduleNotify(ctx: AppContext, courseId: string): void {
  if (isNotesId(courseId)) return
  clearTimeout(notifyTimers.get(courseId))
  notifyTimers.set(
    courseId,
    setTimeout(() => {
      notifyTimers.delete(courseId)
      void withWorktreeLock(ctx, courseId, () => notifyRepoChanged(ctx, courseId))
    }, 1000)
  )
}

async function exists(abs: string): Promise<boolean> {
  return fsp.lstat(abs).then(
    () => true,
    () => false
  )
}

function sortNodes(nodes: FileNode[]): void {
  nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) : a.type === 'dir' ? -1 : 1))
  for (const n of nodes) if (n.children) sortNodes(n.children)
}

async function walk(
  abs: string,
  rel: string,
  status: Map<string, FileGitStatus>,
  seen: Set<string>,
  hidden: (name: string, abs: string) => boolean,
  skipUnreadable = false
): Promise<FileNode[]> {
  let entries
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true })
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT') return []
    // 笔记文件夹是你自己选的，里面可能有没权限打开的文件夹：当成空的，别的照常显示
    if (skipUnreadable && rel && (code === 'EACCES' || code === 'EPERM')) return []
    throw err
  }
  const nodes: FileNode[] = []
  for (const e of entries) {
    const path = rel ? `${rel}/${e.name}` : e.name
    const childAbs = join(abs, e.name)
    if (hidden(e.name, childAbs)) continue
    if (e.isDirectory()) {
      nodes.push({ name: e.name, path, type: 'dir', children: await walk(childAbs, path, status, seen, hidden, skipUnreadable) })
    } else {
      seen.add(path)
      const st = await fsp.stat(childAbs).catch(() => null)
      nodes.push({ name: e.name, path, type: 'file', size: st?.size, gitStatus: status.get(path) })
    }
  }
  return nodes
}

/** 把磁盘上已不存在的文件（如已删除但仍被跟踪）按路径插入树中 */
function insertMissing(root: FileNode, path: string, gitStatus: FileGitStatus): void {
  const segs = (root.path ? path.slice(root.path.length + 1) : path).split('/')
  let node = root
  for (let i = 0; i < segs.length - 1; i++) {
    const dirPath = node.path ? `${node.path}/${segs[i]}` : segs[i]
    let child = node.children!.find((c) => c.type === 'dir' && c.name === segs[i])
    if (!child) {
      child = { name: segs[i], path: dirPath, type: 'dir', children: [] }
      node.children!.push(child)
    }
    node = child
  }
  node.children!.push({ name: segs[segs.length - 1], path, type: 'file', gitStatus })
}

/** 递归读取 <localPath>/<dir>，文件带 size 与 gitStatus；已删除但仍被跟踪的文件也出现在树里。笔记没有 gitStatus */
export async function tree(ctx: AppContext, courseId: string, dir: string): Promise<FileNode> {
  const rel = normalizeRepoPath(dir, true)
  if (isNotesId(courseId)) {
    const notes = requireNotesFolder(ctx, courseId, false)
    const children = await walk(resolveInRepo(notes, rel, true), rel, new Map(), new Set(), hiddenInNotes(ctx), true)
    sortNodes(children)
    return { name: rel ? posix.basename(rel) : notes.name, path: rel, type: 'dir', children }
  }
  const course = requireRepoCourse(ctx, courseId)
  const status = new Map<string, FileGitStatus>()
  // .DS_Store 这类系统放的新文件不标「新文件」、不让文件夹显示有改动（和提交面板一样不算改动）
  for (const e of await statusEntries(ctx, course.localPath, rel ? [rel] : [])) if (!isOsJunk(e)) status.set(e.path, e.status)
  const seen = new Set<string>()
  const root: FileNode = {
    name: rel ? posix.basename(rel) : course.name,
    path: rel,
    type: 'dir',
    children: await walk(resolveInRepo(course, rel, true), rel, status, seen, (name) => SKIP_NAMES.has(name))
  }
  for (const [path, gitStatus] of status) {
    if (!seen.has(path) && !SKIP_NAMES.has(posix.basename(path))) insertMissing(root, path, gitStatus)
  }
  sortNodes(root.children!)
  return root
}

export async function read(ctx: AppContext, courseId: string, path: string): Promise<FileContent> {
  const abs = resolveInRepo(requireFolder(ctx, courseId, false), path)
  const st = await fsp.stat(abs).catch(() => null)
  if (!st?.isFile()) throw new UserError('文件不存在或已被删除')
  if (st.size > MAX_TEXT_SIZE) return { kind: 'binary', size: st.size }
  const buf = await fsp.readFile(abs)
  if (isBinary(buf)) return { kind: 'binary', size: buf.length }
  const content = buf.toString('utf8')
  // 笔记停笔就自动保存、也没有 git 能找回来：不是 UTF-8 的（GBK 的旧文件）打开是乱码，存回去原来的内容就没了，所以不让编辑
  if (isNotesId(courseId) && !Buffer.from(content, 'utf8').equals(buf)) return { kind: 'binary', size: buf.length, notUtf8: true }
  return { kind: 'text', content }
}

// 写操作都在工作区锁内执行，不会插进同步的 stash → merge → pop 中间，也不用等推送等网络操作（读操作不加锁）

/** expected：见 keepChanged（笔记自动保存时给）；返回另存的那一份的路径，没有另存就是 null */
export async function write(ctx: AppContext, courseId: string, path: string, content: string, expected?: string): Promise<string | null> {
  const kept = await withWorktreeLock(ctx, courseId, async () => {
    const folder = requireFolder(ctx, courseId)
    const abs = resolveInRepo(folder, path)
    await fsp.mkdir(dirname(abs), { recursive: true })
    const other = expected === undefined ? null : await keepChanged(folder, path, content, expected)
    try {
      await fsp.writeFile(abs, content, 'utf8')
      halfWritten.delete(abs)
    } catch (err) {
      if (expected !== undefined) halfWritten.set(abs, Buffer.from(content, 'utf8'))
      throw err
    }
    return other
  })
  scheduleNotify(ctx, courseId)
  return kept
}

/** 自动保存写到一半失败的（磁盘满了、移动硬盘断开）：绝对路径 → 当时要写的内容。磁盘上剩下的半截是自己写的，不当成别处改的 */
const halfWritten = new Map<string, Buffer>()

/**
 * 磁盘上的 path 既不是 expected（编辑器上次读到、存好的内容）也不是 content（要写的）：在别的程序、别的电脑（iCloud）上改过。
 * 自动保存不是你按的，不能悄悄盖掉：先把那一份另存在旁边，返回它的路径
 */
async function keepChanged(folder: FolderRef, path: string, content: string, expected: string): Promise<string | null> {
  const abs = resolveInRepo(folder, path)
  const disk = await fsp.readFile(abs).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (!disk?.length || [expected, content].some((t) => disk.equals(Buffer.from(t, 'utf8')))) return null
  if (halfWritten.get(abs)?.subarray(0, disk.length).equals(disk)) return null
  const at = (name: string): string => posix.join(posix.dirname(path), name)
  const ext = posix.extname(path)
  const kept = at(await freeName(`${posix.basename(path, ext)}（别处改的）${ext}`, false, (n) => exists(resolveInRepo(folder, at(n)))))
  const keptAbs = resolveInRepo(folder, kept)
  await fsp.writeFile(keptAbs, disk, { flag: 'wx' }).catch(async (err: NodeJS.ErrnoException) => {
    // 只写了一半的不留着（下次又会另存一份）
    if (err.code !== 'EEXIST') await fsp.rm(keptAbs, { force: true }).catch(() => {})
    throw err
  })
  return kept
}

/** track：做好之后（还在工作区锁里）调用，记到文件栏的撤销历史里（见 fileHistory.ts） */
export async function create(ctx: AppContext, courseId: string, path: string, type: 'file' | 'dir', track?: () => Promise<void>): Promise<void> {
  await withWorktreeLock(ctx, courseId, async () => {
    const abs = resolveInRepo(requireFolder(ctx, courseId), path)
    if (await exists(abs)) throw new UserError('已存在同名文件或文件夹')
    if (type === 'dir') await fsp.mkdir(abs, { recursive: true })
    else {
      await fsp.mkdir(dirname(abs), { recursive: true })
      await fsp.writeFile(abs, '', { flag: 'wx' })
    }
    await track?.()
  })
  scheduleNotify(ctx, courseId)
}

/** track：同 create */
export async function rename(ctx: AppContext, courseId: string, from: string, to: string, track?: () => Promise<void>): Promise<void> {
  await withWorktreeLock(ctx, courseId, async () => {
    const course = requireFolder(ctx, courseId)
    const fromAbs = resolveEntryInRepo(course, from)
    const toAbs = resolveEntryInRepo(course, to)
    const src = await fsp.lstat(fromAbs).catch(() => null)
    if (!src) throw new UserError('文件不存在或已被删除')
    const dst = await fsp.lstat(toAbs).catch(() => null)
    // 不区分大小写的文件系统上只改大小写时，目标就是源文件本身
    if (dst && !(dst.ino === src.ino && dst.dev === src.dev)) throw new UserError('已存在同名文件或文件夹')
    await fsp.mkdir(dirname(toAbs), { recursive: true })
    await fsp.rename(fromAbs, toAbs)
    await track?.()
  })
  scheduleNotify(ctx, courseId)
}

function timestamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 文件名清洗：只保留字母/数字/中文/._-，其它替换为 -；无扩展名补 .png；通用名改为 image-<时间> */
function cleanImageName(raw: string, now: Date): { base: string; ext: string } {
  const clean = raw.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|-+$/g, '')
  const ext = posix.extname(clean)
  let base = (ext ? clean.slice(0, -ext.length) : clean).replace(/-+$/, '')
  if (!base || GENERIC_IMAGE_NAMES.has(base.toLowerCase())) base = `image-${timestamp(now)}`
  return { base, ext: ext || '.png' }
}

/** 图片存到 <作业文件夹>/assets/（md 在仓库根时为 assets/），返回仓库相对路径与相对 md 所在目录的路径 */
export async function saveImage(
  ctx: AppContext,
  courseId: string,
  mdPath: string,
  fileName: string,
  data: Uint8Array
): Promise<{ path: string; relativePath: string }> {
  const md = normalizeRepoPath(mdPath)
  const assetsDir = md.includes('/') ? `${topDirOf(md)}/assets` : 'assets'
  const { base, ext } = cleanImageName(fileName, ctx.now())
  const path = await withWorktreeLock(ctx, courseId, async () => {
    const course = requireFolder(ctx, courseId)
    await fsp.mkdir(resolveInRepo(course, assetsDir), { recursive: true })
    let name = base + ext
    for (let i = 1; await exists(resolveInRepo(course, `${assetsDir}/${name}`)); i++) name = `${base}-${i}${ext}`
    const rel = `${assetsDir}/${name}`
    await fsp.writeFile(resolveInRepo(course, rel), data, { flag: 'wx' })
    return rel
  })
  scheduleNotify(ctx, courseId)
  return { path, relativePath: posix.relative(posix.dirname(md), path) }
}

// ---------------- 复制进文件树（从 Finder 拖进来、粘贴） ----------------

const joinRel = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name)
/** 超过上限时显示的大小：往上取一位小数，刚过 100MB 的显示 100.1 而不是 100.0 */
const mb = (n: number): string => (Math.ceil((n / 1024 / 1024) * 10) / 10).toFixed(1)

/** Finder 的替身（alias）不是符号链接，是一个以这 16 个字节开头的小书签文件；复制进来只是一个打不开的文件，原来的文件并没有过来 */
const ALIAS_MAGIC = Buffer.from('book\0\0\0\0mark\0\0\0\0', 'latin1')

async function isFinderAlias(src: string, size: number): Promise<boolean> {
  if (size < ALIAS_MAGIC.length) return false
  const fh = await fsp.open(src, 'r')
  try {
    const { bytesRead, buffer } = await fh.read(Buffer.alloc(ALIAS_MAGIC.length), 0, ALIAS_MAGIC.length, 0)
    return bytesRead === ALIAS_MAGIC.length && buffer.equals(ALIAS_MAGIC)
  } finally {
    await fh.close()
  }
}

/** 名字能不能放进仓库（normalizeRepoPath 不收反斜杠和 .git） */
const repoSafeName = (name: string): boolean => !!name && name !== '.' && name !== '..' && !/[\\\0]/.test(name) && name.toLowerCase() !== '.git'

/** 同一文件夹里没被占用的名字：图片.png → 图片（2）.png、图片（3）.png …；文件夹不拆扩展名 */
async function freeName(name: string, isDir: boolean, taken: (name: string) => Promise<boolean>): Promise<string> {
  if (!(await taken(name))) return name
  const ext = isDir ? '' : posix.extname(name)
  const base = name.slice(0, name.length - ext.length)
  for (let i = 2; ; i++) {
    const next = `${base}（${i}）${ext}`
    if (!(await taken(next))) return next
  }
}

/** 读不了要复制的文件时给学生看的说明；macOS 可能没给应用访问那个位置的权限 */
function readError(err: unknown, display: string): unknown {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOENT') return new UserError(`找不到「${display}」，它可能已经被移动或删除`)
  if (code === 'EACCES' || code === 'EPERM')
    return new UserError(`没有权限读取「${display}」。可以在「系统设置 → 隐私与安全性 → 文件和文件夹」里允许 SpringSense Homework 访问它所在的位置`)
  return err
}

/** 要复制的一个项目（拖进来的一个文件或文件夹）：entries 先父后子，rel 以项目名开头；exec = 原文件可执行 */
interface ImportItem {
  name: string
  type: 'file' | 'dir'
  entries: { src: string; rel: string; dir: boolean; exec?: boolean }[]
}

/**
 * 复制之前先整个看一遍：符号链接、Finder 的替身、特殊文件、名字放不进仓库的（含 .git）跳过，.DS_Store 直接忽略；
 * 有超过 100MB 的文件（GitHub 不收；笔记不上传，不管这个）、一次太多或加起来太大，就一个都不复制
 */
async function scanImport(sources: unknown, notes: boolean): Promise<{ items: ImportItem[]; skipped: string[] }> {
  if (!Array.isArray(sources) || !sources.every((s) => typeof s === 'string' && !s.includes('\0') && isAbsolute(s))) throw new UserError('非法路径')
  const items: ImportItem[] = []
  const skipped: string[] = []
  let count = 0
  let total = 0
  const visit = async (src: string, rel: string, entries: ImportItem['entries']): Promise<void> => {
    const name = posix.basename(rel)
    if (name === '.DS_Store') return
    const st = await fsp.lstat(src).catch((err) => Promise.reject(readError(err, rel || src)))
    const alias = st.isFile() && (await isFinderAlias(src, st.size).catch((err) => Promise.reject(readError(err, rel || src))))
    if (st.isSymbolicLink() || !(st.isFile() || st.isDirectory()) || !repoSafeName(name) || alias) {
      skipped.push(rel || src)
      return
    }
    if (++count > MAX_IMPORT_ENTRIES) throw new UserError(`一次最多复制 ${MAX_IMPORT_ENTRIES} 个文件和文件夹，请分批复制`)
    if (st.isFile()) {
      if (!notes && st.size > MAX_FILE_SIZE) throw new UserError(`「${rel}」有 ${mb(st.size)} MB，超过了 GitHub 单个文件 100MB 的上限，复制进来也提交不了`)
      if ((total += st.size) > MAX_IMPORT_TOTAL) throw new UserError('要复制的文件加起来超过了 1 GB，请分批复制')
      entries.push({ src, rel, dir: false, exec: (st.mode & 0o100) !== 0 })
      return
    }
    entries.push({ src, rel, dir: true })
    const names = await fsp.readdir(src).catch((err) => Promise.reject(readError(err, rel)))
    for (const n of names.sort()) await visit(join(src, n), `${rel}/${n}`, entries)
  }
  for (const s of sources as string[]) {
    const src = resolve(s)
    const entries: ImportItem['entries'] = []
    await visit(src, basename(src), entries)
    if (entries.length) items.push({ name: basename(src), type: entries[0].dir ? 'dir' : 'file', entries })
  }
  return { items, skipped }
}

/** 复制进来的文件里被 .gitignore 忽略的（树里没有 U 标记，提交时不会带上）：仓库相对路径；查不出来、笔记里的就当没有 */
async function ignoredPaths(ctx: AppContext, course: FolderRef, paths: string[]): Promise<string[]> {
  if (!paths.length || isNotesId(course.id)) return []
  const r = await ctx.git.run(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...paths], { cwd: course.localPath }).catch(() => null)
  return r?.exitCode === 0 ? r.stdout.split('\0').filter(Boolean) : []
}

// ---------------- .gitignore（右键「添加到 .gitignore」、提交时补上 .DS_Store） ----------------

/** 仓库根目录的 .gitignore：右键「添加到 .gitignore」的规则写在这里，提交作业时它默认一起提交 */
export const ROOT_GITIGNORE = '.gitignore'

/**
 * .gitignore 里只匹配这一个文件 / 文件夹的规则：以 / 开头（从仓库根目录算），\ * ? [ 前面加反斜杠（不当通配符），
 * 结尾的空格逐个转义（不然 git 会去掉），文件夹后面加 /。以 # 或 ! 开头的名字不用转义：规则以 / 开头，# 和 ! 不在行首
 */
export function gitignoreEntry(rel: string, isDir: boolean): string {
  const body = rel.replace(/[\\*?[]/g, '\\$&').replace(/ +$/, (s) => '\\ '.repeat(s.length))
  return `/${body}${isDir ? '/' : ''}`
}

/**
 * 在 .gitignore 末尾加一行：文件不存在就新建；已经有一模一样的一行就不加；原来的内容一个字节不动，
 * 最后一行没有换行先补上，换行符跟原文件（用 CRLF 的还用 CRLF）。返回是否加了
 */
export async function appendIgnoreLine(abs: string, line: string): Promise<boolean> {
  const text = await fsp.readFile(abs, 'utf8').catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? '' : Promise.reject(err)))
  if (text.split('\n').some((l) => l.replace(/\r$/, '') === line)) return false
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  await fsp.appendFile(abs, `${text && !text.endsWith('\n') ? eol : ''}${line}${eol}`)
  return true
}

/**
 * 只在这台电脑上（不提交）给仓库根目录的 .gitignore 设 merge=union：你和老师都在 .gitignore 末尾加了规则时，
 * 合并课程更新、恢复暂存都保留两边的行，不会冲突。写不进去就算了，不耽误加规则
 */
export async function unionMergeRules(ctx: AppContext, cwd: string): Promise<void> {
  try {
    const abs = resolve(cwd, (await ctx.git.runOk(['rev-parse', '--git-path', 'info/attributes'], { cwd })).trim())
    await fsp.mkdir(dirname(abs), { recursive: true })
    await appendIgnoreLine(abs, `/${ROOT_GITIGNORE} merge=union`)
  } catch {
    // 只是少了合并时的这点照顾
  }
}

/**
 * 右键「添加到 .gitignore」：在仓库根目录的 .gitignore 里加一条只匹配它的规则（见 gitignoreEntry），提交作业时这条规则一起提交。
 * 已经被忽略的不重复加（already）；已经提交过的不加：加了规则 git 也照样跟踪它，从作业库里去不掉。
 * 只是暂存了、还没提交过的（如提交失败后留在暂存区的）先移出暂存区（文件留着），不然规则对它不起作用
 */
export async function addToGitignore(ctx: AppContext, courseId: string, path: string): Promise<{ already: boolean }> {
  const result = await withWorktreeLock(ctx, courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const cwd = course.localPath
    // 合并进行中：合并带进来的文件不在 HEAD 里，下面会把它移出暂存区，完成合并时就被删掉了
    if (hasMergeHead(cwd)) throw new UserError('请先解决冲突再添加到 .gitignore')
    const rel = normalizeRepoPath(path)
    const name = posix.basename(rel)
    if (name === ROOT_GITIGNORE) throw new UserError('.gitignore 本身不能加进 .gitignore')
    if (/[\r\n]/.test(rel)) throw new UserError(`「${name}」的路径里有换行，没法写进 .gitignore`)
    const st = await fsp.lstat(resolveEntryInRepo(course, rel)).catch(() => null)
    if (!st) throw new UserError('文件不存在或已被删除')
    const isDir = st.isDirectory()
    const committed = await ctx.git.run(['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', rel], { cwd })
    if (committed.exitCode === 0 && committed.stdout.split('\0').some(Boolean))
      throw new UserError(
        isDir ? `「${name}」里有已经提交过的文件，加到 .gitignore 也不会把它们从作业库里去掉` : `「${name}」已经提交过了，加到 .gitignore 也不会把它从作业库里去掉`
      )
    // 已经被忽略：文件在被忽略的列表里；文件夹（--directory）是上级文件夹整个被忽略。它自己被列出来不算：里面碰巧全是被忽略的文件时 git 也这样报，
    // 之后新放进去的文件照样会出现；它自己真被一模一样的规则忽略了的，下面 appendIgnoreLine 不重复加
    const ignoredArgs = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', ...(isDir ? ['--directory'] : []), '--', rel]
    const ignored = (await ctx.git.runOk(ignoredArgs, { cwd })).split('\0').filter(Boolean)
    if (isDir ? ignored.some((p) => p.endsWith('/') && p !== `${rel}/` && `${rel}/`.startsWith(p)) : ignored.includes(rel)) return { already: true }
    // 提交过的 .gitignore 在磁盘上被删掉了：新建一个只有这一条的会把原来的规则都丢掉（提交作业时默认一起提交）
    const rulesAbs = resolveInRepo(course, ROOT_GITIGNORE)
    if (!(await fsp.lstat(rulesAbs).catch(() => null)) && (await ctx.git.run(['cat-file', '-e', `HEAD:${ROOT_GITIGNORE}`], { cwd })).exitCode === 0)
      throw new UserError('仓库根目录的 .gitignore 被删掉了，请先恢复它再添加规则')
    // 在暂存区里（上面查过不在 HEAD 里，就是还没提交过的）：移出暂存区，文件留着
    const staged = (await ctx.git.runOk(['ls-files', '-z', '--', rel], { cwd })).split('\0').some(Boolean)
    if (staged) await ctx.git.runOk(['rm', '--cached', '-r', '-f', '-q', '--', rel], { cwd })
    const added = await appendIgnoreLine(rulesAbs, gitignoreEntry(rel, isDir))
    if (added) await unionMergeRules(ctx, cwd)
    return { already: !added && !staged }
  })
  if (!result.already) scheduleNotify(ctx, courseId)
  return result
}

/** 要复制到的文件夹；树里还显示着、磁盘上已经没有的文件夹（里面的文件删除了还没提交）就建出来 */
async function ensureDir(course: FolderRef, dest: string): Promise<string> {
  const abs = resolveInRepo(course, dest, true)
  await fsp.mkdir(abs, { recursive: true }).catch(() => {})
  if (!(await fsp.stat(abs).catch(() => null))?.isDirectory()) throw new UserError('要复制到的位置不是文件夹')
  return abs
}

/**
 * 把电脑上的文件和文件夹复制到仓库里的 destDir（sources 是本地绝对路径，只由 preload 从拖进来 / 粘贴的 File 取得）。
 * 和已有的重名就改名（图片（2）.png），不覆盖任何文件；复制到一半失败时删掉这次新建的。
 * track：复制好之后（还在工作区锁里）调用，记到文件栏的撤销历史里（见 fileHistory.ts 的 importTracker）
 */
export async function importPaths(
  ctx: AppContext,
  courseId: string,
  destDir: string,
  sources: string[],
  track?: (r: ImportResult) => Promise<void>
): Promise<ImportResult> {
  requireFolder(ctx, courseId)
  const dest = normalizeRepoPath(destDir, true)
  const { items, skipped } = await scanImport(sources, isNotesId(courseId))
  const result: ImportResult = { items: [], skipped }
  if (!items.length) return result
  await withWorktreeLock(ctx, courseId, async () => {
    const course = requireFolder(ctx, courseId)
    const realDest = realpathSync(await ensureDir(course, dest))
    for (const it of items) {
      if (it.type !== 'dir') continue
      const real = await fsp.realpath(it.entries[0].src).catch((err) => Promise.reject(readError(err, it.name)))
      if (realDest === real || realDest.startsWith(real + sep)) throw new UserError(`不能把「${it.name}」复制到它自己里面`)
    }
    const created: string[] = []
    try {
      for (const it of items) {
        const name = await freeName(it.name, it.type === 'dir', (n) => exists(resolveInRepo(course, joinRel(dest, n))))
        const top = joinRel(dest, name)
        for (const e of it.entries) {
          const abs = resolveInRepo(course, top + e.rel.slice(it.name.length))
          if (e.dir) await fsp.mkdir(abs)
          else {
            await fsp.copyFile(e.src, abs, fsConstants.COPYFILE_EXCL).catch((err) => Promise.reject(readError(err, e.rel)))
            // copyFile 会带上原文件的权限：只读的（从压缩包、光盘来的）复制进来也改不了、存不了，统一改成自己能写
            await fsp.chmod(abs, e.exec ? 0o755 : 0o644)
          }
          if (e === it.entries[0]) created.push(abs)
        }
        result.items.push({ path: top, type: it.type, ...(name !== it.name ? { renamedFrom: it.name } : {}) })
      }
    } catch (err) {
      for (const abs of created) await fsp.rm(abs, { recursive: true, force: true }).catch(() => {})
      throw err
    }
    const ignored = await ignoredPaths(ctx, course, result.items.map((i) => i.path))
    if (ignored.length) result.ignored = ignored
    await track?.(result)
  })
  scheduleNotify(ctx, courseId)
  return result
}

/** 没有本地路径的文件（截图、从网页拖进来的图片等）：按内容存到 destDir，重名改名。track：同 importPaths */
export async function importData(
  ctx: AppContext,
  courseId: string,
  destDir: string,
  fileName: string,
  data: Uint8Array,
  track?: (r: ImportResult) => Promise<void>
): Promise<ImportResult> {
  const dest = normalizeRepoPath(destDir, true)
  if (!(data instanceof Uint8Array)) throw new UserError('文件内容无效')
  const clean = (typeof fileName === 'string' ? fileName : '').replace(/[/\\\0-\x1f]+/g, '-').trim()
  const name = repoSafeName(clean) ? clean : '未命名'
  if (!isNotesId(courseId) && data.length > MAX_FILE_SIZE) throw new UserError(`「${name}」有 ${mb(data.length)} MB，超过了 GitHub 单个文件 100MB 的上限，复制进来也提交不了`)
  const result = await withWorktreeLock(ctx, courseId, async (): Promise<ImportResult> => {
    const course = requireFolder(ctx, courseId)
    await ensureDir(course, dest)
    const final = await freeName(name, false, (n) => exists(resolveInRepo(course, joinRel(dest, n))))
    const path = joinRel(dest, final)
    await fsp.writeFile(resolveInRepo(course, path), data, { flag: 'wx' })
    const ignored = await ignoredPaths(ctx, course, [path])
    const r: ImportResult = { items: [{ path, type: 'file', ...(final !== name ? { renamedFrom: name } : {}) }], skipped: [], ...(ignored.length ? { ignored } : {}) }
    await track?.(r)
    return r
  })
  scheduleNotify(ctx, courseId)
  return result
}

export async function reveal(ctx: AppContext, courseId: string, path: string): Promise<void> {
  ctx.shell.reveal(resolveInRepo(requireFolder(ctx, courseId), path, true))
}

export async function openExternal(ctx: AppContext, courseId: string, path: string): Promise<void> {
  await ctx.shell.openPath(resolveInRepo(requireFolder(ctx, courseId), path, true))
}
