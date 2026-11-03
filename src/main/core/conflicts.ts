// 冲突解决：合并远端时的冲突（merge）与恢复自动暂存时的冲突（stash）
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ConflictChoice, ConflictFile, ConflictKind, ConflictState, Course, FileContent, SyncResult } from '@shared/types'
import { courseState, emitCourseStatus, updateCourseState } from './courses'
import { requireCourse, withWorktreeLock, type AppContext } from './context'
import { UserError } from './errors'
import { foreignMerge, hasMergeHead, identityArgs, isAncestor, isRepo, revParse, terminalOperation } from './repo'
import { pushWithRetry } from './submit'
import { commitError, dropAutostash, findAutostash, moveBack, restoreStash } from './sync'

const TEXT_LIMIT = 5 * 1024 * 1024
const DATA_LIMIT = 10 * 1024 * 1024

type Stage = 1 | 2 | 3
/** 冲突文件在索引中各阶段的 blob：1 = 共同祖先，2 = ours，3 = theirs */
type Stages = Partial<Record<Stage, string>>

/**
 * "我的"与"传入的"各对应哪个阶段。
 * merge：ours = 我的当前分支，theirs = 远端；stash：ours = 合并后的新版本，theirs = 被暂存的我的修改。
 */
function sides(kind: ConflictKind): { mine: 2 | 3; incoming: 2 | 3 } {
  return kind === 'merge' ? { mine: 2, incoming: 3 } : { mine: 3, incoming: 2 }
}

/** `git ls-files -u -z`（`<mode> <sha> <stage>\t<path>`）→ path → 各阶段 blob */
async function unmergedStages(ctx: AppContext, cwd: string, paths: string[] = []): Promise<Map<string, Stages>> {
  const args = ['ls-files', '-u', '-z']
  if (paths.length) args.push('--', ...paths)
  const out = await ctx.git.runOk(args, { cwd })
  const map = new Map<string, Stages>()
  for (const rec of out.split('\0')) {
    const m = /^\d+ ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(rec)
    if (!m) continue
    const stages = map.get(m[3]) ?? {}
    stages[Number(m[2]) as Stage] = m[1]
    map.set(m[3], stages)
  }
  return map
}

function isBinaryBuffer(buf: Buffer, size = buf.length): boolean {
  return size > TEXT_LIMIT || buf.subarray(0, 8000).includes(0)
}

function isFile(abs: string): boolean {
  return !!statSync(abs, { throwIfNoEntry: false })?.isFile()
}

function isBinaryFile(abs: string): boolean {
  const st = statSync(abs, { throwIfNoEntry: false })
  if (!st?.isFile()) return false
  return st.size > TEXT_LIMIT || isBinaryBuffer(readFileSync(abs))
}

async function isBinaryBlob(ctx: AppContext, cwd: string, sha: string): Promise<boolean> {
  const size = Number((await ctx.git.runOk(['cat-file', '-s', sha], { cwd })).trim())
  if (size > TEXT_LIMIT) return true
  return isBinaryBuffer((await ctx.git.runBuffer(['cat-file', 'blob', sha], { cwd })).stdout)
}

function toContent(buf: Buffer): FileContent {
  if (!isBinaryBuffer(buf)) return { kind: 'text', content: buf.toString('utf8') }
  return buf.length <= DATA_LIMIT ? { kind: 'binary', size: buf.length, data: new Uint8Array(buf) } : { kind: 'binary', size: buf.length }
}

/** 没有保存的冲突记录时，根据 MERGE_HEAD 判断传入的改动来自哪里 */
async function guessSource(ctx: AppContext, course: Course): Promise<'upstream' | 'origin'> {
  const mergeHead = await revParse(ctx, course.localPath, 'MERGE_HEAD')
  if (!mergeHead) return 'upstream'
  const upstream = `upstream/${course.upstreamBranch}`
  return (await revParse(ctx, course.localPath, upstream)) && (await isAncestor(ctx, course.localPath, mergeHead, upstream)) ? 'upstream' : 'origin'
}

export async function getConflictState(ctx: AppContext, course: Course): Promise<ConflictState | null> {
  const cwd = course.localPath
  if (!isRepo(cwd)) return null
  // 终端里开始的变基 / 拣选 / 合并不归应用管：在应用里「完成合并」会把它提交并推送到作业库（见 courseRepoProblem）
  if (terminalOperation(cwd) || (await foreignMerge(ctx, course))) return null
  const stages = await unmergedStages(ctx, cwd)
  const unmerged = [...stages.keys()]
  const saved = courseState(ctx, course.id).conflict
  let kind: ConflictKind
  if (hasMergeHead(cwd)) kind = 'merge'
  else if (saved?.kind === 'stash' || unmerged.length) kind = 'stash'
  else {
    if (saved)
      updateCourseState(ctx, course.id, (s) => {
        delete s.conflict
        delete s.movedAside
      })
    return null
  }

  const side = sides(kind)
  const files: ConflictFile[] = []
  for (const path of new Set([...(saved?.files ?? []), ...unmerged])) {
    const abs = join(cwd, path)
    const st = stages.get(path)
    if (!st) {
      files.push({ path, binary: isBinaryFile(abs), mineExists: true, incomingExists: true, baseExists: true, resolved: true })
      continue
    }
    let binary = isBinaryFile(abs)
    for (const sha of Object.values(st)) if (!binary) binary = await isBinaryBlob(ctx, cwd, sha)
    files.push({ path, binary, mineExists: !!st[side.mine], incomingExists: !!st[side.incoming], baseExists: !!st[1], resolved: false })
  }
  return { courseId: course.id, kind, source: saved?.source ?? (await guessSource(ctx, course)), files }
}

async function requireConflict(ctx: AppContext, course: Course): Promise<ConflictState> {
  const state = await getConflictState(ctx, course)
  if (!state) throw new UserError('当前没有需要解决的冲突')
  return state
}

/** 只接受冲突列表里的路径（这些路径来自 git，不会越界） */
function requireFile(state: ConflictState, path: string): ConflictFile {
  const file = state.files.find((f) => f.path === path)
  if (!file) throw new UserError('这个文件不在冲突列表中')
  return file
}

export async function conflictVersions(
  ctx: AppContext,
  course: Course,
  path: string
): Promise<{ mine: FileContent | null; incoming: FileContent | null; working: FileContent | null }> {
  const cwd = course.localPath
  const state = await requireConflict(ctx, course)
  const file = requireFile(state, path)
  const abs = join(cwd, path)
  const working = isFile(abs) ? toContent(readFileSync(abs)) : null
  if (file.resolved) return { mine: null, incoming: null, working }

  const side = sides(state.kind)
  const show = async (stage: 2 | 3, exists: boolean): Promise<FileContent | null> => {
    if (!exists) return null
    const r = await ctx.git.runBuffer(['show', `:${stage}:${path}`], { cwd })
    return r.exitCode === 0 ? toContent(r.stdout) : null
  }
  return { mine: await show(side.mine, file.mineExists), incoming: await show(side.incoming, file.incomingExists), working }
}

/**
 * 选择保留"我的"或"传入的"版本；已解决的文件可以重新选择。
 * 选中的一方没有这个文件时按"删除"处理（git rm）；但共同祖先里也没有、只有我这边有时（我这边新增，或老师移动文件夹时
 * 被一起移过来的我的文件），传入的一方并没有删除它，选"传入的"也保留这个文件。
 */
export async function resolveConflict(ctx: AppContext, course: Course, path: string, choice: ConflictChoice): Promise<ConflictState> {
  return ctx.withCourseLock(course.id, () =>
    withWorktreeLock(ctx, course.id, async () => {
      const c = requireCourse(ctx, course.id)
      const cwd = c.localPath
      try {
        const state = await requireConflict(ctx, c)
        const file = requireFile(state, path)
        // 已解决（git add/rm 过）的文件：从 resolve-undo 记录恢复冲突阶段后再选
        if (file.resolved) await ctx.git.runOk(['update-index', '--unresolve', '--', path], { cwd })
        const stages = (await unmergedStages(ctx, cwd, [path])).get(path)
        if (!stages) throw new UserError('无法重新选择这个文件的版本')
        const side = sides(state.kind)
        const onlyMine = !stages[side.incoming] && !stages[1]
        const stage = choice === 'mine' || onlyMine ? side.mine : side.incoming
        if (stages[stage]) {
          await ctx.git.runOk(['checkout', stage === 2 ? '--ours' : '--theirs', '--', path], { cwd })
          await ctx.git.runOk(['add', '--', path], { cwd })
        } else await ctx.git.runOk(['rm', '-q', '--', path], { cwd })
        return await requireConflict(ctx, c)
      } finally {
        await emitCourseStatus(ctx, c.id)
      }
    })
  )
}

/** 用户手动编辑（去掉冲突标记）后标记为已解决 */
export async function markConflictResolved(ctx: AppContext, course: Course, path: string): Promise<ConflictState> {
  return ctx.withCourseLock(course.id, () =>
    withWorktreeLock(ctx, course.id, async () => {
      const c = requireCourse(ctx, course.id)
      const cwd = c.localPath
      try {
        requireFile(await requireConflict(ctx, c), path)
        const abs = join(cwd, path)
        if (isFile(abs)) {
          if (!isBinaryFile(abs) && /^(<<<<<<<|>>>>>>>) /m.test(readFileSync(abs, 'utf8')))
            throw new UserError('文件里还有冲突标记（<<<<<<< / >>>>>>>），请先编辑掉')
          await ctx.git.runOk(['add', '--', path], { cwd })
        } else await ctx.git.runOk(['rm', '-q', '--ignore-unmatch', '--', path], { cwd })
        return await requireConflict(ctx, c)
      } finally {
        await emitCourseStatus(ctx, c.id)
      }
    })
  )
}

/** 全部解决后完成：merge → 提交合并并恢复暂存（推送前合并远端作业库出的冲突再推送）；stash → 改动留作未提交修改并删除暂存 */
export async function completeConflict(ctx: AppContext, course: Course): Promise<SyncResult> {
  return ctx.withCourseLock(course.id, async () => {
    const c = requireCourse(ctx, course.id)
    try {
      const { result, source, refresh } = await withWorktreeLock(ctx, c.id, () => completeLocally(ctx, c))
      // 推送前合并远端作业库引起的冲突：用户点的是"提交并推送"，解决完接着推送（推送不在工作区锁内）；
      // 恢复暂存时又冲突的，解决那次冲突后再推送。刷新时合并作业库出的冲突不推送（用户没点推送）
      return source === 'origin' && !refresh && !result.conflict ? await pushMerged(ctx, c, result) : result
    } finally {
      await emitCourseStatus(ctx, c.id)
      ctx.emit({ type: 'assignments-changed' })
    }
  })
}

/** completeConflict 的本地部分（提交合并、恢复或删除暂存）。调用方须持有 course lock 与工作区锁。refresh：刷新时合并作业库出的冲突（见 mergeIncoming） */
async function completeLocally(ctx: AppContext, c: Course): Promise<{ result: SyncResult; source: 'upstream' | 'origin'; refresh: boolean }> {
  const cwd = c.localPath
  const ok: SyncResult = { courseId: c.id, ok: true, newCommits: 0 }
  const state = await requireConflict(ctx, c)
  const pending = state.files.filter((f) => !f.resolved).length
  if (pending) throw new UserError(`还有 ${pending} 个文件没有处理`)
  const refresh = !!courseState(ctx, c.id).conflict?.refresh

  if (state.kind === 'stash') {
    await ctx.git.runOk(['reset', '-q'], { cwd })
    const ref = await findAutostash(ctx, cwd)
    const notice = ref ? await dropAutostash(ctx, cwd, ref) : undefined
    updateCourseState(ctx, c.id, (s) => {
      delete s.stashPending
      delete s.stashSource
      delete s.conflict
    })
    return { result: notice ? { ...ok, notice } : ok, source: state.source, refresh }
  }

  // 提交前读：提交后 MERGE_HEAD 消失，别处的 getConflictState 会清掉这份记录
  const moved = courseState(ctx, c.id).movedAside ?? []
  const args = [...identityArgs(ctx), 'commit', '--no-edit']
  const r = await ctx.git.run(args, { cwd })
  if (r.exitCode !== 0) throw commitError(args, r)
  updateCourseState(ctx, c.id, (s) => {
    delete s.conflict
    delete s.movedAside
  })
  const restored = await restoreStash(ctx, c, state.source, refresh)
  // 合并前改名挪开的文件（冲突时已在 notice 里说明）：原位置空出来的改回原名
  await moveBack(cwd, moved)
  return { result: restored, source: state.source, refresh }
}

/** 合并的是远端作业库（推送被拒后）：完成后接着推送；推送失败写在 error 里（合并本身已完成） */
async function pushMerged(ctx: AppContext, c: Course, result: SyncResult): Promise<SyncResult> {
  const pushed = await pushWithRetry(ctx, c)
  const notice = [result.notice, pushed.notice].filter(Boolean).join('；')
  const withNotice = (r: SyncResult): SyncResult => (notice ? { ...r, notice } : r)
  if (pushed.conflict) return withNotice({ courseId: c.id, ok: false, newCommits: 0, conflict: pushed.conflict })
  if (!pushed.pushed && !result.error) return withNotice({ ...result, error: pushed.pushError ?? '推送失败', detail: pushed.pushErrorDetail })
  return withNotice(result)
}

/** 放弃这次合并（仅 merge），恢复自动暂存的修改，并把合并前改名挪开的文件改回原名 */
export async function abortConflict(ctx: AppContext, course: Course): Promise<SyncResult> {
  return ctx.withCourseLock(course.id, () =>
    withWorktreeLock(ctx, course.id, async () => {
      const c = requireCourse(ctx, course.id)
      try {
        const state = await requireConflict(ctx, c)
        if (state.kind !== 'merge') throw new UserError('这类冲突不能放弃，请为每个文件选择要保留的版本')
        // 放弃前读：放弃后 MERGE_HEAD 消失，别处的 getConflictState 会清掉这份记录
        const { movedAside: moved = [], conflict } = courseState(ctx, c.id)
        await ctx.git.runOk(['merge', '--abort'], { cwd: c.localPath })
        updateCourseState(ctx, c.id, (s) => {
          delete s.conflict
          delete s.movedAside
        })
        const restored = await restoreStash(ctx, c, state.source, conflict?.refresh)
        const left = await moveBack(c.localPath, moved)
        if (!left.length) return restored
        const notice = `这些文件的原位置已被占用，没能改回原名：${left.map(([a, b]) => `${b}（原名 ${a}）`).join('、')}`
        return { ...restored, notice: [restored.notice, notice].filter(Boolean).join('；') }
      } finally {
        await emitCourseStatus(ctx, c.id)
        ctx.emit({ type: 'assignments-changed' })
      }
    })
  )
}
