// 一键提交：只 add/commit 所选路径，然后推送（远端有新提交时自动合并再推送）。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ChangedFile, Course, SubmitResult } from '@shared/types'
import { setBusy, type AppContext } from './context'
import { emitCourseStatus } from './courses'
import { explainGitError, GitError, UserError } from './errors'
import type { GitResult } from './gitRunner'
import { normalizeRepoPath, notifyRepoChanged, requireRepoCourse } from './files'
import { countCommits, hasMergeHead, identityArgs, revParse, statusEntries, unmergedPaths } from './repo'
import { mergeIncoming } from './sync'

/** 未解决的冲突：合并进行中、有未合并文件、或恢复暂存时的冲突尚未完成（与 getConflictState 的判定一致） */
export async function hasConflict(ctx: AppContext, course: Course): Promise<boolean> {
  if (hasMergeHead(course.localPath)) return true
  if (ctx.config.get().courseState[course.id]?.conflict?.kind === 'stash') return true
  return (await unmergedPaths(ctx, course.localPath)).length > 0
}

/** git [identity] commit <args>；未配置提交身份时给出中文提示 */
export async function commitWithIdentity(ctx: AppContext, cwd: string, args: string[]): Promise<void> {
  const r = await ctx.git.run([...identityArgs(ctx), 'commit', ...args], { cwd })
  if (r.exitCode === 0) return
  const out = `${r.stderr}${r.stdout}`
  if (/please tell me who you are|unable to auto-detect email/i.test(out)) throw new UserError('请先在设置里填写提交身份（姓名和邮箱）', out)
  throw new GitError(['commit', ...args], r.exitCode, out)
}

export async function listChanges(ctx: AppContext, course: Course, dir?: string): Promise<ChangedFile[]> {
  const entries = await statusEntries(ctx, course.localPath)
  return entries.map((e) => ({
    path: e.path,
    status: e.status,
    ...(e.oldPath ? { oldPath: e.oldPath } : {}),
    inAssignment: !!dir && (e.path === dir || e.path.startsWith(dir + '/'))
  }))
}

export async function submit(ctx: AppContext, courseId: string, input: { paths: string[]; message: string }): Promise<SubmitResult> {
  return ctx.withCourseLock(courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const cwd = course.localPath
    try {
      if (await hasConflict(ctx, course)) throw new UserError('请先解决冲突再提交')
      const message = input.message.trim()
      if (!input.paths.length) throw new UserError('请选择要提交的文件')
      if (!message) throw new UserError('请填写提交说明')
      const paths = [...new Set(input.paths.map((p) => normalizeRepoPath(p)))]

      // 已从索引和工作区消失的路径（如已暂存的重命名的原路径）不能 git add，交给 commit 按 HEAD 处理
      const indexed = new Set((await ctx.git.runOk(['ls-files', '-z', '--', ...paths], { cwd })).split('\0'))
      const addable = paths.filter((p) => indexed.has(p) || existsSync(join(cwd, p)))
      if (addable.length) await ctx.git.runOk(['add', '-A', '--', ...addable], { cwd })

      const changed = (await ctx.git.runOk(['diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...paths], { cwd }))
        .split('\0')
        .filter(Boolean)
      if (!changed.length) throw new UserError('所选文件没有改动')
      // 带路径的 commit（--only 语义）：只提交所选路径，其它已暂存的改动不受影响
      await commitWithIdentity(ctx, cwd, ['-m', message, '--', ...changed])
      const commit = (await ctx.git.runOk(['rev-parse', 'HEAD'], { cwd })).trim()
      return { ...(await pushWithRetry(ctx, course)), committed: true, commit }
    } finally {
      await notifyRepoChanged(ctx, course.id)
    }
  })
}

function pushErrorMessage(output: string): string {
  const lines = output
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('hint:'))
  return explainGitError(output) ?? `推送失败：${lines[lines.length - 1] ?? '未知错误'}`
}

/**
 * push 当前分支到 origin；被拒绝（远端有本地没有的提交）时 fetch + mergeIncoming('origin') 后再推一次。
 * 调用方须持有 course lock。不抛错，失败写在 pushError；committed 恒为 false，由调用方按需覆盖。
 */
export async function pushWithRetry(ctx: AppContext, course: Course): Promise<SubmitResult> {
  const cwd = course.localPath
  const prevBusy = ctx.runtime.busy.get(course.id) ?? null
  const pushOnce = (): Promise<GitResult> =>
    ctx.git.run(['push', 'origin', `HEAD:refs/heads/${course.branch}`], { cwd, network: true })
  setBusy(ctx, course.id, { phase: 'push', message: '正在推送到作业库' })
  // 必须等它结束：git status 会短暂占用 index.lock，与后面的 stash/merge 并发会失败
  await emitCourseStatus(ctx, course.id).catch(() => {})
  try {
    let r = await pushOnce()
    if (r.exitCode !== 0 && /\[rejected\]|non-fast-forward|fetch first/i.test(r.stderr)) {
      await ctx.git.runOk(['fetch', 'origin'], { cwd, network: true })
      setBusy(ctx, course.id, { phase: 'merge', message: '正在合并远端作业库的提交' })
      const merged = await mergeIncoming(ctx, course, 'origin')
      if (merged.conflict) return { committed: false, pushed: false, conflict: merged.conflict }
      if (!merged.ok) return { committed: false, pushed: false, pushError: merged.error ?? '合并远端作业库的提交失败' }
      setBusy(ctx, course.id, { phase: 'push', message: '正在推送到作业库' })
      r = await pushOnce()
    }
    if (r.exitCode === 0) return { committed: false, pushed: true }
    return { committed: false, pushed: false, pushError: pushErrorMessage(r.stderr || r.stdout) }
  } catch (err) {
    return { committed: false, pushed: false, pushError: err instanceof Error ? err.message : String(err) }
  } finally {
    setBusy(ctx, course.id, prevBusy)
  }
}

/** 重试推送尚未推送的提交 */
export async function push(ctx: AppContext, courseId: string): Promise<SubmitResult> {
  return ctx.withCourseLock(courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const cwd = course.localPath
    try {
      if (await hasConflict(ctx, course)) throw new UserError('请先解决冲突再推送')
      const remote = `origin/${course.branch}`
      if ((await revParse(ctx, cwd, remote)) && (await countCommits(ctx, cwd, `${remote}..HEAD`)) === 0) return { committed: false, pushed: true }
      return await pushWithRetry(ctx, course)
    } finally {
      await notifyRepoChanged(ctx, course.id)
    }
  })
}
