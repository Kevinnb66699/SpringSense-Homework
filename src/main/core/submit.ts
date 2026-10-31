// 一键提交：只 add/commit 所选路径，然后推送（远端有新提交时自动合并再推送）。
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { ChangedFile, Course, FileGitStatus, LocalChanges, SubmitResult } from '@shared/types'
import { setBusy, withWorktreeLock, type AppContext } from './context'
import { emitCourseStatus } from './courses'
import { errorDetail, explainGitError, GitError, UserError } from './errors'
import type { GitResult } from './gitRunner'
import { appendIgnoreLine, MAX_FILE_SIZE, normalizeRepoPath, notifyRepoChanged, requireRepoCourse, resolveInRepo, ROOT_GITIGNORE, unionMergeRules } from './files'
import { isOsJunk } from './localFolder'
import { manualFolders } from './manualAssignments'
import { countCommits, courseRepoProblem, hasMergeHead, identityArgs, ownEntries, resolvedMerges, revParse, statusEntries, unmergedPaths, unpushedRange } from './repo'
import { mergeIncoming, withFetchLock } from './sync'

/** 未解决的冲突：合并进行中、有未合并文件、或恢复暂存时的冲突尚未完成（与 getConflictState 的判定一致） */
export async function hasConflict(ctx: AppContext, course: Course): Promise<boolean> {
  if (hasMergeHead(course.localPath)) return true
  if (ctx.config.get().courseState[course.id]?.conflict?.kind === 'stash') return true
  return (await unmergedPaths(ctx, course.localPath)).length > 0
}

/** 仓库不在这门课的分支上、或有终端里没完成的操作时不能提交 / 推送（见 courseRepoProblem） */
export async function requireRepoState(ctx: AppContext, course: Course): Promise<void> {
  const problem = await courseRepoProblem(ctx, course)
  if (problem) throw new UserError(problem)
}

/** git [identity] commit <args>；未配置提交身份时给出中文提示 */
export async function commitWithIdentity(ctx: AppContext, cwd: string, args: string[]): Promise<void> {
  const r = await ctx.git.run([...identityArgs(ctx), 'commit', ...args], { cwd })
  if (r.exitCode === 0) return
  const out = `${r.stderr}${r.stdout}`
  if (/please tell me who you are|unable to auto-detect email/i.test(out)) throw new UserError('请先在设置里填写提交身份（姓名和邮箱）', out)
  throw new GitError(['commit', ...args], r.exitCode, out)
}

/** 仓库根目录的 .gitignore（忽略规则）有新增或修改：提交作业时一起提交（删除了的不算，照常是作业文件夹外的改动） */
const carriedRules = (e: { path: string; status: FileGitStatus }): boolean =>
  e.path === ROOT_GITIGNORE && (e.status === 'untracked' || e.status === 'added' || e.status === 'modified')

/** .DS_Store 这类系统放的文件不列出来（不会被勾选提交）；要和作业一起提交的根目录 .gitignore 标上 ignoreRules */
export async function listChanges(ctx: AppContext, course: Course, dir?: string): Promise<ChangedFile[]> {
  const entries = await statusEntries(ctx, course.localPath)
  return entries
    .filter((e) => !isOsJunk(e))
    .map((e) => ({
      path: e.path,
      status: e.status,
      ...(e.oldPath ? { oldPath: e.oldPath } : {}),
      inAssignment: !!dir && (e.path === dir || e.path.startsWith(dir + '/')),
      ...(carriedRules(e) ? { ignoreRules: true } : {})
    }))
}

/** 课程卡片上点开的列表最多列几条，多的显示「还有 N 个」 */
const LOCAL_FILES_LIMIT = 30
const LOCAL_COMMITS_LIMIT = 10

/** 课程卡片上点开看：改了还没提交的文件、我还没推送的提交（只读，点开时才查） */
export async function localChanges(ctx: AppContext, course: Course): Promise<LocalChanges> {
  const cwd = course.localPath
  const upstream = `upstream/${course.upstreamBranch}`
  const [status, range, upstreamSha] = await Promise.all([
    statusEntries(ctx, cwd),
    unpushedRange(ctx, course),
    course.upstreamUrl ? revParse(ctx, cwd, upstream) : Promise.resolve(null)
  ])
  // 合并冲突中：合并带进来的老师的文件不是我改的（和课程卡片上的数字一样不算）；.DS_Store 这类系统放的文件也不算
  const entries = ownEntries(cwd, status).filter((e) => !isOsJunk(e))
  // 能在作业工作区打开的文件夹 = 课程库里的顶层文件夹 + 建好了的手动作业的文件夹（和 scanCourse 一样；没有课程库时看 HEAD）。
  // 老师的在前：没推送的提交没改到作业时打开第一个作业文件夹，有老师的作业就打开老师的
  const tree = await ctx.git.run(['ls-tree', '-d', '--name-only', '-z', upstreamSha ? upstream : 'HEAD'], { cwd })
  const dirs = tree.exitCode === 0 ? tree.stdout.split('\0').filter((d) => d && !d.startsWith('.')) : []
  if (tree.exitCode === 0) for (const d of manualFolders(ctx, course.id).keys()) if (!dirs.includes(d)) dirs.push(d)
  const dirOf = (path: string): string | null => {
    const slash = path.indexOf('/')
    return slash > 0 && dirs.includes(path.slice(0, slash)) ? path.slice(0, slash) : null
  }

  let commits: LocalChanges['commits'] = []
  let totalCommits = 0
  let pushDir: string | null = null
  if (range) {
    const [log, count, merges] = await Promise.all([
      ctx.git.run(['log', '-z', '-n', String(LOCAL_COMMITS_LIMIT), '--no-merges', '--format=%x1e%H%x1f%h%x1f%s%x1f%cI', '--name-only', ...range], { cwd }),
      ctx.git.run(['rev-list', '--count', '--no-merges', ...range], { cwd }),
      resolvedMerges(ctx, cwd, range)
    ])
    totalCommits = (count.exitCode === 0 ? Number(count.stdout.trim()) || 0 : 0) + merges.length
    // 我的：非合并提交 + 带着解决冲突内容的合并提交，按提交时间新的在前
    const mine: (LocalChanges['commits'][number] & { files: string[] })[] = [...merges]
    for (const rec of log.exitCode === 0 ? log.stdout.split('\x1e').slice(1) : []) {
      const end = rec.indexOf('\0')
      const [sha, shortSha, subject, date] = (end < 0 ? rec : rec.slice(0, end)).split('\x1f')
      const files = end < 0 ? [] : rec.slice(end + 1).replace(/^\n/, '').split('\0').filter(Boolean)
      mine.push({ sha, shortSha, subject, date: date.trim(), files })
    }
    mine.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    commits = mine.slice(0, LOCAL_COMMITS_LIMIT).map(({ sha, shortSha, subject, date }) => ({ sha, shortSha, subject, date }))
    for (const c of mine) for (const path of c.files) pushDir ??= dirOf(path)
  }
  // 推送在任何一个作业的「提交」面板里都能做：最近一次没推送的提交改到的作业，否则第一个作业文件夹
  if (totalCommits > 0) pushDir ??= dirs[0] ?? null

  return {
    files: entries
      .slice(0, LOCAL_FILES_LIMIT)
      .map((e) => ({ path: e.path, status: e.status, ...(e.oldPath ? { oldPath: e.oldPath } : {}), dir: dirOf(e.path) })),
    totalFiles: entries.length,
    commits,
    totalCommits,
    pushDir
  }
}

/** 要提交的路径里不能有嵌套仓库（自带 .git 的文件夹，git 只会提交一个空链接）或超过 100MB 的文件 */
function checkSubmittable(cwd: string, rel: string): void {
  const abs = join(cwd, rel)
  let st
  try {
    st = lstatSync(abs)
  } catch {
    return // 已删除的文件
  }
  if (st.isFile() && st.size > MAX_FILE_SIZE)
    throw new UserError(`「${rel}」有 ${(st.size / 1024 / 1024).toFixed(1)} MB，超过了 GitHub 单个文件 100MB 的上限，无法提交。请取消勾选这个文件`)
  if (!st.isDirectory()) return
  if (existsSync(join(abs, '.git')))
    throw new UserError(`「${rel}」文件夹里有 .git，它本身是一个独立的 git 仓库，提交后只会留下一个空链接而不是里面的文件。请先删除其中的 .git 文件夹再提交`)
  for (const name of readdirSync(abs)) checkSubmittable(cwd, `${rel}/${name}`)
}

/**
 * 和作业一起提交的仓库根目录的 .gitignore：工作区里有没被忽略的 .DS_Store（Finder 放进文件夹的）时先在里面补一行 .DS_Store；
 * 它有新增或修改（含右键「添加到 .gitignore」加的规则）就暂存它，返回 true。有改动却不在所选路径里的（提交面板里取消了勾选）不动它。
 * 调用方须持有工作区锁
 */
async function stageIgnoreRules(ctx: AppContext, course: Course, paths: string[]): Promise<boolean> {
  const cwd = course.localPath
  const entries = await statusEntries(ctx, cwd)
  const rules = entries.find((e) => e.path === ROOT_GITIGNORE)
  if (rules && (!paths.includes(ROOT_GITIGNORE) || !carriedRules(rules))) return false
  if (entries.some((e) => e.status === 'untracked' && posix.basename(e.path) === '.DS_Store'))
    await appendIgnoreLine(resolveInRepo(course, ROOT_GITIGNORE), '.DS_Store')
  const after = (await statusEntries(ctx, cwd, [ROOT_GITIGNORE])).find((e) => e.path === ROOT_GITIGNORE)
  if (!after || !carriedRules(after)) return false
  await ctx.git.runOk(['add', '-A', '--', ROOT_GITIGNORE], { cwd })
  await unionMergeRules(ctx, cwd)
  return true
}

export async function submit(ctx: AppContext, courseId: string, input: { paths: string[]; message: string }): Promise<SubmitResult> {
  return ctx.withCourseLock(courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const cwd = course.localPath
    try {
      const commit = await withWorktreeLock(ctx, courseId, async () => {
        await requireRepoState(ctx, course)
        if (await hasConflict(ctx, course)) throw new UserError('请先解决冲突再提交')
        const message = input.message.trim()
        if (!input.paths.length) throw new UserError('请选择要提交的文件')
        if (!message) throw new UserError('请填写提交说明')
        const paths = [...new Set(input.paths.map((p) => normalizeRepoPath(p)))]
        for (const p of paths) checkSubmittable(cwd, p)

        // 已从索引和工作区消失的路径（如已暂存的重命名的原路径）不能 git add，交给 commit 按 HEAD 处理
        const indexed = new Set((await ctx.git.runOk(['ls-files', '-z', '--', ...paths], { cwd })).split('\0'))
        const addable = paths.filter((p) => indexed.has(p) || existsSync(join(cwd, p)))
        if (addable.length) await ctx.git.runOk(['add', '-A', '--', ...addable], { cwd })

        const changed = (await ctx.git.runOk(['diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...paths], { cwd }))
          .split('\0')
          .filter(Boolean)
        if (!changed.length) throw new UserError('所选文件没有改动')
        // 根目录的 .gitignore 跟着作业一起提交；出了问题（如它是指到仓库外的链接）就不带它，不耽误提交作业
        const rules = await stageIgnoreRules(ctx, course, paths).catch(() => false)
        // 它在作业前面单独提交：撤回这次作业时不会连规则一起撤回，规则又改了也不挡撤回。只勾了 .gitignore 时就用你写的说明
        const work = rules ? changed.filter((p) => p !== ROOT_GITIGNORE) : changed
        if (rules && work.length) await commitWithIdentity(ctx, cwd, ['-m', '更新忽略规则（.gitignore）', '--', ROOT_GITIGNORE])
        // 带路径的 commit（--only 语义）：只提交所选路径，其它已暂存的改动不受影响
        await commitWithIdentity(ctx, cwd, ['-m', message, '--', ...(work.length ? work : [ROOT_GITIGNORE])])
        return (await ctx.git.runOk(['rev-parse', 'HEAD'], { cwd })).trim()
      })
      // 推送不在工作区锁内：推送期间照常保存文件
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
  const large = /File (.+?) is ([\d.]+ ?MB); this exceeds GitHub's file size limit/i.exec(output)
  if (large || output.includes('GH001'))
    return `推送被 GitHub 拒绝：提交里有超过 100MB 的文件${large ? `（${large[1]}，${large[2]}）` : ''}，GitHub 不接收这么大的文件`
  if (output.includes('[remote rejected]')) {
    const remote = lines.filter((l) => l.startsWith('remote:')).map((l) => l.slice(7).trim()).filter((l) => l && !/\d+% \(\d+\/\d+\)/.test(l))
    return `推送被远端拒绝：${remote.join(' ') || lines[lines.length - 1]}`
  }
  return explainGitError(output) ?? `推送失败：${lines[lines.length - 1] ?? '未知错误'}`
}

/**
 * push 当前分支到 origin；被拒绝（远端有本地没有的提交）时 fetch + mergeIncoming('origin') 后再推一次。
 * 调用方须持有 course lock，不能持有工作区锁（推送是网络操作）。不抛错，失败写在 pushError（git 原始输出在 pushErrorDetail）；committed 恒为 false，由调用方按需覆盖。
 * 合并时改名挪开的文件写在 notice。
 */
export async function pushWithRetry(ctx: AppContext, course: Course): Promise<SubmitResult> {
  const cwd = course.localPath
  // 网络操作在 fetch 锁内，避免与同步时锁外的 fetch 同时改 refs/remotes。
  // 推的是这门课的分支本身而不是 HEAD：推送期间在终端里切了分支也不会把别的分支推上去
  const pushArgs = ['push', 'origin', `refs/heads/${course.branch}:refs/heads/${course.branch}`]
  const pushOnce = (): Promise<GitResult> => withFetchLock(ctx, course.id, () => ctx.git.run(pushArgs, { cwd, network: true }))
  const busy = setBusy(ctx, course.id, { phase: 'push', message: '正在推送到作业库' })
  let notice: string | undefined
  const withNotice = (r: SubmitResult): SubmitResult => (notice ? { ...r, notice } : r)
  try {
    // 推送的是 HEAD：不在这门课的分支上时会把别的分支的提交推上去
    const problem = await courseRepoProblem(ctx, course)
    if (problem) return { committed: false, pushed: false, pushError: problem }
    // 必须等它结束：git status 会短暂占用 index.lock，与后面的 stash/merge 并发会失败
    await emitCourseStatus(ctx, course.id).catch(() => {})
    let r = await pushOnce()
    if (r.exitCode !== 0 && /\[rejected\]|non-fast-forward|fetch first/i.test(r.stderr)) {
      await withFetchLock(ctx, course.id, () => ctx.git.runOk(['fetch', 'origin'], { cwd, network: true }))
      // 合并进的是当前分支：推送期间在终端里切了分支的话停下来
      const changed = await courseRepoProblem(ctx, course)
      if (changed) return withNotice({ committed: false, pushed: false, pushError: changed })
      busy.update({ phase: 'merge', message: '正在合并远端作业库的提交' })
      const merged = await mergeIncoming(ctx, course, 'origin')
      notice = merged.notice
      if (merged.conflict) return withNotice({ committed: false, pushed: false, conflict: merged.conflict })
      if (!merged.ok)
        return withNotice({ committed: false, pushed: false, pushError: merged.error ?? '合并远端作业库的提交失败', pushErrorDetail: merged.detail })
      busy.update({ phase: 'push', message: '正在推送到作业库' })
      r = await pushOnce()
    }
    if (r.exitCode === 0) return withNotice({ committed: false, pushed: true })
    return withNotice({
      committed: false,
      pushed: false,
      pushError: pushErrorMessage(r.stderr || r.stdout),
      pushErrorDetail: new GitError(pushArgs, r.exitCode, `${r.stderr}${r.stdout}`).detail
    })
  } catch (err) {
    return withNotice({ committed: false, pushed: false, pushError: err instanceof Error ? err.message : String(err), pushErrorDetail: errorDetail(err) })
  } finally {
    busy.release()
  }
}

/** 重试推送尚未推送的提交 */
export async function push(ctx: AppContext, courseId: string): Promise<SubmitResult> {
  return ctx.withCourseLock(courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const cwd = course.localPath
    try {
      await requireRepoState(ctx, course)
      if (await hasConflict(ctx, course)) throw new UserError('请先解决冲突再推送')
      const remote = `origin/${course.branch}`
      if ((await revParse(ctx, cwd, remote)) && (await countCommits(ctx, cwd, `${remote}..HEAD`)) === 0) return { committed: false, pushed: true }
      return await pushWithRetry(ctx, course)
    } finally {
      await notifyRepoChanged(ctx, course.id)
    }
  })
}
