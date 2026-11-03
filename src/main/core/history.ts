// 提交历史、撤回自己的提交、文件级版本查看/恢复、丢弃未提交改动。
import { existsSync, lstatSync, statSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CommitInfo, Course, FileContent, FileGitStatus, SubmitResult } from '@shared/types'
import { withWorktreeLock, type AppContext } from './context'
import { GitError, UserError } from './errors'
import { isMe, whoAmI } from './feedback'
import { existsNoFollow, isBinary, normalizeRepoPath, notifyRepoChanged, requireRepoCourse, resolveEntryInRepo, resolveInRepo } from './files'
import { identityArgs, isAncestor, revParse, statusEntries, unmergedPaths } from './repo'
import { commitWithIdentity, hasConflict, pushWithRetry, requireRepoState } from './submit'

const MAX_DATA_SIZE = 10 * 1024 * 1024

function isFile(abs: string): boolean {
  try {
    return statSync(abs).isFile()
  } catch {
    return false
  }
}

/** 普通文件（符号链接不算，不跟进去） */
function isRegularFile(abs: string): boolean {
  try {
    return lstatSync(abs).isFile()
  } catch {
    return false
  }
}

function timestamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 即将被覆盖/丢弃的未提交内容先复制到 <userData>/backups/<courseId>/<YYYYMMDD-HHmmss>/<path>（它们不在任何版本里） */
async function backupFiles(ctx: AppContext, course: Course, rels: string[]): Promise<void> {
  if (!rels.length) return
  const base = join(ctx.paths.userData, 'backups', course.id, timestamp(ctx.now()))
  let dir = base
  for (let i = 2; existsSync(dir); i++) dir = `${base}-${i}`
  for (const rel of rels) {
    const dest = join(dir, rel)
    await fsp.mkdir(dirname(dest), { recursive: true })
    await fsp.copyFile(join(course.localPath, rel), dest)
  }
}

function nameStatus(code: string): FileGitStatus {
  switch (code[0]) {
    case 'A':
    case 'C':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'U':
      return 'conflicted'
    default:
      return 'modified'
  }
}

/** 存在的 upstream/<upstreamBranch> 引用名；没有课程库或尚未 fetch 时为 null */
async function upstreamRef(ctx: AppContext, course: Course): Promise<string | null> {
  if (!course.upstreamUrl) return null
  const ref = `upstream/${course.upstreamBranch}`
  return (await revParse(ctx, course.localPath, ref)) ? ref : null
}

async function revList(ctx: AppContext, cwd: string, args: string[]): Promise<Set<string>> {
  return new Set((await ctx.git.runOk(['rev-list', ...args], { cwd })).split('\n').filter(Boolean))
}

async function resolveCommit(ctx: AppContext, cwd: string, sha: string): Promise<string> {
  const full = typeof sha === 'string' && /^[0-9a-f]{4,64}$/i.test(sha) ? await revParse(ctx, cwd, sha) : null
  if (!full) throw new UserError('找不到这个版本')
  return full
}

export async function log(ctx: AppContext, courseId: string, opts: { dir?: string; path?: string; limit?: number }): Promise<CommitInfo[]> {
  const course = requireRepoCourse(ctx, courseId)
  const cwd = course.localPath
  if (!(await revParse(ctx, cwd, 'HEAD'))) return []
  const spec = opts.path ? normalizeRepoPath(opts.path) : opts.dir ? normalizeRepoPath(opts.dir, true) : ''
  const args = ['log', '-z', '-n', String(opts.limit ?? 50), '--format=%x1e%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%cI%x1f%P', '--name-status']
  if (opts.path) args.push('--follow')
  args.push('HEAD')
  if (spec) args.push('--', spec)
  const out = await ctx.git.runOk(args, { cwd })

  const up = await upstreamRef(ctx, course)
  const notInUpstream = up ? await revList(ctx, cwd, ['HEAD', '--not', up]) : null
  const origin = `origin/${course.branch}`
  const unpushed = (await revParse(ctx, cwd, origin)) ? await revList(ctx, cwd, ['HEAD', '--not', origin]) : null
  const me = await whoAmI(ctx, course)

  return out
    .split('\x1e')
    .slice(1)
    .map((rec) => {
      const end = rec.indexOf('\0')
      const [sha, shortSha, subject, body, authorName, authorEmail, date, parents] = (end < 0 ? rec : rec.slice(0, end)).split('\x1f')
      const tokens = end < 0 ? [] : rec.slice(end + 1).replace(/^\n/, '').split('\0')
      const files: CommitInfo['files'] = []
      for (let i = 0; i < tokens.length; i++) {
        const code = tokens[i]
        if (!code) continue
        // 重命名/复制：<code>\0<旧路径>\0<新路径>
        if (code[0] === 'R' || code[0] === 'C') i++
        files.push({ path: tokens[++i], status: nameStatus(code) })
      }
      const pushed = unpushed ? !unpushed.has(sha) : false
      return {
        sha,
        shortSha,
        subject,
        body: body.trim(),
        authorName,
        authorEmail,
        date,
        isMerge: parents.trim().split(' ').filter(Boolean).length > 1,
        // 已经在作业库上、作者不是你的提交（老师推上来、刷新时合并进来的评语、批注）也不是你的
        isMine: (notInUpstream ? notInUpstream.has(sha) : true) && (!pushed || isMe(me, authorName, authorEmail)),
        pushed,
        files
      }
    })
}

/** 从 "would be overwritten" 报错里取出文件列表（git 用 tab 缩进列出） */
function overwrittenFiles(output: string): string[] {
  return output
    .split('\n')
    .filter((l) => l.startsWith('\t'))
    .map((l) => l.trim())
}

/** git revert 一个"我的"非合并提交（生成反向提交），然后推送 */
export async function revertCommit(ctx: AppContext, courseId: string, sha: string): Promise<SubmitResult> {
  return ctx.withCourseLock(courseId, async () => {
    const course = requireRepoCourse(ctx, courseId)
    const cwd = course.localPath
    try {
      const commit = await withWorktreeLock(ctx, courseId, async () => {
        await requireRepoState(ctx, course)
        if (await hasConflict(ctx, course)) throw new UserError('请先解决冲突再撤回提交')
        const full = await resolveCommit(ctx, cwd, sha)
        const [parents, authorName, authorEmail, ...rest] = (await ctx.git.runOk(['log', '-1', '--format=%P%x1f%an%x1f%ae%x1f%s', full], { cwd })).trim().split('\x1f')
        const subject = rest.join('\x1f')
        const up = await upstreamRef(ctx, course)
        const origin = `origin/${course.branch}`
        // 作业库上别人（老师）推上来的提交也不是你的：撤回它会把老师的评语、批注从作业库里删掉
        const theirs = !!(await revParse(ctx, cwd, origin)) && (await isAncestor(ctx, cwd, full, origin)) && !isMe(await whoAmI(ctx, course), authorName, authorEmail)
        const mine = (await isAncestor(ctx, cwd, full, 'HEAD')) && !(up && (await isAncestor(ctx, cwd, full, up))) && !theirs
        if (!mine || parents.split(' ').filter(Boolean).length > 1) throw new UserError('只能撤回你自己的提交')

        // revert --no-commit 会把索引里已暂存的内容一起带进提交，先要求索引干净
        const staged = (await ctx.git.runOk(['diff', '--cached', '--name-only', '-z'], { cwd })).split('\0').filter(Boolean)
        if (staged.length) throw new UserError(`撤回前请先提交或丢弃这些文件里的改动：${staged.join('、')}`)

        const r = await ctx.git.run([...identityArgs(ctx), 'revert', '--no-commit', full], { cwd })
        if (r.exitCode !== 0) {
          const out = `${r.stderr}${r.stdout}`
          if (existsSync(join(cwd, '.git', 'REVERT_HEAD')) || (await unmergedPaths(ctx, cwd)).length) {
            await ctx.git.run(['revert', '--abort'], { cwd })
            throw new UserError('这次提交之后相关文件又被改过，无法自动撤回。可以在文件的「版本历史」里手动恢复。', out)
          }
          if (/would be overwritten/i.test(out)) {
            const files = overwrittenFiles(out)
            const list = files.length ? files : (await statusEntries(ctx, cwd)).map((e) => e.path)
            throw new UserError(`撤回前请先提交或丢弃这些文件里的改动：${list.join('、')}`, out)
          }
          throw new GitError(['revert', '--no-commit', full], r.exitCode, out)
        }
        if ((await ctx.git.run(['diff', '--cached', '--quiet'], { cwd })).exitCode === 0) {
          await ctx.git.run(['revert', '--abort'], { cwd })
          throw new UserError('这次提交的改动已经被撤回过了，无需再撤回')
        }
        try {
          await commitWithIdentity(ctx, cwd, ['-m', `撤回提交：${subject}`, '-m', `This reverts commit ${full}.`])
        } catch (err) {
          await ctx.git.run(['revert', '--abort'], { cwd })
          throw err
        }
        return (await ctx.git.runOk(['rev-parse', 'HEAD'], { cwd })).trim()
      })
      // 推送不在工作区锁内：推送期间照常保存文件
      return { ...(await pushWithRetry(ctx, course)), committed: true, commit }
    } finally {
      await notifyRepoChanged(ctx, course.id)
    }
  })
}

async function showBlob(ctx: AppContext, course: Course, sha: string, path: string): Promise<Buffer> {
  const rel = normalizeRepoPath(path)
  const full = await resolveCommit(ctx, course.localPath, sha)
  const r = await ctx.git.runBuffer(['show', `${full}:${rel}`], { cwd: course.localPath })
  if (r.exitCode !== 0) throw new UserError('该版本中没有这个文件', r.stderr)
  return r.stdout
}

export async function fileAt(ctx: AppContext, courseId: string, sha: string, path: string): Promise<FileContent> {
  const buf = await showBlob(ctx, requireRepoCourse(ctx, courseId), sha, path)
  if (!isBinary(buf)) return { kind: 'text', content: buf.toString('utf8') }
  // 复制一份：Buffer 可能共享 Node 的内存池，经 IPC 序列化时会把整块底层内存一起发出去
  return buf.length <= MAX_DATA_SIZE ? { kind: 'binary', size: buf.length, data: new Uint8Array(buf) } : { kind: 'binary', size: buf.length }
}

/**
 * 把文件恢复成某个版本的内容，作为未提交改动留在工作区（不动暂存区）。
 * path = 该版本中的路径（改名前的旧路径取自 log 的 CommitInfo.files），写到 targetPath（默认同 path）；
 * targetPath 有未提交的改动时先备份到 backups/。
 */
export async function restoreFile(ctx: AppContext, courseId: string, sha: string, path: string, targetPath = path): Promise<void> {
  return ctx.withCourseLock(courseId, () =>
    withWorktreeLock(ctx, courseId, async () => {
      const course = requireRepoCourse(ctx, courseId)
      const buf = await showBlob(ctx, course, sha, path)
      const target = normalizeRepoPath(targetPath)
      const abs = resolveInRepo(course, target)
      if (isFile(abs) && (await statusEntries(ctx, course.localPath, [target])).some((e) => e.path === target)) await backupFiles(ctx, course, [target])
      await fsp.mkdir(dirname(abs), { recursive: true })
      await fsp.writeFile(abs, buf)
      await notifyRepoChanged(ctx, course.id)
    })
  )
}

/** 丢弃未提交改动：已跟踪文件恢复到 HEAD，HEAD 中没有的文件移到废纸篓 */
export async function discard(ctx: AppContext, courseId: string, paths: string[]): Promise<void> {
  return ctx.withCourseLock(courseId, () =>
    withWorktreeLock(ctx, courseId, async () => {
      const course = requireRepoCourse(ctx, courseId)
      const cwd = course.localPath
      try {
        if (await hasConflict(ctx, course)) throw new UserError('请先解决冲突')
        const rels = [...new Set(paths.map((p) => normalizeRepoPath(p)))]
        if (!rels.length) return
        // 移走的是条目本身：指到仓库外或悬空的符号链接也可以丢弃
        const trashIfExists = async (rel: string): Promise<void> => {
          const abs = resolveEntryInRepo(course, rel)
          if (existsNoFollow(abs)) await ctx.shell.trash(abs)
        }
        // 取全仓库状态再筛选：带路径过滤时 git 无法把重命名的两端配对
        const hit = (p: string): boolean => rels.some((r) => p === r || p.startsWith(r + '/'))
        const entries = (await statusEntries(ctx, cwd)).filter((e) => hit(e.path) || (e.oldPath !== undefined && hit(e.oldPath)))
        const restore: string[] = []
        for (const e of entries) {
          if (e.x === '?') await trashIfExists(e.path)
          else if (e.x === 'A' || e.x === 'C') {
            // 暂存的新文件（不在 HEAD）：先移出索引，再把文件移到废纸篓
            await ctx.git.runOk(['rm', '--cached', '-f', '-q', '--', e.path], { cwd })
            await trashIfExists(e.path)
          } else if (e.x === 'R' && e.oldPath) {
            await ctx.git.runOk(['rm', '--cached', '-f', '-q', '--', e.path], { cwd })
            await trashIfExists(e.path)
            restore.push(e.oldPath)
          } else restore.push(e.path)
        }
        // 恢复成 HEAD 的文件先备份（移到废纸篓的文件本身可以找回）；符号链接不跟进去读
        await backupFiles(ctx, course, restore.filter((p) => isRegularFile(join(cwd, p))))
        if (restore.length) await ctx.git.runOk(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...restore], { cwd })
      } finally {
        await notifyRepoChanged(ctx, course.id)
      }
    })
  )
}
