// 获取课程更新：fetch + 合并远端分支，合并前自动暂存未提交修改、合并后恢复
import type { Course, SyncResult } from '@shared/types'
import { getConflictState } from './conflicts'
import { cloneCourse, courseState, emitCourseStatus, updateCourseState } from './courses'
import { requireCourse, setBusy, type AppContext } from './context'
import { errorDetail, GitError, UserError } from './errors'
import type { GitResult } from './gitRunner'
import { countCommits, identityArgs, isAncestor, isRepo, revParse, statusEntries, unmergedPaths } from './repo'

/** 应用自动暂存时使用的 stash 说明，用来和用户自己的 stash 区分 */
const AUTOSTASH = 'springsense-autostash'

/** 产生提交的 git 命令失败：缺少提交身份时给出中文提示，否则为 GitError */
export function commitError(args: string[], r: GitResult): Error {
  const output = r.stderr || r.stdout
  if (/please tell me who you are/i.test(output)) return new UserError('请先在设置里填写提交身份（姓名和邮箱）', output.trim())
  return new GitError(args, r.exitCode, output)
}

/** 应用自动暂存的那一项 stash 的引用（如 stash@{1}）；没有返回 null */
export async function findAutostash(ctx: AppContext, cwd: string): Promise<string | null> {
  const out = await ctx.git.runOk(['stash', 'list', '--format=%gd%x09%s'], { cwd })
  for (const line of out.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab > 0 && line.slice(tab + 1).includes(AUTOSTASH)) return line.slice(0, tab)
  }
  return null
}

/** 获取课程更新：fetch origin + upstream，合并 upstream/<upstreamBranch>（自动暂存/恢复未提交修改）。内部获取 course lock。 */
export async function syncCourse(ctx: AppContext, courseId: string): Promise<SyncResult> {
  requireCourse(ctx, courseId)
  return ctx.withCourseLock(courseId, async () => {
    try {
      let result: SyncResult
      try {
        result = await doSync(ctx, courseId)
      } catch (err) {
        result = { courseId, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) }
      }
      updateCourseState(ctx, courseId, (s) => {
        if (result.ok) {
          s.lastSyncAt = ctx.now().toISOString()
          delete s.lastError
        } else if (result.conflict) delete s.lastError
        else s.lastError = { message: result.error ?? '同步失败', detail: result.detail }
      })
      return result
    } finally {
      setBusy(ctx, courseId, null)
      await emitCourseStatus(ctx, courseId)
      ctx.emit({ type: 'assignments-changed' })
    }
  })
}

async function doSync(ctx: AppContext, courseId: string): Promise<SyncResult> {
  let course = requireCourse(ctx, courseId)
  const cwd = course.localPath
  if (!isRepo(cwd)) {
    await cloneCourse(ctx, course)
    course = requireCourse(ctx, courseId)
  }

  const conflict = await getConflictState(ctx, course)
  if (conflict) return { courseId, ok: false, newCommits: 0, conflict, error: '有尚未解决的冲突' }

  setBusy(ctx, courseId, { phase: 'fetch', message: '正在获取更新' })
  await emitCourseStatus(ctx, courseId)
  await ctx.git.runOk(['fetch', '--prune', 'origin'], { cwd, network: true })
  if (course.upstreamUrl) await ctx.git.runOk(['fetch', '--prune', 'upstream'], { cwd, network: true })

  // 上次恢复暂存失败遗留的修改，先尝试恢复
  if (courseState(ctx, courseId).stashPending) {
    const restored = await restoreAutostash(ctx, course)
    if (!restored.ok) return restored
  }

  if (!course.upstreamUrl) return { courseId, ok: true, newCommits: 0 }
  setBusy(ctx, courseId, { phase: 'merge', message: '正在合并课程更新' })
  await emitCourseStatus(ctx, courseId)
  return mergeIncoming(ctx, course, 'upstream')
}

/**
 * 把 source 远端的分支合并进当前分支（含 stash 处理与冲突检测）。
 * 调用方必须已持有 course lock，且已 fetch 过该远端。submit 在 push 被拒绝时用 source='origin' 调用。
 */
export async function mergeIncoming(ctx: AppContext, course: Course, source: 'upstream' | 'origin'): Promise<SyncResult> {
  const cwd = course.localPath
  const courseId = course.id
  const ref = source === 'upstream' ? `upstream/${course.upstreamBranch}` : `origin/${course.branch}`
  if (!(await revParse(ctx, cwd, ref)) || (await isAncestor(ctx, cwd, ref, 'HEAD'))) return { courseId, ok: true, newCommits: 0 }
  const newCommits = await countCommits(ctx, cwd, `HEAD..${ref}`)

  let stashed = false
  const entries = await statusEntries(ctx, cwd)
  if (entries.length) {
    await ctx.git.runOk(['stash', 'push', '--include-untracked', '-m', AUTOSTASH], { cwd })
    updateCourseState(ctx, courseId, (s) => {
      s.stashPending = true
    })
    stashed = true
    // runner 全局 --literal-pathspecs 使 stash 内部的 `git clean :/` 失效：未跟踪文件已存入暂存（第三个父提交）却仍留在工作区，
    // 确认已保存后补做同样的清理
    if (entries.some((e) => e.status === 'untracked') && (await revParse(ctx, cwd, 'stash@{0}^3')))
      await ctx.git.runOk(['clean', '--force', '--quiet', '-d'], { cwd })
  }

  const message = source === 'upstream' ? `合并课程库更新（${ref}）` : `合并远端作业库的提交（${ref}）`
  const args = [...identityArgs(ctx), 'merge', '--no-edit', '-m', message, ref]
  const r = await ctx.git.run(args, { cwd })
  if (r.exitCode === 0) {
    const restored = await restoreStash(ctx, course, source)
    return restored.ok ? { ...restored, newCommits } : restored
  }

  const files = await unmergedPaths(ctx, cwd)
  if (files.length) {
    // 暂存保持 pending，完成合并后再恢复
    updateCourseState(ctx, courseId, (s) => {
      s.conflict = { kind: 'merge', source, files }
    })
    return { courseId, ok: false, newCommits, conflict: (await getConflictState(ctx, course)) ?? undefined }
  }
  if (stashed) await restoreStash(ctx, course, source)
  throw commitError(args, r)
}

/** 恢复应用自动暂存的未提交修改（见 SPEC 1.2）。调用方须持有 course lock。 */
export async function restoreAutostash(ctx: AppContext, course: Course): Promise<SyncResult> {
  return restoreStash(ctx, course, 'upstream')
}

/** restoreAutostash 的实现；source 为暂存前合并的远端，恢复冲突时记录在冲突状态里。调用方须持有 course lock。 */
export async function restoreStash(ctx: AppContext, course: Course, source: 'upstream' | 'origin'): Promise<SyncResult> {
  const cwd = course.localPath
  const courseId = course.id
  const ok: SyncResult = { courseId, ok: true, newCommits: 0 }
  if (!courseState(ctx, courseId).stashPending) return ok
  const clearPending = (): void =>
    updateCourseState(ctx, courseId, (s) => {
      delete s.stashPending
    })

  const ref = await findAutostash(ctx, cwd)
  if (!ref) {
    clearPending()
    return ok
  }
  const r = await ctx.git.run(['stash', 'pop', ref], { cwd })
  if (r.exitCode === 0) {
    clearPending()
    return ok
  }

  const files = await unmergedPaths(ctx, cwd)
  if (files.length) {
    // stash 条目保留，pending 保持，解决后由 completeConflict 删除
    updateCourseState(ctx, courseId, (s) => {
      s.conflict = { kind: 'stash', source, files }
    })
    return { courseId, ok: false, newCommits: 0, conflict: (await getConflictState(ctx, course)) ?? undefined }
  }
  const merged = source === 'upstream' ? '课程更新已合并' : '远端作业库的提交已合并'
  return {
    courseId,
    ok: false,
    newCommits: 0,
    error: `${merged}，但恢复你未提交的修改时失败，你的修改仍安全保存在暂存区（stash）中`,
    detail: `$ git stash pop ${ref}\n${r.stderr || r.stdout}`.trim()
  }
}
