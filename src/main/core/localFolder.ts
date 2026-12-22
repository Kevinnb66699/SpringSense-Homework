// 课程的本地存放位置：选了一个文件夹后，判断是复用电脑上已有的仓库，还是下载到这里（以仓库名命名的子文件夹）。
// 只接受「这门课的仓库」或「可以放下载的位置」：不能把课程指到任意已有的普通文件夹（比如个人主目录），不能和别的课程重叠，也不能放进应用自己的数据文件夹。
import { accessSync, constants, existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { buildRepoUrl, sameRepoUrl } from '@shared/githubUrl'
import type { LocalFolderPlan, ParsedRepoUrl } from '@shared/types'
import type { AppContext } from './context'
import { UserError } from './errors'
import { currentBranch, hasMergeHead, isRepo, statusEntries, terminalOperation } from './repo'

/** git 配置里某个远端的原始地址（不套用 url.insteadOf）；没有返回 null */
export async function remoteUrl(ctx: AppContext, cwd: string, remote: string): Promise<string | null> {
  const r = await ctx.git.run(['config', '--get', `remote.${remote}.url`], { cwd })
  return r.exitCode === 0 ? r.stdout.trim() || null : null
}

/** 两个仓库链接是否指向同一个仓库（见 sameRepoUrl） */
export const sameRepo = sameRepoUrl

/** 真实路径（大小写不敏感的磁盘上也是磁盘上的写法）；还不存在的路径用最近一个存在的上级目录的真实路径拼上剩下的部分（macOS 的 /var 实际是 /private/var） */
function real(p: string): string {
  const abs = resolve(p)
  try {
    return realpathSync.native(abs)
  } catch {
    const parent = dirname(abs)
    return parent === abs ? abs : join(real(parent), basename(abs))
  }
}

/**
 * 课程要放在 target：「笔记」页的文件夹在它里面就报错，笔记不能和作业一起提交（反过来，把笔记文件夹选到仓库里面，在 notes.ts 的 setNotesFolder 里拦）。
 * 默认的笔记文件夹还没建出来就是还没用过，不算
 */
export function refuseNotesInside(ctx: AppContext, target: string): void {
  const notes = ctx.config.get().notesFolder ?? ctx.paths.notes
  if (existsSync(notes) && isInside(notes, target))
    throw new UserError('「笔记」页的文件夹在这个位置里面，笔记会和作业一起提交。请先在「笔记」页换一个文件夹，或者换一个位置')
}

/** p 是 root 本身或在 root 里面（按真实路径比较） */
export function isInside(p: string, root: string): boolean {
  const r = relative(real(root), real(p))
  // 名字以 .. 开头的子文件夹（如 ..notes）也在里面
  return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r))
}

/** a 和 b 是同一个文件夹（按真实路径比较：大小写、符号链接不同也算） */
export function sameDir(a: string, b: string): boolean {
  return real(a) === real(b)
}

/** a 和 b 是同一个目录，或一个在另一个里面 */
function overlaps(a: string, b: string): boolean {
  return isInside(a, b) || isInside(b, a)
}

function isDir(p: string): boolean {
  return !!statSync(p, { throwIfNoEntry: false })?.isDirectory()
}

/** 系统自己放进文件夹的东西（Finder 的 .DS_Store 等）：有它们也算空文件夹 */
export const OS_JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

/**
 * git status 里系统放进去的新文件（见 OS_JUNK，未跟踪的）：不算你的改动，提交面板里不列、课程卡片上不数它。
 * 以前提交过的这类文件改了、删了照常算：不然这些改动永远提交不了
 */
export const isOsJunk = (e: { path: string; status: string }): boolean => e.status === 'untracked' && OS_JUNK.has(e.path.slice(e.path.lastIndexOf('/') + 1))

export function isEmptyDir(p: string): boolean {
  return readdirSync(p).every((n) => OS_JUNK.has(n))
}

/** 没有权限读的文件夹：给中文说明，而不是 EACCES */
function requireReadable(p: string): void {
  try {
    accessSync(p, constants.R_OK | constants.X_OK)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') throw new UserError(`没有权限读取这个文件夹：${p}，请换一个文件夹或检查它的权限`)
    throw err
  }
}

/** git 能不能在这个仓库里操作（移动硬盘、别的账号建的文件夹会被 git 当成「不属于当前用户」而拒绝，见 explainGitError） */
async function requireUsableRepo(ctx: AppContext, cwd: string): Promise<void> {
  await ctx.git.runOk(['rev-parse', '--git-dir'], { cwd })
}

/** 大小写不敏感的磁盘上，按磁盘上的写法拼最后一级（链接里仓库名的大小写可能和文件夹不一样） */
function diskCase(p: string): string {
  const name = basename(p)
  const names = readdirSync(dirname(p))
  if (names.includes(name)) return p
  const found = names.find((n) => n.toLowerCase() === name.toLowerCase())
  return found ? join(dirname(p), found) : p
}

/** 仓库的 origin 是不是这个作业库（SSH 的主机别名也认，见 sameRepoUrl） */
function originMatches(origin: string | null, parsed: ParsedRepoUrl): boolean {
  // 按 SSH 写法比：课程链接本身用的是主机别名（git@github-school:…）时也认得出
  return sameRepo(origin, buildRepoUrl(parsed, 'ssh'))
}

/** 选的文件夹在某个 git 仓库的工作区里面（但不是仓库的根）时，返回那个仓库的根（尽量按选的路径的写法） */
export async function enclosingRepo(ctx: AppContext, dir: string): Promise<string | null> {
  const r = await ctx.git.run(['rev-parse', '--show-cdup'], { cwd: dir })
  const up = r.exitCode === 0 ? r.stdout.trim() : ''
  if (!up) return null
  // git 按真实路径算 ../：中间隔着符号链接（替身）时，按选的路径往上走会走到别处
  const top = resolve(dir, up)
  const realTop = resolve(real(dir), up)
  return sameDir(top, realTop) ? top : realTop
}

/**
 * 选了 folder 之后这门课放在哪里：
 * - folder 本身是这门课的仓库，或在这门课的仓库里面 → 复用那个仓库；
 * - folder 还不存在、或是空文件夹，而且名字就是仓库名（界面上显示的下载位置原样传回来）→ 下载到 folder；
 * - 否则看 folder/<仓库名>：是这门课的仓库 → 复用；不存在或是空文件夹 → 下载到这里；是别的东西 → 报错。
 * 对返回的 localPath 再算一次，结果不变。exceptCourseId：改已有课程的位置时，不和它自己比较是否重叠。
 * countDirty 为 false 时不跑 git status，dirtyFiles 记为 0：从上级文件夹往下找到的仓库你还没选（可能是解压出来的别人的仓库），
 * 它 .git/config 里的过滤器（filter.*.clean）在 git status 时会运行；未提交的修改数只是显示给你看的
 */
export async function planLocalFolder(
  ctx: AppContext,
  parsed: ParsedRepoUrl,
  folder: string,
  exceptCourseId?: string,
  opts: { countDirty?: boolean } = {}
): Promise<LocalFolderPlan> {
  if (!folder || !isAbsolute(folder)) throw new UserError('请选择一个文件夹')
  const dir = resolve(folder)
  // .git 文件夹里面不是工作区（git 在这里也认不出外面的仓库）
  if (dir.split(sep).includes('.git')) throw new UserError('不能选 .git 文件夹或它里面的文件夹，请选它外面的仓库文件夹')
  const slug = `${parsed.owner}/${parsed.repo}`
  const namedAfterRepo = basename(dir).toLowerCase() === parsed.repo.toLowerCase()

  if (isDir(dir)) requireReadable(dir)
  let target: string
  if (!existsSync(dir)) {
    if (!namedAfterRepo || !isDir(dirname(dir))) throw new UserError(`找不到这个文件夹：${dir}`)
    target = dir
  } else if (!isDir(dir)) {
    throw new UserError(`找不到这个文件夹：${dir}`)
  } else if (isRepo(dir)) {
    await requireUsableRepo(ctx, dir)
    const origin = await remoteUrl(ctx, dir, 'origin')
    if (!originMatches(origin, parsed))
      throw new UserError(
        origin ? `这个文件夹是另一个仓库（origin 是 ${origin}），不是 ${slug}` : `这个文件夹里的仓库没有 origin 远端，认不出是不是 ${slug}`
      )
    target = dir
  } else {
    const top = await enclosingRepo(ctx, dir)
    if (top && originMatches(await remoteUrl(ctx, top, 'origin'), parsed)) target = top
    else if (namedAfterRepo && isEmptyDir(dir)) target = dir
    else {
      target = join(dir, parsed.repo)
      if (existsSync(target)) {
        target = diskCase(target)
        if (isDir(target)) requireReadable(target)
        if (isRepo(target)) {
          await requireUsableRepo(ctx, target)
          const origin = await remoteUrl(ctx, target, 'origin')
          if (!originMatches(origin, parsed)) throw new UserError(`${target} 是另一个仓库（origin 是 ${origin ?? '没有'}），不能放 ${slug}`)
        } else if (!isDir(target) || !isEmptyDir(target)) {
          throw new UserError(`${target} 已经存在，而且不是 ${slug} 的仓库。请换一个文件夹`)
        }
      }
    }
  }

  // 应用自己的数据文件夹（热更新、缓存等）会被应用清理掉；只有自带的课程文件夹可以用
  if (isInside(target, ctx.paths.userData) && !isInside(target, ctx.paths.repos))
    throw new UserError('这是应用自己的数据文件夹，里面的东西可能会被应用清理掉。请换一个文件夹')
  refuseNotesInside(ctx, target)
  for (const c of ctx.config.get().courses) {
    if (c.id === exceptCourseId) continue
    if (overlaps(target, c.localPath)) throw new UserError(`这个位置和课程「${c.name}」的文件夹重叠了（${c.localPath}），请换一个`)
  }

  if (!isRepo(target)) {
    // 下载时会把 clone 改名到这个位置，符号链接（替身）放不了
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new UserError(`${target} 是一个符号链接（替身），不能下载到这里。请选它指向的文件夹，或换一个位置`)
    return { localPath: target, mode: 'clone', branch: null, dirtyFiles: 0, upstreamUrl: null, originUrl: null }
  }

  // worktree / 子模块的 .git 是一个文件：合并状态等都在别处，应用认不全
  if (!lstatSync(join(target, '.git')).isDirectory())
    throw new UserError('这个文件夹是 git worktree 或子模块（.git 是一个文件），暂时不支持。请选择这个仓库的主文件夹')
  const op = terminalOperation(target) ?? (hasMergeHead(target) ? '合并' : null)
  if (op) throw new UserError(`这个仓库正在${op}，请先在终端里完成或取消后再选`)
  const branch = await currentBranch(ctx, target)
  if (!branch) throw new UserError('这个仓库现在不在任何分支上（分离的 HEAD），请先在终端里切换到一个分支')
  return {
    localPath: target,
    mode: 'reuse',
    branch,
    dirtyFiles: opts.countDirty === false ? 0 : (await statusEntries(ctx, target)).filter((e) => !isOsJunk(e)).length,
    upstreamUrl: await remoteUrl(ctx, target, 'upstream'),
    originUrl: await remoteUrl(ctx, target, 'origin')
  }
}

/**
 * 复用的仓库里已有的 upstream 和要用的课程库不一样时（指向别的仓库），没有确认就报错：不能悄悄改别人自己的仓库设置。
 * 返回课程最终用的课程库链接：仓库里已有、而且是同一个课程库时用它原来的地址（不改远端）。
 */
export function resolveReusedUpstream(existing: string | null, wanted: string | null, replace: boolean): string | null {
  if (!existing) return wanted
  if (!wanted || wanted === existing || sameRepo(existing, wanted)) return existing
  if (!replace)
    throw new UserError(`你的仓库里 upstream 指向 ${existing}，和填写的课程库 ${wanted} 不同。确认要改的话，勾选「把我仓库的 upstream 改成这个课程库」`)
  return wanted
}
