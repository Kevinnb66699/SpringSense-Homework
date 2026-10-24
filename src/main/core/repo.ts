// 各模块共用的只读 git 查询。所有路径均为仓库内 posix 相对路径。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Course, FileGitStatus } from '@shared/types'
import type { AppContext } from './context'

export interface StatusEntry {
  path: string
  oldPath?: string
  /** porcelain v1 的两个状态字符 */
  x: string
  y: string
  status: FileGitStatus
}

function classify(x: string, y: string): FileGitStatus {
  const xy = x + y
  if (x === 'U' || y === 'U' || xy === 'AA' || xy === 'DD') return 'conflicted'
  if (xy === '??') return 'untracked'
  if (x === 'R' || y === 'R') return 'renamed'
  if (x === 'D' || y === 'D') return 'deleted'
  if (x === 'A') return 'added'
  return 'modified'
}

/** `git status --porcelain=v1 -z`，未跟踪目录展开到文件级别 */
export async function statusEntries(ctx: AppContext, cwd: string, pathspec: string[] = []): Promise<StatusEntry[]> {
  const args = ['status', '--porcelain=v1', '-z', '--untracked-files=all']
  if (pathspec.length) args.push('--', ...pathspec)
  const out = await ctx.git.runOk(args, { cwd })
  const parts = out.split('\0')
  const entries: StatusEntry[] = []
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]
    if (rec.length < 4) continue
    const x = rec[0]
    const y = rec[1]
    const path = rec.slice(3)
    const entry: StatusEntry = { path, x, y, status: classify(x, y) }
    if (x === 'R' || x === 'C') entry.oldPath = parts[++i]
    entries.push(entry)
  }
  return entries
}

export async function unmergedPaths(ctx: AppContext, cwd: string): Promise<string[]> {
  const out = await ctx.git.runOk(['diff', '--name-only', '--diff-filter=U', '-z'], { cwd })
  return [...new Set(out.split('\0').filter(Boolean))]
}

export function hasMergeHead(cwd: string): boolean {
  return existsSync(join(cwd, '.git', 'MERGE_HEAD'))
}

export async function revParse(ctx: AppContext, cwd: string, ref: string): Promise<string | null> {
  const r = await ctx.git.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd })
  return r.exitCode === 0 ? r.stdout.trim() : null
}

export async function currentBranch(ctx: AppContext, cwd: string): Promise<string | null> {
  const r = await ctx.git.run(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd })
  return r.exitCode === 0 ? r.stdout.trim() : null
}

/** a 是否是 b 的祖先（或相同） */
export async function isAncestor(ctx: AppContext, cwd: string, a: string, b: string): Promise<boolean> {
  const r = await ctx.git.run(['merge-base', '--is-ancestor', a, b], { cwd })
  return r.exitCode === 0
}

/** `git rev-list --count <range>`；引用不存在时返回 0 */
export async function countCommits(ctx: AppContext, cwd: string, range: string, pathspec: string[] = []): Promise<number> {
  const args = ['rev-list', '--count', range]
  if (pathspec.length) args.push('--', ...pathspec)
  const r = await ctx.git.run(args, { cwd })
  return r.exitCode === 0 ? Number(r.stdout.trim()) || 0 : 0
}

/**
 * 还没推送的提交（rev-list / log 的参数）：本地有、作业库（origin）和课程库（upstream）里都没有的提交，从课程库合并进来的老师的提交不算。
 * 其中我的 = 非合并提交 + 带着我解决冲突时写的内容的合并提交（resolvedMerges）。作业库分支还没 fetch 过时为 null（和 unpushedCommits 一样算 0）
 */
export async function unpushedRange(ctx: AppContext, course: Course): Promise<string[] | null> {
  const cwd = course.localPath
  const origin = `origin/${course.branch}`
  const upstream = `upstream/${course.upstreamBranch}`
  const [originSha, upstreamSha] = await Promise.all([revParse(ctx, cwd, origin), course.upstreamUrl ? revParse(ctx, cwd, upstream) : Promise.resolve(null)])
  if (!originSha) return null
  return ['HEAD', '--not', origin, ...(upstreamSha ? [upstream] : [])]
}

export interface ResolvedMerge {
  sha: string
  shortSha: string
  subject: string
  date: string
  /** 解决冲突时写了内容的文件 */
  files: string[]
}

/** `diff --cc` 后面的路径：含引号、反斜杠等字符时 git 会加引号转义（core.quotepath=false，中文不转义） */
const unquotePath = (p: string): string => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(["\\])/g, '$1') : p)

/**
 * range 里带着我解决冲突时写的内容的合并提交（新的在前）：合并结果和每个父提交都不一样的地方（`--cc` 的合并差异）只能是解决冲突时写的。
 * 干净的合并（同步课程库更新）、冲突文件整个选了某一边的合并没有这样的地方：老师和作业库那边已经有了，不算我的
 */
export async function resolvedMerges(ctx: AppContext, cwd: string, range: string[]): Promise<ResolvedMerge[]> {
  const r = await ctx.git.run(['log', '--merges', '--cc', '-p', '--format=%x1e%H%x1f%h%x1f%s%x1f%cI', ...range], { cwd })
  if (r.exitCode !== 0) return []
  const merges: ResolvedMerge[] = []
  // 差异内容的每一行都以 +/-/空格 开头，以 \x1e 开头的只能是提交信息那一行
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('\x1e')) {
      const [sha, shortSha, subject, date] = line.slice(1).split('\x1f')
      merges.push({ sha, shortSha, subject, date: date.trim(), files: [] })
    } else if (line.startsWith('diff --cc ') && merges.length) merges[merges.length - 1].files.push(unquotePath(line.slice('diff --cc '.length)))
  }
  return merges.filter((m) => m.files.length)
}

export async function countMyUnpushed(ctx: AppContext, course: Course): Promise<number> {
  const range = await unpushedRange(ctx, course)
  if (!range) return 0
  const cwd = course.localPath
  const [plain, merges] = await Promise.all([ctx.git.run(['rev-list', '--count', '--no-merges', ...range], { cwd }), resolvedMerges(ctx, cwd, range)])
  return (plain.exitCode === 0 ? Number(plain.stdout.trim()) || 0 : 0) + merges.length
}

/** 合并进行中时，只在暂存区、工作区没再改过的条目是合并带进来的（老师的改动、已经解决的冲突），不算学生自己改了还没提交的 */
export function ownEntries(cwd: string, entries: StatusEntry[]): StatusEntry[] {
  return hasMergeHead(cwd) ? entries.filter((e) => e.x === '?' || e.y !== ' ') : entries
}

/** 提交身份：设置里填了姓名和邮箱时，作为 `git -c user.name=.. -c user.email=.. <cmd>` 的前置参数 */
export function identityArgs(ctx: AppContext): string[] {
  const { name, email } = ctx.config.get().identity
  return name && email ? ['-c', `user.name=${name}`, '-c', `user.email=${email}`] : []
}

export function isRepo(cwd: string): boolean {
  return existsSync(join(cwd, '.git'))
}

/** 终端里开始、还没完成的变基 / 拣选 / 撤销（合并另算：应用自己的合并冲突也有 MERGE_HEAD，见 foreignMerge） */
export function terminalOperation(cwd: string): '变基' | '拣选或撤销' | null {
  const dir = join(cwd, '.git')
  if (existsSync(join(dir, 'rebase-merge')) || existsSync(join(dir, 'rebase-apply'))) return '变基'
  if (existsSync(join(dir, 'CHERRY_PICK_HEAD')) || existsSync(join(dir, 'REVERT_HEAD'))) return '拣选或撤销'
  return null
}

/**
 * 正在进行的合并不是应用开始的：没有保存的合并冲突记录，合并进来的也不是课程库或作业库的远端分支（应用只合并这两个；
 * 之后又获取过更新的话，合并进来的是它的祖先）。比如在终端里把自己的另一个分支合并过来、出了冲突还没解决。
 */
export async function foreignMerge(ctx: AppContext, course: Course): Promise<boolean> {
  const cwd = course.localPath
  if (!hasMergeHead(cwd) || ctx.config.get().courseState[course.id]?.conflict?.kind === 'merge') return false
  const head = await revParse(ctx, cwd, 'MERGE_HEAD')
  if (!head) return true
  const refs = [`origin/${course.branch}`, ...(course.upstreamUrl && course.upstreamBranch ? [`upstream/${course.upstreamBranch}`] : [])]
  for (const ref of refs) if ((await revParse(ctx, cwd, ref)) && (await isAncestor(ctx, cwd, head, ref))) return false
  return true
}

/**
 * 仓库现在的状态能不能让应用提交、推送或合并（你也在终端里用的仓库尤其要查）：必须在这门课的分支上，
 * 没有在终端里开始、还没完成的合并 / 变基 / 拣选。不行时返回给用户看的说明，没问题返回 null。
 */
export async function courseRepoProblem(ctx: AppContext, course: Course): Promise<string | null> {
  const cwd = course.localPath
  const op = terminalOperation(cwd) ?? ((await foreignMerge(ctx, course)) ? '合并' : null)
  if (op) return `你的仓库里有一个在终端里开始、还没完成的${op}。请先在终端里完成或取消它，再回到应用里操作`
  const branch = await currentBranch(ctx, cwd)
  const back = `请先在终端里切回 ${course.branch} 分支（git switch ${course.branch}），再回到应用里操作`
  if (!branch) return `你的仓库现在不在任何分支上（分离的 HEAD）。${back}`
  if (branch !== course.branch) return `你的仓库现在在 ${branch} 分支上，这门课提交和获取更新用的是 ${course.branch} 分支。${back}`
  return null
}
