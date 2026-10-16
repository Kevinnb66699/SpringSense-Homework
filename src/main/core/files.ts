// 课程仓库内的文件操作。来自渲染进程的路径一律经过 resolveInRepo 校验。
import { lstatSync, realpathSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { dirname, join, posix, sep, win32 } from 'node:path'
import type { Course, FileContent, FileGitStatus, FileNode } from '@shared/types'
import { topDirOf } from '@shared/fileUrl'
import { requireCourse, withWorktreeLock, type AppContext } from './context'
import { emitCourseStatus } from './courses'
import { UserError } from './errors'
import { isRepo, statusEntries } from './repo'

const MAX_TEXT_SIZE = 5 * 1024 * 1024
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
export function resolveInRepo(course: Course, rel: string, allowRoot = false): string {
  const norm = normalizeRepoPath(rel, allowRoot)
  if (!norm) return course.localPath
  const abs = join(course.localPath, norm)
  assertRealInside(course.localPath, abs)
  return abs
}

/**
 * 同 resolveInRepo，但不跟随最后一级的符号链接：用于移动、删除条目本身（改名、移到废纸篓、丢弃）。
 * 链接文件本身在仓库内即可，指到仓库外或悬空也可以删除、改名；读写仍须经 resolveInRepo。
 */
export function resolveEntryInRepo(course: Course, rel: string): string {
  const abs = join(course.localPath, normalizeRepoPath(rel))
  assertRealInside(course.localPath, dirname(abs))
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

/** 编辑器频繁保存时防抖 1s 再通知；在工作区锁内计算状态，避免 git status 占用 index.lock 与提交/合并撞车 */
function scheduleNotify(ctx: AppContext, courseId: string): void {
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

async function walk(abs: string, rel: string, status: Map<string, FileGitStatus>, seen: Set<string>): Promise<FileNode[]> {
  let entries
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const nodes: FileNode[] = []
  for (const e of entries) {
    if (SKIP_NAMES.has(e.name)) continue
    const path = rel ? `${rel}/${e.name}` : e.name
    const childAbs = join(abs, e.name)
    if (e.isDirectory()) {
      nodes.push({ name: e.name, path, type: 'dir', children: await walk(childAbs, path, status, seen) })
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

/** 递归读取 <localPath>/<dir>，文件带 size 与 gitStatus；已删除但仍被跟踪的文件也出现在树里 */
export async function tree(ctx: AppContext, courseId: string, dir: string): Promise<FileNode> {
  const course = requireRepoCourse(ctx, courseId)
  const rel = normalizeRepoPath(dir, true)
  const status = new Map<string, FileGitStatus>()
  for (const e of await statusEntries(ctx, course.localPath, rel ? [rel] : [])) status.set(e.path, e.status)
  const seen = new Set<string>()
  const root: FileNode = {
    name: rel ? posix.basename(rel) : course.name,
    path: rel,
    type: 'dir',
    children: await walk(resolveInRepo(course, rel, true), rel, status, seen)
  }
  for (const [path, gitStatus] of status) {
    if (!seen.has(path) && !SKIP_NAMES.has(posix.basename(path))) insertMissing(root, path, gitStatus)
  }
  sortNodes(root.children!)
  return root
}

export async function read(ctx: AppContext, courseId: string, path: string): Promise<FileContent> {
  const abs = resolveInRepo(requireRepoCourse(ctx, courseId), path)
  const st = await fsp.stat(abs).catch(() => null)
  if (!st?.isFile()) throw new UserError('文件不存在或已被删除')
  if (st.size > MAX_TEXT_SIZE) return { kind: 'binary', size: st.size }
  const buf = await fsp.readFile(abs)
  return isBinary(buf) ? { kind: 'binary', size: buf.length } : { kind: 'text', content: buf.toString('utf8') }
}

// 写操作都在工作区锁内执行，不会插进同步的 stash → merge → pop 中间，也不用等推送等网络操作（读操作不加锁）

export async function write(ctx: AppContext, courseId: string, path: string, content: string): Promise<void> {
  await withWorktreeLock(ctx, courseId, async () => {
    const abs = resolveInRepo(requireRepoCourse(ctx, courseId), path)
    await fsp.mkdir(dirname(abs), { recursive: true })
    await fsp.writeFile(abs, content, 'utf8')
  })
  scheduleNotify(ctx, courseId)
}

export async function create(ctx: AppContext, courseId: string, path: string, type: 'file' | 'dir'): Promise<void> {
  await withWorktreeLock(ctx, courseId, async () => {
    const abs = resolveInRepo(requireRepoCourse(ctx, courseId), path)
    if (await exists(abs)) throw new UserError('已存在同名文件或文件夹')
    if (type === 'dir') await fsp.mkdir(abs, { recursive: true })
    else {
      await fsp.mkdir(dirname(abs), { recursive: true })
      await fsp.writeFile(abs, '', { flag: 'wx' })
    }
  })
  scheduleNotify(ctx, courseId)
}

export async function rename(ctx: AppContext, courseId: string, from: string, to: string): Promise<void> {
  await withWorktreeLock(ctx, courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const fromAbs = resolveEntryInRepo(course, from)
    const toAbs = resolveEntryInRepo(course, to)
    const src = await fsp.lstat(fromAbs).catch(() => null)
    if (!src) throw new UserError('文件不存在或已被删除')
    const dst = await fsp.lstat(toAbs).catch(() => null)
    // 不区分大小写的文件系统上只改大小写时，目标就是源文件本身
    if (dst && !(dst.ino === src.ino && dst.dev === src.dev)) throw new UserError('已存在同名文件或文件夹')
    await fsp.mkdir(dirname(toAbs), { recursive: true })
    await fsp.rename(fromAbs, toAbs)
  })
  scheduleNotify(ctx, courseId)
}

export async function trash(ctx: AppContext, courseId: string, path: string): Promise<void> {
  await withWorktreeLock(ctx, courseId, async () => {
    const abs = resolveEntryInRepo(requireRepoCourse(ctx, courseId), path)
    if (!(await exists(abs))) throw new UserError('文件不存在或已被删除')
    await ctx.shell.trash(abs)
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
    const course = requireRepoCourse(ctx, courseId)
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

export async function reveal(ctx: AppContext, courseId: string, path: string): Promise<void> {
  ctx.shell.reveal(resolveInRepo(requireRepoCourse(ctx, courseId), path, true))
}

export async function openExternal(ctx: AppContext, courseId: string, path: string): Promise<void> {
  await ctx.shell.openPath(resolveInRepo(requireRepoCourse(ctx, courseId), path, true))
}
