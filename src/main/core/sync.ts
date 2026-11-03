// 获取课程更新：fetch + 合并远端分支，合并前自动暂存未提交修改、合并后恢复
import { lstatSync, readdirSync, type Stats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { Course, SyncResult } from '@shared/types'
import { getConflictState } from './conflicts'
import {
  canReclone,
  cloneCourse,
  courseState,
  emitCourseStatus,
  ensurePullMerges,
  missingFolder,
  remoteHeadBranch,
  sameNameUnrelated,
  updateCourseState,
  verifySameNameUpstream
} from './courses'
import { getBusy, requireCourse, setBusy, withWorktreeLock, type AppContext } from './context'
import { errorDetail, GitError, RepoStateError, UserError } from './errors'
import { checkFeedback } from './feedback'
import type { GitResult } from './gitRunner'
import { countCommits, courseRepoProblem, identityArgs, isAncestor, isRepo, revParse, statusEntries, unmergedPaths } from './repo'

/** 应用自动暂存时使用的 stash 说明，用来和用户自己的 stash 区分 */
const AUTOSTASH = 'springsense-autostash'

/** 产生提交的 git 命令失败：缺少提交身份时给出中文提示，否则为 GitError */
export function commitError(args: string[], r: GitResult): Error {
  const output = r.stderr || r.stdout
  if (/please tell me who you are/i.test(output)) return new UserError('请先在设置里填写提交身份（姓名和邮箱）', output.trim())
  return new GitError(args, r.exitCode, output)
}

/** 访问远端（fetch / push）用的锁，与 course lock 分开：同步在获取更新时不占课程锁。可以在 course lock 内获取，反之不行；持有工作区锁时不能获取。 */
export function withFetchLock<T>(ctx: AppContext, courseId: string, fn: () => Promise<T>): Promise<T> {
  return ctx.withCourseLock(`${courseId}:fetch`, fn)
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

function splitZ(out: string): string[] {
  return out.split('\0').filter(Boolean)
}

/** lstat（不跟随符号链接）；不存在或路径中间是文件时为 undefined */
function lstatOrUndefined(abs: string): Stats | undefined {
  try {
    return lstatSync(abs)
  } catch {
    return undefined
  }
}

function pathExists(abs: string): boolean {
  return !!lstatOrUndefined(abs)
}

/** rev 树中的全部文件；rev 不存在时为空 */
async function treeFiles(ctx: AppContext, cwd: string, rev: string): Promise<string[]> {
  const r = await ctx.git.run(['ls-tree', '-r', '--name-only', '-z', rev], { cwd })
  return r.exitCode === 0 ? splitZ(r.stdout) : []
}

/** rev 树中的文件（含符号链接），不含子模块（gitlink） */
async function treeBlobs(ctx: AppContext, cwd: string, rev: string): Promise<string[]> {
  const r = await ctx.git.run(['ls-tree', '-r', '-z', rev], { cwd })
  if (r.exitCode !== 0) return []
  return splitZ(r.stdout).flatMap((rec) => {
    const m = /^\d+ blob [0-9a-f]+\t([\s\S]+)$/.exec(rec)
    return m ? [m[1]] : []
  })
}

/** 暂存是否含未跟踪文件（第三个父提交，只有旧版本的自动暂存会有）。注意 revParse 的 `stash@{0}^3^{commit}` 会被 git 误解析成暂存本身 */
async function hasUntrackedPart(ctx: AppContext, cwd: string, ref: string): Promise<boolean> {
  return (await ctx.git.run(['rev-parse', '--verify', '--quiet', `${ref}^3`], { cwd })).exitCode === 0
}

/** 同一文件夹里没被占用的新名字：answer.md → answer（我的）.md、answer（我的 2）.md … */
export function asideName(rel: string, taken: (p: string) => boolean): string {
  const ext = posix.extname(rel)
  const base = rel.slice(0, rel.length - ext.length)
  for (let i = 1; ; i++) {
    const p = `${base}（我的${i > 1 ? ` ${i}` : ''}）${ext}`
    if (!taken(p)) return p
  }
}

/** 获取课程更新：fetch origin + upstream，先合并 origin/<branch>（作业库上老师的评语等）再合并 upstream/<upstreamBranch>（自动暂存/恢复未提交修改）。 */
/**
 * cautiousMerge：会打扰你正在做的事时这次不合并，只获取（定时自动刷新用，见 mergeWouldDisturb）；
 * deferMerge：这时候合并不合适（如编辑器里有没保存的修改，刷新途中才出现的）
 */
export interface SyncOptions {
  cautiousMerge?: boolean
  deferMerge?(): boolean
}

export async function syncCourse(ctx: AppContext, courseId: string, opts: SyncOptions = {}): Promise<SyncResult> {
  requireCourse(ctx, courseId)
  // 正在下载（添加课程或重新 clone）：下载完成后会自己合并课程库，这次跳过，不记错误
  if (getBusy(ctx, courseId)?.phase === 'clone') return { courseId, ok: true, newCommits: 0, notice: '这门课还在下载中，下载完成后会自动获取课程更新' }
  // doSync 实际处理的文件夹（等过换位置的锁之后可能已经是新文件夹）
  let folder = requireCourse(ctx, courseId).localPath
  // 作业库和课程库都获取成功了（之后合并失败也算）
  let fetched = false
  try {
    let result: SyncResult
    let live = false
    try {
      result = await doSync(
        ctx,
        courseId,
        (cwd) => {
          folder = cwd
        },
        opts,
        () => {
          fetched = true
        }
      )
    } catch (err) {
      live = err instanceof RepoStateError
      result = { courseId, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) }
    }
    // 同步期间课程换了位置：结果说的是原来的文件夹，不记到课程上
    if (ctx.config.course(courseId)?.localPath !== folder) return result
    recordResult(ctx, courseId, result, live)
    if (result.ok)
      updateCourseState(ctx, courseId, (s) => {
        s.lastSyncAt = ctx.now().toISOString()
      })
    // 看看作业库上有没有老师新推上来的评语（只读 git，出错不影响同步）
    if (fetched) await checkFeedback(ctx, courseId)
    return result
  } finally {
    await emitCourseStatus(ctx, courseId)
    ctx.emit({ type: 'assignments-changed' })
  }
}

/** 成功或冲突清除 lastError，其它失败记下来。live：仓库状态的问题（RepoStateError），课程状态里实时显示，记下来的话改好之后还会一直显示 */
function recordResult(ctx: AppContext, courseId: string, result: SyncResult, live = false): void {
  updateCourseState(ctx, courseId, (s) => {
    if (result.ok || result.conflict || live) delete s.lastError
    else s.lastError = { message: result.error ?? '同步失败', detail: result.detail }
  })
}

/** 网络部分（fetch）只持有 fetch 锁；本地部分（暂存 / 合并 / 恢复）在 course lock 内。onFolder：确定了要处理的文件夹；onFetched：作业库和课程库都获取成功了 */
async function doSync(ctx: AppContext, courseId: string, onFolder: (cwd: string) => void, opts: SyncOptions = {}, onFetched?: () => void): Promise<SyncResult> {
  if (isRepo(requireCourse(ctx, courseId).localPath)) {
    // 第一次下载其实已经完成了（比如是退回的旧版本接着下载的）：不再当成没下载完
    if (courseState(ctx, courseId).pendingClone)
      updateCourseState(ctx, courseId, (s) => {
        delete s.pendingClone
      })
  } else
    await ctx.withCourseLock(courseId, async () => {
      const c = requireCourse(ctx, courseId)
      if (isRepo(c.localPath)) return
      if (!canReclone(ctx, c)) throw new RepoStateError(missingFolder(c.localPath))
      await cloneCourse(ctx, c)
    })
  const course = requireCourse(ctx, courseId)
  const cwd = course.localPath
  onFolder(cwd)

  const conflict = await getConflictState(ctx, course)
  if (conflict) return { courseId, ok: false, newCommits: 0, conflict, error: '有尚未解决的冲突' }

  const busy = setBusy(ctx, courseId, { phase: 'fetch', message: '正在获取更新' })
  try {
    await emitCourseStatus(ctx, courseId)
    await withFetchLock(ctx, courseId, async () => {
      await ctx.git.runOk(['fetch', '--prune', 'origin'], { cwd, network: true })
      if (!course.upstreamUrl) return
      await ctx.git.runOk(['fetch', '--prune', 'upstream'], { cwd, network: true })
      // 课程库的分支还不知道（换位置或改课程库时没连上网）：补上，否则永远合并不到新作业
      if (!course.upstreamBranch) {
        const branch = (await remoteHeadBranch(ctx, cwd, 'upstream')) ?? 'main'
        ctx.config.update((c) => {
          const x = c.courses.find((x) => x.id === courseId)
          if (x && !x.upstreamBranch) x.upstreamBranch = branch
        })
      }
    })
    onFetched?.()

    return await ctx.withCourseLock(courseId, async () => {
      const c = requireCourse(ctx, courseId)
      // 获取更新期间换了位置：获取的是原来的文件夹，不拿它合并新文件夹
      if (c.localPath !== cwd) return { courseId, ok: true, newCommits: 0 }
      const again = await getConflictState(ctx, c)
      if (again) return { courseId, ok: false, newCommits: 0, conflict: again, error: '有尚未解决的冲突' }
      // 不在这门课的分支上 / 终端里有没完成的操作：不暂存、不合并
      const problem = await courseRepoProblem(ctx, c)
      if (problem) throw new RepoStateError(problem)
      // 之前添加的课：终端里的 git pull 也改成合并（见 ensurePullMerges）
      await ensurePullMerges(ctx, cwd)

      // 上次恢复暂存失败遗留的修改：先尝试恢复；仍失败时，已跟踪文件干净才继续合并（mergeIncoming 不会再建第二份暂存）
      let pending: SyncResult | null = null
      if (courseState(ctx, courseId).stashPending) {
        // 定时刷新不动没恢复的自动暂存（恢复可能和你刚提交的冲突），也不合并（合并进来的会让之后的恢复冲突）：手动刷新、打开窗口或卡片上的按钮再恢复
        if (opts.cautiousMerge) return { courseId, ok: true, newCommits: 0 }
        const restored = await withWorktreeLock(ctx, courseId, () => restorePendingStash(ctx, c))
        if (restored.conflict) return restored
        if (!restored.ok) pending = restored
      }
      /** 合并的结果算上之前恢复暂存失败的说明（已跟踪文件干净时照常合并了） */
      const withPending = (merged: SyncResult): SyncResult =>
        !pending || merged.conflict ? merged : { ...pending, newCommits: merged.ok ? merged.newCommits : 0, ...(merged.notice ? { notice: merged.notice } : {}) }
      // 定时刷新：会打扰你正在做的事就先不合并（卡片上显示课程库 / 作业库有新提交），等手动刷新或下次打开窗口
      const holdBack = async (source: 'upstream' | 'origin'): Promise<boolean> =>
        !!opts.cautiousMerge && ((await mergeWouldDisturb(ctx, c, source)) || !!opts.deferMerge?.())

      // 先合并作业库（origin）上本地还没有的提交：老师直接推到作业库里的评语、批注，你在别的电脑上推送的。
      // 这样评语就在本地的文件夹里，之后推送是快进，终端里 git pull 也不会分叉。
      // 手动刷新时合并前先让编辑器把没保存的修改存进文件（变成没提交的修改，照常暂存、恢复，改到同一处就到冲突页面）：
      // 不然老师的批注合并进文件后，编辑器里的旧内容一保存就把它盖掉。没能保存的这次先不合并作业库（卡片上显示作业库有新提交）。
      // 定时刷新不替你保存：有没保存的修改时 deferMerge 已经让它先不合并
      const saved = async (): Promise<boolean> => !!opts.cautiousMerge || !ctx.shell.saveEdits || (await ctx.shell.saveEdits())
      let fromOrigin: SyncResult | null = null
      if ((await hasIncoming(ctx, c, 'origin')) && !(await holdBack('origin')) && (await saved())) {
        busy.update({ phase: 'merge', message: '正在合并远端作业库的提交' })
        await emitCourseStatus(ctx, courseId)
        fromOrigin = await mergeIncoming(ctx, c, 'origin', { refresh: true })
        // 冲突、没能合并（如之前自动暂存的修改还没恢复）：这次不再合并课程库
        if (!fromOrigin.ok) return withPending(fromOrigin)
      }
      /** 合并了作业库的话，提交数加上它的（另记一份），说明连在一起 */
      const done = (r: SyncResult): SyncResult => {
        const o = fromOrigin
        if (!o || (!o.newCommits && !o.notice)) return r
        const notice = [o.notice, r.notice].filter(Boolean).join('；')
        return { ...r, newCommits: r.newCommits + o.newCommits, ...(o.newCommits ? { originCommits: o.newCommits } : {}), ...(notice ? { notice } : {}) }
      }

      if (!c.upstreamUrl) return done(pending ?? { courseId, ok: true, newCommits: 0 })
      try {
        // 猜出来的同名课程库还没核对过（添加时中途退出）：没有共同历史就取消关联，不合并
        if (!(await verifySameNameUpstream(ctx, courseId))) return done({ courseId, ok: false, newCommits: 0, error: sameNameUnrelated(c.upstreamUrl) })
        if (await holdBack('upstream')) return done(pending ?? { courseId, ok: true, newCommits: 0 })
        busy.update({ phase: 'merge', message: '正在合并课程更新' })
        await emitCourseStatus(ctx, courseId)
        return done(withPending(await mergeIncoming(ctx, c, 'upstream')))
      } catch (err) {
        // 作业库已经合并了、课程库这边出错（如终端里的 git 占着 index.lock）：失败照样记下，作业库合并的结果和说明（你的文件改了名）也带上
        if (!fromOrigin || err instanceof RepoStateError) throw err
        return done({ courseId, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) })
      }
    })
  } finally {
    busy.release()
  }
}

/** 要合并的远端分支：课程库 upstream/<课程库分支>，作业库 origin/<这门课的分支> */
const incomingRef = (course: Course, source: 'upstream' | 'origin'): string =>
  source === 'upstream' ? `upstream/${course.upstreamBranch}` : `origin/${course.branch}`

/** source 远端的分支上有没有本地还没有的提交（调用方须已 fetch 过它） */
async function hasIncoming(ctx: AppContext, course: Course, source: 'upstream' | 'origin'): Promise<boolean> {
  const ref = incomingRef(course, source)
  return !!(await revParse(ctx, course.localPath, ref)) && !(await isAncestor(ctx, course.localPath, ref, 'HEAD'))
}

/**
 * 现在合并课程库（或作业库，source = 'origin'）会不会打扰你：没提交的修改或新文件和新来的改动碰到同一个路径（合并要暂存它们、把挡路的文件改名），
 * 或者合并会冲突（git merge-tree 预演，不动工作区和索引）。调用方须已 fetch 过这个远端。
 */
export async function mergeWouldDisturb(ctx: AppContext, course: Course, source: 'upstream' | 'origin' = 'upstream'): Promise<boolean> {
  const cwd = course.localPath
  const ref = incomingRef(course, source)
  if (!(await hasIncoming(ctx, course, source))) return false
  const incoming = splitZ(await ctx.git.runOk(['diff', '--name-only', '--no-renames', '-z', `HEAD...${ref}`], { cwd }))
  // 同一个路径，或者一个在另一个下面（传入的是文件夹、你那里是同名文件，或者反过来）
  const touches = (p: string): boolean => incoming.some((f) => f === p || f.startsWith(p + '/') || p.startsWith(f + '/'))
  if ((await statusEntries(ctx, cwd)).some((e) => touches(e.path) || (!!e.oldPath && touches(e.oldPath)))) return true
  // 退出码 0 = 合并干净；1 = 有冲突；其它（git 太旧等）也当作会打扰，留给普通的同步
  return (await ctx.git.run(['merge-tree', '--write-tree', '--no-messages', 'HEAD', ref], { cwd })).exitCode !== 0
}

/** 改名挪开的文件：[原路径, 新路径] */
type Moved = [string, string]

/**
 * 合并前把"即将合并进来的新文件"位置上已有的未跟踪文件改名挪开（否则 git 拒绝合并）。
 * 须在自动暂存之后调用：此时索引 = HEAD，HEAD 里没有、工作区里却存在的就是未跟踪（或被忽略）的文件。
 * 不区分大小写的文件系统（core.ignorecase）上，只是大小写不同的路径就是 HEAD 里的那个已跟踪文件（如老师把 Lab1 改名为 lab1），不算。
 */
async function moveAsideUntracked(ctx: AppContext, cwd: string, incoming: string[], head: string[], taken: (p: string) => boolean): Promise<Moved[]> {
  const ignoreCase = (await ctx.git.run(['config', '--bool', '--get', 'core.ignorecase'], { cwd })).stdout.trim() === 'true'
  const key = (p: string): string => (ignoreCase ? p.toLowerCase() : p)
  const tracked = new Set(head.map(key))
  const moved: Moved[] = []
  const move = async (rel: string): Promise<void> => {
    const to = asideName(rel, taken)
    await fsp.rename(join(cwd, rel), join(cwd, to))
    moved.push([rel, to])
  }
  for (const rel of incoming) {
    if (tracked.has(key(rel))) continue
    // 传入的文件要放进的文件夹位置上是一个未跟踪的文件（"assignment-03" 文件 vs 传入的 assignment-03/README.md）
    const segs = rel.split('/')
    let blocked = false
    for (let i = 1; i < segs.length && !blocked; i++) {
      const parent = segs.slice(0, i).join('/')
      const st = lstatOrUndefined(join(cwd, parent))
      if (st && !st.isDirectory()) {
        await move(parent)
        blocked = true
      }
    }
    if (!blocked && pathExists(join(cwd, rel))) await move(rel)
  }
  return moved
}

/**
 * 自动暂存（git stash 内部 reset --hard）会把被删除的已跟踪文件放回原处，并删掉占着这些位置的未跟踪或被忽略的东西，
 * 它们不在暂存里：删掉已跟踪文件后在原处建的同名文件夹，或删掉已跟踪文件夹后在原处建的同名文件。暂存前先把它们改名挪开。
 */
async function moveAsideReplaced(cwd: string, head: string[], taken: (p: string) => boolean): Promise<Moved[]> {
  const stat = (rel: string): Stats | undefined => lstatOrUndefined(join(cwd, rel))
  const dirs = new Set(head.flatMap((f) => f.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'))))
  const found = [
    ...head.filter((f) => stat(f)?.isDirectory() && readdirSync(join(cwd, f)).length > 0),
    ...[...dirs].filter((d) => {
      const st = stat(d)
      return !!st && !st.isDirectory()
    })
  ]
  const moved: Moved[] = []
  for (const rel of found) {
    const to = asideName(rel, taken)
    await fsp.rename(join(cwd, rel), join(cwd, to))
    moved.push([rel, to])
  }
  return moved
}

/** 把改名挪开的文件改回原名（原路径空着时）；返回仍是新名字的那些 */
export async function moveBack(cwd: string, moved: Moved[]): Promise<Moved[]> {
  const left: Moved[] = []
  for (const [from, to] of [...moved].reverse()) {
    if (!pathExists(join(cwd, to))) continue
    if (pathExists(join(cwd, from))) left.unshift([from, to])
    else await fsp.rename(join(cwd, to), join(cwd, from)).catch(() => left.unshift([from, to]))
  }
  return left
}

/**
 * 把 source 远端的分支合并进当前分支（含 stash 处理与冲突检测）。整个"暂存 → 合并 → 恢复"在工作区锁内，保存文件不会插进中间。
 * 调用方必须已持有 course lock（不能持有工作区锁），且已 fetch 过该远端。submit 在 push 被拒绝时用 source='origin' 调用。
 * 只暂存已跟踪文件的修改，未跟踪文件留在工作区；挡路的未跟踪文件先改名（见 moveAsideUntracked / moveAsideReplaced），
 * 合并完原位置空出来的改回原名，仍是新名字的在结果的 notice 里说明；合并冲突时记在课程状态里，放弃合并时改回。
 * 已有尚未恢复的自动暂存（stashPending）时不再暂存第二份：需要暂存就返回错误。
 * opts.refresh：刷新时合并作业库（同步用 source='origin' 调用），出了冲突记下来，解决完不接着推送。
 */
export async function mergeIncoming(ctx: AppContext, course: Course, source: 'upstream' | 'origin', opts: { refresh?: boolean } = {}): Promise<SyncResult> {
  return withWorktreeLock(ctx, course.id, async () => {
    const cwd = course.localPath
    const courseId = course.id
    const ref = incomingRef(course, source)
    if (!(await revParse(ctx, cwd, ref)) || (await isAncestor(ctx, cwd, ref, 'HEAD'))) return { courseId, ok: true, newCommits: 0 }
    const newCommits = await countCommits(ctx, cwd, `HEAD..${ref}`)

    const head = await treeFiles(ctx, cwd, 'HEAD')
    const known = new Set([...(await treeFiles(ctx, cwd, ref)), ...head])
    // 合并只会写入传入一侧自合并基点以来新增或修改的路径；其它路径（如学生早已删掉、老师之后没再动过的模板）不会被写入
    const incoming = (await ctx.git.runOk(['diff', '--name-only', '--no-renames', '-z', '--diff-filter=d', `HEAD...${ref}`], { cwd })).split('\0').filter(Boolean)
    const taken = (p: string): boolean => known.has(p) || pathExists(join(cwd, p))
    let replaced: Moved[] = []
    let stashed = (await statusEntries(ctx, cwd)).some((e) => e.status !== 'untracked')
    if (stashed) {
      if (courseState(ctx, courseId).stashPending)
        return { courseId, ok: false, newCommits: 0, error: '之前自动暂存的修改还没有恢复。为避免两份暂存混在一起，请先恢复它们，再合并新的提交' }
      replaced = await moveAsideReplaced(cwd, await treeBlobs(ctx, cwd, 'HEAD'), taken)
      const out = await ctx.git.runOk(['stash', 'push', '-m', AUTOSTASH], { cwd })
      // 只有 git 也认不出的改动（如嵌套仓库内部的修改）时不会生成暂存
      stashed = !/no local changes to save/i.test(out)
      if (stashed)
        updateCourseState(ctx, courseId, (s) => {
          s.stashPending = true
          if (source === 'origin') s.stashSource = 'origin'
          else delete s.stashSource
        })
    }
    const collided = await moveAsideUntracked(ctx, cwd, incoming, head, taken)
    const from = source === 'upstream' ? '课程库新增的' : '远端作业库里的'
    const collidedFrom = new Set(collided.map(([a]) => a))
    /** stillAside：结束时仍是新名字的文件，逐个说明 */
    const withNotice = (r: SyncResult, stillAside: Moved[]): SyncResult => {
      const notice = [...stillAside.filter(([a]) => collidedFrom.has(a)), ...stillAside.filter(([a]) => !collidedFrom.has(a))]
        .map(([a, b]) =>
          collidedFrom.has(a)
            ? `${from} ${a} 与你未提交的文件同名，你的文件已改名为 ${b}`
            : `你在已删除的 ${a} 原处新建的同名文件或文件夹已改名为 ${b}，以免合并时被覆盖`
        )
        .join('；')
      return notice ? { ...r, notice } : r
    }

    const message = source === 'upstream' ? `合并课程库更新（${ref}）` : `合并远端作业库的提交（${ref}）`
    const args = [...identityArgs(ctx), 'merge', '--no-edit', '-m', message, ref]
    const r = await ctx.git.run(args, { cwd })
    if (r.exitCode === 0) {
      const restored = stashed ? await restoreStash(ctx, course, source, opts.refresh) : { courseId, ok: true, newCommits: 0 }
      // 原位置空着的改回原名（恢复暂存后被删除的位置又空出来了；合并没有写入的路径也是空的）
      return withNotice(restored.ok ? { ...restored, newCommits } : restored, await moveBack(cwd, [...replaced, ...collided]))
    }

    const files = await unmergedPaths(ctx, cwd)
    if (files.length) {
      // 暂存保持 pending，完成合并后再恢复
      updateCourseState(ctx, courseId, (s) => {
        s.conflict = { kind: 'merge', source, files, ...(opts.refresh ? { refresh: true } : {}) }
        if (replaced.length || collided.length) s.movedAside = [...replaced, ...collided]
      })
      return withNotice({ courseId, ok: false, newCommits, conflict: (await getConflictState(ctx, course)) ?? undefined }, [...replaced, ...collided])
    }
    // 没有合并：恢复暂存，改回原名
    if (stashed) await restoreStash(ctx, course, source, opts.refresh)
    await moveBack(cwd, [...replaced, ...collided])
    throw commitError(args, r)
  })
}

/** 恢复应用自动暂存的未提交修改（见 SPEC 1.2）。调用方须持有 course lock 与工作区锁。 */
export async function restoreAutostash(ctx: AppContext, course: Course): Promise<SyncResult> {
  return restorePendingStash(ctx, course)
}

/**
 * 恢复之前没能恢复的自动暂存：按暂存时合并的是哪边（stashSource）说冲突的来源。这时不是在推送，
 * 是作业库的话恢复冲突解决完也不接着推送（同刷新时的合并）。调用方须持有 course lock 与工作区锁
 */
function restorePendingStash(ctx: AppContext, course: Course): Promise<SyncResult> {
  const source = courseState(ctx, course.id).stashSource ?? 'upstream'
  return restoreStash(ctx, course, source, source === 'origin')
}

/** 课程管理里"重试恢复暂存的修改"：加锁恢复，结果记入课程状态 */
export async function retryRestoreAutostash(ctx: AppContext, courseId: string): Promise<SyncResult> {
  requireCourse(ctx, courseId)
  return ctx.withCourseLock(courseId, async () => {
    try {
      const course = requireCourse(ctx, courseId)
      let result: SyncResult
      const problem = isRepo(course.localPath) ? await courseRepoProblem(ctx, course) : null
      try {
        if (!isRepo(course.localPath)) throw new UserError('这门课的仓库还没有下载到本地，请先在课程管理里同步')
        const conflict = await getConflictState(ctx, course)
        result = conflict
          ? { courseId, ok: false, newCommits: 0, conflict, error: '有尚未解决的冲突' }
          : problem
            ? { courseId, ok: false, newCommits: 0, error: problem }
            : await withWorktreeLock(ctx, courseId, () => restoreAutostash(ctx, course))
      } catch (err) {
        result = { courseId, ok: false, newCommits: 0, error: err instanceof Error ? err.message : String(err), detail: errorDetail(err) }
      }
      recordResult(ctx, courseId, result, !!problem && !result.conflict)
      return result
    } finally {
      await emitCourseStatus(ctx, courseId)
      ctx.emit({ type: 'assignments-changed' })
    }
  })
}

/**
 * restoreAutostash 的实现；source 为暂存前合并的远端，恢复冲突时记录在冲突状态里（refresh：刷新时合并作业库之后的恢复，见 mergeIncoming）。调用方须持有 course lock 与工作区锁。
 * 恢复前先检查会挡住恢复的文件（暂存之后又被改过的文件、旧版暂存里新文件的同名文件），有则不动、列出文件名；
 * 恢复失败（非冲突）时把可能已写入一部分的修改还原，暂存始终是这些修改唯一完整的副本，之后可以重试。
 */
export async function restoreStash(ctx: AppContext, course: Course, source: 'upstream' | 'origin', refresh?: boolean): Promise<SyncResult> {
  const cwd = course.localPath
  const courseId = course.id
  const ok: SyncResult = { courseId, ok: true, newCommits: 0 }
  if (!courseState(ctx, courseId).stashPending) return ok
  const clearPending = (): void =>
    updateCourseState(ctx, courseId, (s) => {
      delete s.stashPending
      delete s.stashSource
    })

  const ref = await findAutostash(ctx, cwd)
  if (!ref) {
    clearPending()
    return ok
  }
  const kept = '你的修改仍安全保存在暂存区（stash）中'
  const changed = new Set(splitZ(await ctx.git.runOk(['diff', '--name-only', '--no-renames', '-z', `${ref}^1`, ref], { cwd })))
  const touches = (e: { path: string; oldPath?: string }): boolean => changed.has(e.path) || (!!e.oldPath && changed.has(e.oldPath))
  const blockers = (await statusEntries(ctx, cwd)).filter(touches).map((e) => e.path)
  // 旧版本的自动暂存含未跟踪文件（第三个父提交）：同名文件已存在时 git 只会恢复一部分
  if (await hasUntrackedPart(ctx, cwd, ref)) blockers.push(...(await treeFiles(ctx, cwd, `${ref}^3`)).filter((p) => pathExists(join(cwd, p))))
  if (blockers.length)
    return {
      courseId,
      ok: false,
      newCommits: 0,
      error: `恢复之前自动暂存的修改前，需要先处理这些文件（暂存之后它们又被改过，或出现了同名文件）：${[...new Set(blockers)].join('、')}。请提交、改名或丢弃它们后再重试；${kept}`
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
      s.conflict = { kind: 'stash', source, files, ...(refresh ? { refresh: true } : {}) }
    })
    return { courseId, ok: false, newCommits: 0, conflict: (await getConflictState(ctx, course)) ?? undefined }
  }
  // 这些路径恢复前都是干净的：还原到 HEAD 不会丢东西
  const partial = (await statusEntries(ctx, cwd)).filter(touches)
  const tracked = partial.filter((e) => e.status !== 'untracked').map((e) => e.path)
  if (tracked.length) await ctx.git.run(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked], { cwd })
  for (const e of partial) if (e.status === 'untracked') await fsp.rm(join(cwd, e.path), { force: true })
  return {
    courseId,
    ok: false,
    newCommits: 0,
    error: `恢复你未提交的修改时失败，${kept}`,
    detail: `$ git stash pop ${ref}\n${r.stderr || r.stdout}`.trim()
  }
}

/**
 * 删除自动暂存（stash 冲突解决完之后）。调用方须持有 course lock 与工作区锁。
 * 旧版本的暂存可能含未跟踪文件（第三个父提交）：其中没恢复到工作区的（git 报 "could not restore untracked files"），
 * 先把暂存里的版本另存（同名文件已存在时存为「（我的）」副本），删除暂存不会丢东西。返回给用户的说明。
 */
export async function dropAutostash(ctx: AppContext, cwd: string, ref: string): Promise<string | undefined> {
  const saved: string[] = []
  if (await hasUntrackedPart(ctx, cwd, ref)) {
    for (const rec of splitZ(await ctx.git.runOk(['ls-tree', '-r', '-z', `${ref}^3`], { cwd }))) {
      const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(rec)
      if (!m) continue
      const [, sha, rel] = m
      const exists = pathExists(join(cwd, rel))
      if (exists && (await ctx.git.run(['hash-object', '--', rel], { cwd })).stdout.trim() === sha) continue
      const to = exists ? asideName(rel, (p) => pathExists(join(cwd, p))) : rel
      await fsp.mkdir(dirname(join(cwd, to)), { recursive: true })
      await fsp.writeFile(join(cwd, to), (await ctx.git.runBuffer(['cat-file', 'blob', sha], { cwd })).stdout)
      saved.push(to)
    }
  }
  await ctx.git.runOk(['stash', 'drop', '-q', ref], { cwd })
  return saved.length ? `暂存里有 ${saved.length} 个你新建的文件没能自动放回，已另存为：${saved.join('、')}` : undefined
}
