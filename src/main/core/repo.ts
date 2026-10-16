// 各模块共用的只读 git 查询。所有路径均为仓库内 posix 相对路径。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { FileGitStatus } from '@shared/types'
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

/** 提交身份：设置里填了姓名和邮箱时，作为 `git -c user.name=.. -c user.email=.. <cmd>` 的前置参数 */
export function identityArgs(ctx: AppContext): string[] {
  const { name, email } = ctx.config.get().identity
  return name && email ? ['-c', `user.name=${name}`, '-c', `user.email=${email}`] : []
}

export function isRepo(cwd: string): boolean {
  return existsSync(join(cwd, '.git'))
}
