// 课程（作业库 fork + 课程库 upstream）的添加、clone、状态、修改与移除
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, type Dirent } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { buildRepoUrl, courseIdOf, parseRepoUrl } from '@shared/githubUrl'
import type { AddCourseInput, Course, CourseInspectResult, CourseStatus, FolderScan, FolderScanItem, LocalFolderPlan, ParsedRepoUrl } from '@shared/types'
import type { CourseRuntimeState } from './config'
import { getConflictState } from './conflicts'
import { courseDeadlineRule } from './courseDeadlines'
import {
  getBusy,
  getGithubToken,
  githubTokenUnreadable,
  reposRoot,
  requireCourse,
  setBusy,
  withWorktreeLock,
  type AppContext,
  type BusyHandle,
  type BusyInfo
} from './context'
import { errorDetail, UserError } from './errors'
import { checkFeedback } from './feedback'
import { getRepo, NETWORK_UNREACHABLE, TOKEN_INVALID } from './githubApi'
import { enclosingRepo, isEmptyDir, isInside, isOsJunk, OS_JUNK, planLocalFolder, refuseNotesInside, remoteUrl, resolveReusedUpstream, sameDir, sameRepo } from './localFolder'
import { countCommits, countMyUnpushed, courseRepoProblem, currentBranch, isRepo, ownEntries, statusEntries } from './repo'
import { systemGitHasConfig } from './settings'
import { findAutostash, mergeIncoming, mergeWouldDisturb, withFetchLock } from './sync'

/** Windows 上杀毒软件/索引服务会短暂占用刚写完的文件夹，改名偶尔 EPERM/EBUSY：重试几次 */
function renameWithRetry(from: string, to: string): void {
  for (let i = 0; ; i++) {
    try {
      renameSync(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (i >= 4 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * (i + 1))
    }
  }
}

const BAD_ORIGIN_URL = '无法识别的仓库链接，请粘贴 GitHub 上作业库的 https 或 ssh 链接'
const BAD_UPSTREAM_URL = '无法识别的课程库链接，请粘贴 GitHub 上课程库的 https 或 ssh 链接'

export function courseState(ctx: AppContext, courseId: string): CourseRuntimeState {
  return ctx.config.get().courseState[courseId] ?? {}
}

/** 修改课程的运行状态；课程已被移除时忽略 */
export function updateCourseState(ctx: AppContext, courseId: string, mutate: (s: CourseRuntimeState) => void): void {
  ctx.config.update((c) => {
    if (!c.courses.some((x) => x.id === courseId)) return
    const s = c.courseState[courseId] ?? {}
    mutate(s)
    c.courseState[courseId] = s
  })
}

/** 已添加的同一个作业库（GitHub 的 owner / repo 不分大小写，只是大小写不同的链接也是同一个仓库、同一个文件夹） */
function addedCourse(ctx: AppContext, p: Pick<ParsedRepoUrl, 'owner' | 'repo'>): Course | undefined {
  const id = courseIdOf(p).toLowerCase()
  return ctx.config.get().courses.find((c) => c.id.toLowerCase() === id)
}

/** 已有课程的作业库（找文件夹里的仓库用）：主机按它自己的链接 */
function courseRepo(c: Course): ParsedRepoUrl {
  return { host: parseRepoUrl(c.originUrl)?.host ?? 'github.com', owner: c.owner, repo: c.repo, protocol: c.protocol }
}

/**
 * 课程文件夹不见了能不能重新下载：放在应用自带位置里的可以；你选的位置、你自己的仓库可能是被移动了，或者在没插上的移动硬盘上，不行。
 * 第一次下载还没完成（中途退出了应用）的也可以，只要上级文件夹还在（不会在没插上的移动硬盘的位置上建文件夹）。
 */
export function canReclone(ctx: AppContext, course: Course): boolean {
  if (course.reused) return false
  return isInside(course.localPath, ctx.paths.repos) || (!!courseState(ctx, course.id).pendingClone && existsSync(dirname(course.localPath)))
}

export const missingFolder = (path: string): string =>
  `找不到这门课的文件夹：${path}。如果移动过它，请在「编辑」里点「换成已有文件夹…」重新选择；如果删掉了，可以移除这门课后重新添加`

/** 空串 → null；否则必须是可识别的仓库链接，返回标准形式 */
function normalizeRepoUrl(url: string | null | undefined, error: string): string | null {
  const s = url?.trim()
  if (!s) return null
  const p = parseRepoUrl(s)
  if (!p) throw new UserError(error)
  return buildRepoUrl(p, p.protocol)
}

/**
 * 解析链接 + 调 GitHub API 判断是否 fork、找到课程库（同协议）、默认分支。
 * GitHub 给不出明确答案时（没有可用的 Token——API 看不到私有仓库；限流；网络问题），guess 为 true 时
 * 改用 git 直接读老师组织下的同名课程库（SSH 链接就走 SSH 密钥，不需要 Token，也不受接口限流影响；见 guessUpstream）。
 */
export async function inspectCourseUrl(ctx: AppContext, originUrl: string, opts: { guess?: boolean } = {}): Promise<CourseInspectResult> {
  const parsed = parseRepoUrl(originUrl)
  if (!parsed) throw new UserError(BAD_ORIGIN_URL)
  const result: CourseInspectResult = {
    parsed,
    normalizedUrl: buildRepoUrl(parsed, parsed.protocol),
    exists: null,
    isFork: null,
    upstreamUrl: null,
    upstreamBranch: null,
    defaultBranch: null,
    alreadyAdded: !!addedCourse(ctx, parsed),
    upstreamFrom: null
  }
  if (parsed.host !== 'github.com') return { ...result, warning: '不是 GitHub 仓库，无法自动识别课程库，请手动填写课程库链接' }
  const token = getGithubToken(ctx)
  const ssh = parsed.protocol === 'ssh'
  const noToken = githubTokenUnreadable(ctx)
    ? '之前保存的 GitHub Token 读不出来了（常见原因是安装了新版本，系统不再允许读取旧版本加密的数据），请到设置里重新导入。现在无法确认这个仓库是从哪个课程库 fork 来的，请手动填写课程库链接'
    : '没有连接 GitHub Token，无法确认这个仓库是从哪个课程库 fork 来的（可能是私有仓库，也可能链接有误）。请检查链接，并手动填写课程库链接'
  // GitHub 明确回答了就以它为准，不再猜：是 / 不是 fork；HTTPS 链接带 Token 也找不到或 Token 失效（下载时用的就是这个 Token）。
  // SSH 链接下载走 SSH 密钥，Token 看不到或已失效不说明什么，照样用 SSH 读课程库
  let answered = false
  // Token 失效的提示即使猜中了课程库也要留着（要去设置里换 Token）
  let keepWarning = false
  try {
    const repo = await getRepo(ctx, parsed.owner, parsed.repo)
    if (!repo) {
      // 没有 Token 时 GitHub API 看不到私有仓库，404 不代表仓库不存在
      answered = !!token && !ssh
      result.exists = answered ? false : null
      result.warning = token ? '找不到这个仓库：链接可能有误，或 GitHub Token 没有访问权限' : noToken
    } else {
      answered = true
      result.exists = true
      result.defaultBranch = repo.defaultBranch
      if (repo.fork && repo.parent) {
        result.isFork = true
        result.upstreamUrl = buildRepoUrl({ host: parsed.host, owner: repo.parent.owner, repo: repo.parent.repo }, parsed.protocol)
        result.upstreamBranch = repo.parent.defaultBranch
        result.upstreamFrom = 'fork'
      } else {
        result.isFork = false
        result.warning = '这个仓库不是 fork，请手动填写课程库链接'
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message === TOKEN_INVALID) {
      answered = !ssh
      keepWarning = true
    }
    // 没有可用的 Token 时，限流等接口错误不是重点：说明缺 Token 就行；连不上网照实说
    result.warning = token || message === NETWORK_UNREACHABLE ? message : noToken
  }
  if (!result.upstreamUrl && opts.guess !== false && !answered) {
    const guess = await guessUpstream(ctx, parsed)
    if (guess) {
      result.upstreamUrl = guess.url
      result.upstreamBranch = guess.branch
      result.upstreamFrom = 'same-name'
      if (!keepWarning) delete result.warning
    }
  }
  return result
}

/**
 * 要试的老师组织：已添加课程的课程库所在的组织（按出现次数排序，最多 3 个），再加上默认的老师组织（ctx.teacherOrgs，一定会试，第一门课也能识别）；
 * 不含任何作业库的 owner（自己或同学的账号）
 */
function teacherOwners(ctx: AppContext, parsed: ParsedRepoUrl): string[] {
  const courses = ctx.config.get().courses
  const students = new Set([parsed.owner, ...courses.map((c) => c.owner)].map((o) => o.toLowerCase()))
  const count = new Map<string, number>()
  for (const c of courses) {
    const up = c.upstreamUrl ? parseRepoUrl(c.upstreamUrl) : null
    if (!up || up.host !== parsed.host || students.has(up.owner.toLowerCase())) continue
    count.set(up.owner, (count.get(up.owner) ?? 0) + 1)
  }
  const owners = [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([owner]) => owner)
    .slice(0, 3)
  const seen = new Set(owners.map((o) => o.toLowerCase()))
  if (parsed.host === 'github.com')
    for (const org of ctx.teacherOrgs) if (!seen.has(org.toLowerCase()) && !students.has(org.toLowerCase())) owners.push(org)
  return owners
}

/**
 * GitHub 接口认不出 fork 来源时：用 git ls-remote 直接读老师组织（见 teacherOwners）下的同名仓库，
 * 能读到就用它（和下载时一样连接：SSH 链接走 SSH 密钥，HTTPS 链接走 Token）。
 * 猜中的只是"能访问的同名仓库"，合并前还要确认和作业库有共同历史（见 verifySameNameUpstream）。
 */
async function guessUpstream(ctx: AppContext, parsed: ParsedRepoUrl): Promise<{ url: string; branch: string | null } | null> {
  const owners = teacherOwners(ctx, parsed)
  if (!owners.length) return null
  mkdirSync(ctx.paths.userData, { recursive: true })
  for (const owner of owners) {
    const url = buildRepoUrl({ host: parsed.host, owner, repo: parsed.repo }, parsed.protocol)
    const r = await ctx.git.run(['ls-remote', '--symref', url, 'HEAD'], { cwd: ctx.paths.userData, network: true }).catch(() => null)
    if (r?.exitCode === 0) return { url, branch: /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(r.stdout)?.[1] ?? null }
  }
  return null
}

async function sameOrigin(ctx: AppContext, cwd: string, parsed: ParsedRepoUrl): Promise<boolean> {
  // 读配置里的原始 URL（get-url 会套用 url.insteadOf 改写）
  const r = await ctx.git.run(['config', '--get', 'remote.origin.url'], { cwd })
  const p = r.exitCode === 0 ? parseRepoUrl(r.stdout.trim()) : null
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
  return !!p && p.host === parsed.host && same(p.owner, parsed.owner) && same(p.repo, parsed.repo)
}

/**
 * 校验 GitHub 链接、生成 Course、写入配置、clone（见 cloneCourse），返回 Course。
 * upstreamFrom：界面上确认过的自动识别结果的来源（课程库链接照传）；upstreamUrl 为 null 时只按 fork 来源识别，不再猜同名仓库。
 */
export async function addCourse(ctx: AppContext, input: AddCourseInput): Promise<Course> {
  const parsed = parseRepoUrl(input.originUrl)
  if (!parsed) throw new UserError(BAD_ORIGIN_URL)
  let upstreamUrl = normalizeRepoUrl(input.upstreamUrl, BAD_UPSTREAM_URL)
  const id = courseIdOf(parsed)
  if (addedCourse(ctx, parsed)) throw new UserError('这门课已经添加过了')
  // 自己选的位置：复用电脑上已有的仓库，或下载到选的文件夹里
  const plan = input.localPath ? await planLocalFolder(ctx, parsed, input.localPath) : null
  const reused = plan?.mode === 'reuse'

  let upstreamSource: Course['upstreamSource'] = !upstreamUrl
    ? null
    : input.upstreamFrom === 'fork'
      ? 'auto'
      : input.upstreamFrom === 'same-name'
        ? 'same-name'
        : 'manual'
  // 分支为空串表示未知，clone 后探测
  let branch = ''
  let upstreamBranch = ''
  if (!upstreamUrl && reused && plan.upstreamUrl) {
    // 没填课程库：用你仓库里已有的 upstream，不再自动识别
    upstreamUrl = plan.upstreamUrl
    upstreamSource = 'manual'
  } else if (!upstreamUrl) {
    const info = await inspectCourseUrl(ctx, input.originUrl, { guess: false })
    branch = info.defaultBranch ?? ''
    if (info.upstreamUrl) {
      upstreamUrl = info.upstreamUrl
      upstreamSource = 'auto'
      upstreamBranch = info.upstreamBranch ?? ''
    }
  }
  if (reused) {
    const keep = resolveReusedUpstream(plan.upstreamUrl, upstreamUrl, !!input.replaceUpstream)
    if (keep !== upstreamUrl) {
      // 同一个课程库：用仓库里原来的写法（不改远端）
      upstreamUrl = keep
      upstreamBranch = ''
    }
    // 仓库里原来就有的 upstream 是你自己设的，不是猜的同名课程库（核对不通过时也不能删掉它）
    if (keep && keep === plan.upstreamUrl && upstreamSource === 'same-name') upstreamSource = 'manual'
  }
  // 复用的仓库按它自己 origin 的协议连接（不改它的 origin）
  const protocol = (reused && plan.originUrl && parseRepoUrl(plan.originUrl)?.protocol) || parsed.protocol
  const course: Course = {
    id,
    name: input.name?.trim() || parsed.repo,
    originUrl: buildRepoUrl(parsed, protocol),
    protocol,
    owner: parsed.owner,
    repo: parsed.repo,
    upstreamUrl,
    upstreamSource,
    branch: (reused ? plan.branch : branch) || 'main',
    upstreamBranch,
    localPath: plan?.localPath ?? join(reposRoot(ctx), id),
    addedAt: ctx.now().toISOString(),
    ...(reused ? { reused: true } : {})
  }

  // lstat：符号链接（替身）也算已经有了，失败时不会把它删掉
  const existed = !!lstatSync(course.localPath, { throwIfNoEntry: false })
  const wasRepo = existed && isRepo(course.localPath)
  // 默认位置已经有这个文件夹时必须是这门课的仓库（自己选的位置在 planLocalFolder 里查过，空文件夹也可以）
  if (!plan && existed && !(isRepo(course.localPath) && (await sameOrigin(ctx, course.localPath, parsed))))
    throw new UserError(`本地目录已存在且不是这门课的仓库：${course.localPath}`)
  if (!plan) refuseNotesInside(ctx, course.localPath)
  // inspect 期间可能已被并发添加
  if (addedCourse(ctx, parsed)) throw new UserError('这门课已经添加过了')

  // 先写入配置，clone 期间课程列表就能显示进度
  ctx.config.update((c) => {
    c.courses.push(course)
    delete c.courseState[id]
    // 新加的课没有默认截止时间：热更新退回的旧版本移除这门课时不认识 courseDeadlines，可能留下了以前的
    if (c.courseDeadlines?.[id]) {
      delete c.courseDeadlines[id]
      if (!Object.keys(c.courseDeadlines).length) delete c.courseDeadlines
    }
    // 下载完成前退出了应用：下次同步接着下载（见 canReclone）
    if (!reused) c.courseState[id] = { pendingClone: true }
  })
  ctx.emit({ type: 'courses-changed' })
  await ctx.withCourseLock(id, async () => {
    try {
      await cloneCourse(ctx, course)
    } catch (err) {
      // 应用的 clone 放到位了没有（cloneCourse 放好后清掉 pendingClone）：没放好的话那里的东西不是应用的，不能删
      const placed = !courseState(ctx, id).pendingClone
      ctx.config.update((c) => {
        c.courses = c.courses.filter((x) => x.id !== id)
        delete c.courseState[id]
      })
      // 你的仓库：upstream 改回原样（没有就删掉应用加的）
      if (reused) await setUpstreamRemote(ctx, course.localPath, plan?.upstreamUrl ?? null).catch(() => {})
      // 应用下载的删掉：原来没有的文件夹，或改名进原来的空文件夹里的 clone（留着的话重试时会被当成你自己的仓库）。
      // 删不掉（如 Windows 上文件仍被占用）时保留原来的错误
      else if (!wasRepo && placed && isRepo(course.localPath))
        try {
          rmSync(course.localPath, { recursive: true, force: true })
          if (existed) mkdirSync(course.localPath)
        } catch {
          /* 忽略 */
        }
      ctx.emit({ type: 'courses-changed' })
      throw err
    }
    await mergeUpstreamAfterClone(ctx, id)
  })
  // 作业库里已有的老师评语记为看过（不弹）：之后老师新推上来的才提示
  await checkFeedback(ctx, id)
  ctx.emit({ type: 'courses-changed' })
  ctx.emit({ type: 'assignments-changed' })
  await emitCourseStatus(ctx, id)
  return requireCourse(ctx, id)
}

/**
 * 添加课程后合并课程库：fork 之后老师新发布的作业也出现在工作区里。调用方须持有 course lock。
 * 冲突照常成为课程的冲突状态、其它失败记为课程错误，都不算添加失败（仓库已经 clone 好）。
 */
async function mergeUpstreamAfterClone(ctx: AppContext, courseId: string): Promise<void> {
  const course = requireCourse(ctx, courseId)
  if (!course.upstreamUrl) return
  const busy = setBusy(ctx, courseId, { phase: 'merge', message: '正在合并课程更新' })
  try {
    // 你的仓库不在这门课的分支上 / 终端里有没完成的操作：先不合并（课程卡片上会说明）
    if (await courseRepoProblem(ctx, course)) return
    // 你的仓库里有没提交的修改或新文件：先不合并。合并可能要暂存它们、把挡路的文件改名，这些要在同步结果里告诉你（课程卡片显示课程库有新提交）。
    // 只有 Finder 放的 .DS_Store 这类新文件时照常合并，除非课程库新来的改动正好碰到它们（要改名挪开）或合并会冲突
    const dirt = course.reused ? await statusEntries(ctx, course.localPath) : []
    if (dirt.some((e) => !isOsJunk(e))) return
    if (!(await verifySameNameUpstream(ctx, courseId))) return
    if (dirt.length && (await mergeWouldDisturb(ctx, course))) return
    const r = await mergeIncoming(ctx, course, 'upstream')
    updateCourseState(ctx, courseId, (s) => {
      if (r.ok) {
        s.lastSyncAt = ctx.now().toISOString()
        delete s.lastError
      } else if (!r.conflict) s.lastError = { message: r.error ?? '合并课程库更新失败', detail: r.detail }
    })
  } catch (err) {
    updateCourseState(ctx, courseId, (s) => {
      s.lastError = { message: err instanceof Error ? err.message : String(err), detail: errorDetail(err) }
    })
  } finally {
    busy.release()
  }
}

export const sameNameUnrelated = (url: string): string =>
  `自动找到的同名课程库 ${url} 和你的作业库没有共同的历史，已取消关联。请在课程设置里手动填写课程库链接`

/**
 * 猜出来的同名课程库（upstreamSource 'same-name'）要和作业库有共同历史才算数（防止合并进无关或同学的仓库）。
 * 没有共同历史就取消关联、记下错误，返回 false；其它情况（不是猜的、还不知道分支、upstream 没取到）返回 true，照常继续。
 * 添加课程后和每次同步合并课程库前都检查（添加时如果中途退出，下次同步才会走到这里）。调用方须持有 course lock，且已 fetch 过 upstream。
 */
export async function verifySameNameUpstream(ctx: AppContext, courseId: string): Promise<boolean> {
  const course = requireCourse(ctx, courseId)
  if (course.upstreamSource !== 'same-name' || !course.upstreamUrl || !course.upstreamBranch) return true
  const base = await ctx.git.run(['merge-base', 'HEAD', `upstream/${course.upstreamBranch}`], { cwd: course.localPath })
  // 退出码 1 = 确实没有共同祖先；128 之类（分支不存在等）说明不了问题，不取消关联
  if (base.exitCode !== 1) return true
  await setUpstreamRemote(ctx, course.localPath, null)
  ctx.config.update((c) => {
    const x = c.courses.find((x) => x.id === courseId)
    if (x) Object.assign(x, { upstreamUrl: null, upstreamSource: null })
  })
  updateCourseState(ctx, courseId, (s) => {
    s.lastError = { message: sameNameUnrelated(course.upstreamUrl!) }
  })
  ctx.emit({ type: 'courses-changed' })
  return false
}

/** 设置 upstream 远端：无则 add，有则 set-url；url 为 null 时移除 */
async function setUpstreamRemote(ctx: AppContext, cwd: string, url: string | null): Promise<void> {
  const has = (await ctx.git.run(['remote', 'get-url', 'upstream'], { cwd })).exitCode === 0
  if (url) await ctx.git.runOk(['remote', has ? 'set-url' : 'add', 'upstream', url], { cwd })
  else if (has) await ctx.git.runOk(['remote', 'remove', 'upstream'], { cwd })
}

/**
 * 终端里的 git pull 和应用一样用合并（不变基，不改写你的提交）：不然作业库上有老师新推的评语、本地又有你的提交时，git pull 会停下来问要合并还是变基。
 * 只在哪儿都没设过 pull.rebase 时（这个仓库和电脑上的全局配置里都没有）写进这个仓库自己的配置；你设过的不动，全局配置也不动。
 * 应用用内置的 git 时也问一下电脑上装的 git：它的系统配置内置的 git 读不到（见 systemGitHasConfig）。
 * 设过了就只读一次配置，每次同步都调用也很便宜。写不进去（如配置文件只读）不影响添加课程和同步
 */
export async function ensurePullMerges(ctx: AppContext, cwd: string): Promise<void> {
  // 退出码 1 = 没有设过；0 = 设过了；其它（配置文件写坏了等）不动它
  if ((await ctx.git.run(['config', '--get', 'pull.rebase'], { cwd })).exitCode !== 1) return
  if (ctx.config.get().git.source === 'bundled' && (await systemGitHasConfig(cwd, 'pull.rebase'))) return
  await ctx.git.run(['config', '--local', 'pull.rebase', 'false'], { cwd })
}

/** 远端（远端名或 URL）的默认分支 */
export async function remoteHeadBranch(ctx: AppContext, cwd: string, remote: string): Promise<string | null> {
  const out = await ctx.git.runOk(['ls-remote', '--symref', remote, 'HEAD'], { cwd, network: true })
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(out)?.[1] ?? null
}

/**
 * clone course.originUrl 到 course.localPath，添加 upstream 远端并 fetch，设置提交身份。URL 可以是本地路径（测试用）。
 * localPath 已是该课程的仓库时跳过 clone，只补齐远端与身份（并获取一次作业库）。调用方须持有 course lock。
 * 复用的仓库（course.reused）：不改它的 origin 和提交身份；upstream 没有才添加、地址不同时才改（添加 / 改位置时已经确认过）；
 * 文件夹不见了不会重新下载（可能被移动了），而是报错让用户重新选位置。
 */
export async function cloneCourse(ctx: AppContext, course: Course): Promise<void> {
  const cwd = course.localPath
  let lastEmit = 0
  let busy: BusyHandle | null = null
  const progress = (info: BusyInfo): void => {
    busy?.update(info)
    const now = Date.now()
    if (now - lastEmit < 200) return
    lastEmit = now
    void emitCourseStatus(ctx, course.id)
  }
  try {
    // 电脑上本来就有的仓库（复用你自己的、默认位置上原来就有的）：它的作业库分支可能很久没获取过了，下面先获取一次
    const existing = isRepo(cwd)
    if (existing) busy = setBusy(ctx, course.id, { phase: 'fetch', message: '正在获取作业库' })
    if (course.reused) {
      if (!existing) throw new UserError(missingFolder(cwd))
    } else if (existing) await ctx.git.runOk(['remote', 'set-url', 'origin', course.originUrl], { cwd })
    else {
      const st = lstatSync(cwd, { throwIfNoEntry: false })
      if (st && !(st.isDirectory() && isEmptyDir(cwd))) throw new UserError(`本地目录已存在且不是这门课的仓库：${cwd}`)
      const start: BusyInfo = { phase: 'clone', message: '正在下载作业库' }
      busy = setBusy(ctx, course.id, start)
      progress(start)
      // 先 clone 到旁边的临时目录，成功后再改名：clone 失败或被中断时 localPath 不会留下半成品仓库（isRepo 只看 .git 是否存在）；
      // 和目标在同一个上级目录，改名不会跨磁盘
      const parent = dirname(cwd)
      const tmp = join(parent, `.${basename(cwd)}.cloning`)
      mkdirSync(parent, { recursive: true })
      rmSync(tmp, { recursive: true, force: true })
      try {
        await ctx.git.runOk(['clone', '--progress', course.originUrl, tmp], {
          cwd: parent,
          network: true,
          onStderrLine: (line) => {
            const m = /(Receiving objects|Resolving deltas):\s+(\d+)%/.exec(line)
            if (!m) return
            const percent = Number(m[2])
            progress({ phase: 'clone', message: `${m[1] === 'Receiving objects' ? '正在下载作业库' : '正在处理文件'} ${percent}%`, percent })
          }
        })
        // 下载期间这个位置可能出现了东西（原来的空文件夹里 Finder 放进 .DS_Store，或者刚建了这个文件夹）：系统文件清掉，别的东西说明文件夹被用了，不能覆盖
        if (lstatSync(cwd, { throwIfNoEntry: false })) {
          for (const n of readdirSync(cwd)) if (OS_JUNK.has(n)) rmSync(join(cwd, n), { force: true })
          try {
            rmdirSync(cwd)
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code
            if (code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOTDIR') throw new UserError(`下载期间有文件放进了 ${cwd}，请换一个空文件夹后重试`)
            throw err
          }
        }
        renameWithRetry(tmp, cwd)
      } catch (err) {
        try {
          rmSync(tmp, { recursive: true, force: true })
        } catch {
          /* 下次 clone 前会再清理 */
        }
        throw err
      }
    }

    if (existing) {
      await emitCourseStatus(ctx, course.id)
      // 作业库里已经有的老师评语（添加课程后的第一次检查记为看过，见 checkFeedback）要按作业库现在的样子算，不然会在下次刷新时当成新的弹出来。
      // 没连上网也不影响添加、换位置
      await withFetchLock(ctx, course.id, () => ctx.git.runOk(['fetch', '--prune', 'origin'], { cwd, network: true })).catch((err: unknown) =>
        console.error(`[clone] 获取 ${course.id} 的作业库失败:`, err)
      )
    }
    // 下载落地了（或本来就在）：之后获取课程库失败、中途退出都不算第一次下载没完成
    if (courseState(ctx, course.id).pendingClone)
      updateCourseState(ctx, course.id, (s) => {
        delete s.pendingClone
      })
    const branch = (await currentBranch(ctx, cwd)) ?? (course.branch || 'main')
    let upstreamBranch = course.upstreamBranch
    if (course.upstreamUrl) {
      // 复用的仓库里已经是同一个课程库就不动它的远端
      if (!course.reused || !sameRepo(await remoteUrl(ctx, cwd, 'upstream'), course.upstreamUrl)) await setUpstreamRemote(ctx, cwd, course.upstreamUrl)
      const fetching: BusyInfo = { phase: 'fetch', message: '正在获取课程库' }
      if (busy) busy.update(fetching)
      else busy = setBusy(ctx, course.id, fetching)
      await emitCourseStatus(ctx, course.id)
      // 同步可能在这时获取更新（clone 阶段才会跳过），两个 fetch 不能同时写 refs/remotes
      await withFetchLock(ctx, course.id, () => ctx.git.runOk(['fetch', 'upstream'], { cwd, network: true }))
      if (!upstreamBranch) upstreamBranch = (await remoteHeadBranch(ctx, cwd, 'upstream')) ?? ''
    }

    const { name, email } = ctx.config.get().identity
    // 复用的仓库不写提交身份（应用提交时会通过参数带上）
    if (name && email && !course.reused) {
      await ctx.git.runOk(['config', 'user.name', name], { cwd })
      await ctx.git.runOk(['config', 'user.email', email], { cwd })
    }
    await ensurePullMerges(ctx, cwd)

    ctx.config.update((c) => {
      const x = c.courses.find((x) => x.id === course.id)
      if (!x) return
      x.branch = branch
      x.upstreamBranch = upstreamBranch || 'main'
    })
  } finally {
    busy?.release()
  }
}

export async function getCourseStatus(ctx: AppContext, courseId: string): Promise<CourseStatus> {
  const course = requireCourse(ctx, courseId)
  const st = courseState(ctx, courseId)
  const busy = getBusy(ctx, courseId)
  const status: CourseStatus = {
    course,
    state: { kind: 'ok' },
    lastSyncAt: st.lastSyncAt ?? null,
    unpushedCommits: 0,
    myUnpushedCommits: 0,
    behindUpstream: 0,
    behindOrigin: 0,
    dirtyFiles: 0,
    stashPending: !!st.stashPending
  }
  const cwd = course.localPath
  // clone 进行中也显示进度（此时仓库还不完整，不做统计）
  if (!isRepo(cwd) || busy?.phase === 'clone') {
    status.state = busy ? { kind: 'busy', ...busy } : canReclone(ctx, course) ? { kind: 'not_cloned' } : { kind: 'not_cloned', moved: true }
    return withDeadlineRule(ctx, status)
  }
  try {
    const [unpushed, mine, behind, behindOrigin, entries, conflict, problem] = await Promise.all([
      countCommits(ctx, cwd, `origin/${course.branch}..HEAD`),
      countMyUnpushed(ctx, course),
      course.upstreamUrl ? countCommits(ctx, cwd, `HEAD..upstream/${course.upstreamBranch}`) : Promise.resolve(0),
      countCommits(ctx, cwd, `HEAD..origin/${course.branch}`),
      statusEntries(ctx, cwd),
      getConflictState(ctx, course),
      courseRepoProblem(ctx, course)
    ])
    status.unpushedCommits = unpushed
    status.myUnpushedCommits = mine
    status.behindUpstream = behind
    status.behindOrigin = behindOrigin
    // 合并冲突中：合并带进来的老师的文件不算我改了还没提交的；.DS_Store 这类系统放的文件也不算
    status.dirtyFiles = ownEntries(cwd, entries).filter((e) => !isOsJunk(e)).length
    if (busy) status.state = { kind: 'busy', ...busy }
    else if (conflict) status.state = { kind: 'conflict', conflict }
    else if (problem) status.state = { kind: 'error', message: problem }
    else if (st.lastError) status.state = { kind: 'error', ...st.lastError }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    status.state = { kind: 'error', message: `读取仓库状态失败：${message}`, detail: errorDetail(err) }
  }
  return withDeadlineRule(ctx, status)
}

/**
 * 默认截止时间在算完 git 状态、要返回时才读：算的时候改了规则（编辑课程里改名又改默认截止时间：改名触发的重新读课程列表先发出去），
 * 返回的也是改过的，不会盖掉 setDefaultDeadline 返回的新状态
 */
function withDeadlineRule(ctx: AppContext, status: CourseStatus): CourseStatus {
  const rule = courseDeadlineRule(ctx, status.course.id)
  if (rule) status.defaultDeadline = rule
  else delete status.defaultDeadline
  return status
}

export async function listCourseStatuses(ctx: AppContext): Promise<CourseStatus[]> {
  // 每门课的状态先后算完：默认截止时间等全部算完再读一遍（理由同 withDeadlineRule）
  return (await Promise.all(ctx.config.get().courses.map((c) => getCourseStatus(ctx, c.id)))).map((s) => withDeadlineRule(ctx, s))
}

/** 计算课程状态并发送 { type: 'course-status' } 事件；任何模块改变了仓库状态后都应调用 */
export async function emitCourseStatus(ctx: AppContext, courseId: string): Promise<void> {
  try {
    ctx.emit({ type: 'course-status', status: await getCourseStatus(ctx, courseId) })
  } catch (err) {
    console.error('[emitCourseStatus]', courseId, err)
  }
}

/** 改名 / 修改课程库链接（null = 移除课程库） */
export async function updateCourse(ctx: AppContext, courseId: string, patch: { name?: string; upstreamUrl?: string | null }): Promise<Course> {
  requireCourse(ctx, courseId)
  const { course, next, fetchUpstream } = await ctx.withCourseLock(courseId, async () => {
    const course = requireCourse(ctx, courseId)
    const next: Course = { ...course }
    if (patch.name !== undefined) next.name = patch.name.trim() || course.repo
    let fetchUpstream = false
    if (patch.upstreamUrl !== undefined) {
      const url = normalizeRepoUrl(patch.upstreamUrl, BAD_UPSTREAM_URL)
      if (url !== course.upstreamUrl) {
        next.upstreamUrl = url
        next.upstreamSource = url ? 'manual' : null
        // 先探测默认分支，顺带验证链接可访问；失败时什么都不改
        if (url) next.upstreamBranch = (await remoteHeadBranch(ctx, ctx.paths.userData, url)) ?? 'main'
        // 你自己的仓库：清空课程库链接时只是应用不再用它，仓库里的 upstream 远端（和跟踪它的分支设置）留着
        if (isRepo(course.localPath) && (url || !course.reused)) {
          await setUpstreamRemote(ctx, course.localPath, url)
          fetchUpstream = !!url
        }
      }
    }
    ctx.config.update((c) => {
      c.courses = c.courses.map((x) => (x.id === courseId ? next : x))
    })
    return { course, next, fetchUpstream }
  })
  try {
    if (fetchUpstream) await withFetchLock(ctx, courseId, () => ctx.git.runOk(['fetch', 'upstream'], { cwd: course.localPath, network: true }))
  } finally {
    ctx.emit({ type: 'courses-changed' })
    if (next.upstreamUrl !== course.upstreamUrl) ctx.emit({ type: 'assignments-changed' })
    await emitCourseStatus(ctx, courseId)
  }
  return next
}

/** 改位置时这个仓库能不能用（选的时候和真正改的时候都查：中间可能在终端里切了分支） */
function relocateTargetProblem(course: Course, plan: LocalFolderPlan): string | null {
  if (sameDir(plan.localPath, course.localPath)) return '已经是这个文件夹了'
  if (plan.branch !== course.branch)
    return `你的仓库现在在 ${plan.branch} 分支上，这门课用的是 ${course.branch} 分支。请先在终端里切到 ${course.branch}（git switch ${course.branch}）再选`
  return null
}

/** 选了文件夹之后这门课会怎么放（只检查，不改任何东西）；target 是要添加的作业库链接，或已有课程的 id；opts 见 planLocalFolder */
export async function inspectFolder(
  ctx: AppContext,
  target: { originUrl?: string; courseId?: string },
  folder: string,
  opts: { countDirty?: boolean } = {}
): Promise<LocalFolderPlan> {
  if (target.courseId) {
    const c = requireCourse(ctx, target.courseId)
    const plan = await planLocalFolder(ctx, courseRepo(c), folder, c.id, opts)
    const problem = plan.mode === 'reuse' ? relocateTargetProblem(c, plan) : null
    if (problem) throw new UserError(problem)
    return plan
  }
  const parsed = target.originUrl ? parseRepoUrl(target.originUrl) : null
  if (!parsed) throw new UserError(BAD_ORIGIN_URL)
  return planLocalFolder(ctx, parsed, folder, undefined, opts)
}

/**
 * 把已有课程改成用电脑上已有的、同一个作业库的仓库（不搬文件，原来的文件夹留着）。
 * 仓库里的 upstream 指向别的课程库时要 replaceUpstream 确认；仓库里有 upstream、课程却没有课程库时用它。
 */
export async function relocateCourse(ctx: AppContext, courseId: string, folder: string, opts: { replaceUpstream?: boolean } = {}): Promise<Course> {
  requireCourse(ctx, courseId)
  await ctx.withCourseLock(courseId, async () => {
    const course = requireCourse(ctx, courseId)
    // 原来文件夹里还没处理完的东西换了位置就找不到了（原来的文件夹已经不见了、被移走的除外）
    if (getBusy(ctx, courseId)) throw new UserError('这门课正在同步或提交，请等它完成后再换位置')
    if (isRepo(course.localPath) && courseState(ctx, courseId).stashPending)
      throw new UserError('原来的文件夹里有应用自动暂存、还没恢复的修改。请先在课程卡片上恢复它们，再换位置')
    if (await getConflictState(ctx, course)) throw new UserError('原来的文件夹里还有没解决的冲突。请先解决冲突，再换位置')
    const plan = await planLocalFolder(ctx, courseRepo(course), folder, courseId)
    if (plan.mode !== 'reuse') throw new UserError(`这个文件夹里没有 ${course.owner}/${course.repo} 的仓库。只能换成电脑上已有的、同一个作业库的文件夹`)
    const problem = relocateTargetProblem(course, plan)
    if (problem) throw new UserError(problem)
    const upstreamUrl = resolveReusedUpstream(plan.upstreamUrl, course.upstreamUrl, !!opts.replaceUpstream)
    const sameUpstream = !!upstreamUrl && sameRepo(upstreamUrl, course.upstreamUrl)
    const protocol = (plan.originUrl && parseRepoUrl(plan.originUrl)?.protocol) || course.protocol
    const next: Course = {
      ...course,
      localPath: plan.localPath,
      reused: true,
      originUrl: buildRepoUrl(courseRepo(course), protocol),
      protocol,
      upstreamUrl,
      // 仓库里原来就有的 upstream 是你自己设的，不是猜的同名课程库
      upstreamSource: !upstreamUrl
        ? null
        : !sameUpstream || (course.upstreamSource === 'same-name' && plan.upstreamUrl)
          ? 'manual'
          : course.upstreamSource,
      // 同一个课程库（只是 https / ssh 写法不同）分支不变；换了课程库要重新探测（没网时下次同步再探测）
      upstreamBranch: sameUpstream ? course.upstreamBranch : ''
    }
    // 新文件夹里有应用自动暂存的修改（比如文件夹是被移到这里的，暂存跟着 .git 一起过来了）：记着，之后还能恢复
    const keepStash = !!(await findAutostash(ctx, plan.localPath))
    // 工作区锁：保存文件不能写到正在换掉的文件夹里
    await withWorktreeLock(ctx, courseId, async () => {
      ctx.config.update((c) => {
        c.courses = c.courses.map((x) => (x.id === courseId ? next : x))
        // 运行状态属于原来的文件夹
        delete c.courseState[courseId]
        if (keepStash) c.courseState[courseId] = { stashPending: true }
      })
    })
    // 补齐 upstream 并获取课程库、记下分支（复用的仓库不改 origin 和提交身份）；失败（如没网）不影响换位置，记为课程错误
    try {
      await cloneCourse(ctx, next)
    } catch (err) {
      updateCourseState(ctx, courseId, (s) => {
        s.lastError = { message: err instanceof Error ? err.message : String(err), detail: errorDetail(err) }
      })
    }
  })
  ctx.emit({ type: 'courses-changed' })
  ctx.emit({ type: 'assignments-changed' })
  await emitCourseStatus(ctx, courseId)
  return requireCourse(ctx, courseId)
}

/** 选的文件夹往下找几层：放着几门课的文件夹（~/SpringSense/Course），或再上一级（~/SpringSense） */
const SCAN_DEPTH = 2
/** 找到的仓库超过这么多就不检查了：每个仓库要跑好几个 git 命令、再查一次 GitHub（多半是选了家目录或整个磁盘） */
const MAX_SCAN_REPOS = 50

/**
 * 下面两层子文件夹里的仓库，按路径排序：
 * - 名字以 . 开头的不看（应用下载到一半的 .<仓库名>.cloning 等），node_modules、家目录下的 Library 也不看；
 * - 找到仓库就不再往它里面找（作业库里的子模块、别的项目不列，作业文件夹也不用读）；家目录是仓库时不列（见 reposIn）；
 * - 指向仓库的符号链接也算，但不进指向文件夹的符号链接（不会绕圈，也不会找到别的磁盘上去）；
 * - 选的文件夹本身读不了时说明原因，更深的子文件夹读不了就跳过；
 * - 超过 MAX_SCAN_REPOS 个：下面一层就有仓库时（作业直接 clone 在家目录里）只用下面一层的，和只找一层时一样；不然说明原因（tooMany）。
 */
function nestedRepos(ctx: AppContext, dir: string): string[] | { reason: string; tooMany?: true } {
  const found: string[] = []
  let top: string[] = []
  const walk = (d: string, left: number): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch (err) {
      if (d === dir) throw err
      return
    }
    const inHome = sameDir(d, ctx.paths.home)
    // 先看完这一层再往下找：太多时还知道下面一层有哪些
    const subdirs: string[] = []
    for (const e of entries) {
      if (found.length > MAX_SCAN_REPOS) return
      if (e.name.startsWith('.') || e.name === 'node_modules' || (inHome && e.name === 'Library')) continue
      if (!e.isDirectory() && !e.isSymbolicLink()) continue
      const p = join(d, e.name)
      if (isRepo(p)) {
        if (!sameDir(p, ctx.paths.home)) found.push(p)
      } else if (left > 1 && e.isDirectory()) subdirs.push(p)
    }
    if (d === dir) top = [...found]
    for (const s of subdirs) if (found.length <= MAX_SCAN_REPOS) walk(s, left - 1)
  }
  try {
    walk(dir, SCAN_DEPTH)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') return { reason: `没有权限读取这个文件夹：${dir}` }
    throw err
  }
  if (found.length > MAX_SCAN_REPOS) {
    if (!top.length) return { reason: `这个文件夹下面的仓库太多了（超过 ${MAX_SCAN_REPOS} 个），请选放课程的那个文件夹`, tooMany: true }
    return top.sort((a, b) => a.localeCompare(b))
  }
  return found.sort((a, b) => a.localeCompare(b))
}

/**
 * 选的一个文件夹里有哪些仓库：
 * - 本身就是一个仓库（origin 是认得出的仓库链接），下面两层没有别的仓库 → 就是它；下面两层还有仓库时（作业库里还放着别的项目；
 *   家目录是 dotfiles 仓库、作业直接 clone 在里面）都列出来、都不算直接选的（像不像作业库看认没认出老师的课程库）。家目录本身不列：
 *   它不会是作业库，而且检查它要对整个家目录跑 git status；下面的仓库太多时（tooMany）也不检查它，说明原因；
 * - 否则看下面两层的子文件夹（见 nestedRepos：选的是放着几门课的文件夹或再上一级；这个文件夹自己被 git init 过、或在别的仓库里面也一样）；
 * - 下面两层没有仓库时：本身是仓库（认不出 origin，下一步说明原因）就是它；在某个仓库里面（如作业库里的 assignment-01）就是那个仓库。
 * direct：选的就是这个仓库本身（不是在上级文件夹里找到的，也不是它所在的仓库）
 */
async function reposIn(ctx: AppContext, folder: string): Promise<{ repos: string[]; direct: boolean } | { reason: string }> {
  if (!folder || !isAbsolute(folder)) return { reason: '请选择一个文件夹' }
  const dir = resolve(folder)
  if (dir.split(sep).includes('.git')) return { reason: '不能选 .git 文件夹或它里面的文件夹，请选它外面的仓库文件夹' }
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { reason: `找不到这个文件夹：${dir}` }
  const self = isRepo(dir)
  if (self) {
    const origin = await remoteUrl(ctx, dir, 'origin')
    if (origin && parseRepoUrl(origin)) {
      const kids = nestedRepos(ctx, dir)
      if (!Array.isArray(kids) && kids.tooMany) return kids
      if (!Array.isArray(kids) || kids.length === 0) return { repos: [dir], direct: true }
      return { repos: sameDir(dir, ctx.paths.home) ? kids : [dir, ...kids], direct: false }
    }
  }
  const kids = nestedRepos(ctx, dir)
  if (!Array.isArray(kids)) return kids
  if (kids.length) return { repos: kids, direct: false }
  if (self) return { repos: [dir], direct: true }
  const top = await enclosingRepo(ctx, dir).catch(() => null)
  if (top) return { repos: [top], direct: false }
  return { reason: '这个文件夹不是 git 仓库，下面两层子文件夹里也没有找到仓库' }
}

/** 一个仓库：按它的 origin 认出作业库，再看是新课程、已添加的课程换位置、已经在用，还是不能用。key：作业库（不分大小写），认不出时 null */
async function scanRepo(ctx: AppContext, dir: string, direct: boolean, countDirty: boolean): Promise<{ item: FolderScanItem; key: string | null }> {
  const skip = (reason: string, err?: unknown, originUrl: string | null = null): FolderScanItem => {
    const detail = err === undefined ? undefined : errorDetail(err)
    return { folder: dir, originUrl, action: 'skip', direct, reason, ...(detail ? { detail } : {}) }
  }
  try {
    // git 能不能在这里操作（移动硬盘、别的账号建的文件夹会被拒绝，见 explainGitError；要运行的命令在详情里）
    await ctx.git.runOk(['rev-parse', '--git-dir'], { cwd: dir })
  } catch (err) {
    return { item: skip(err instanceof Error ? err.message : String(err), err), key: null }
  }
  const origin = await remoteUrl(ctx, dir, 'origin')
  if (!origin) return { item: skip('这个仓库没有 origin 远端，认不出是哪个作业库'), key: null }
  const parsed = parseRepoUrl(origin)
  if (!parsed) return { item: skip(`认不出 origin 的地址（${origin}），它应该是你在 GitHub 上的作业库链接`, undefined, origin), key: null }
  const key = courseIdOf(parsed).toLowerCase()
  const existing = addedCourse(ctx, parsed)
  const course = existing && { id: existing.id, name: existing.name, localPath: existing.localPath, upstreamUrl: existing.upstreamUrl }
  // countDirty 为 false（下面第二层找到的仓库）时不跑 git status、不数未提交的修改：它自己的 .git/config 可能配了会运行的命令（见 planLocalFolder）
  const opts = { countDirty }
  try {
    if (!existing) return { item: { folder: dir, originUrl: origin, action: 'add', direct, plan: await planLocalFolder(ctx, parsed, dir, undefined, opts) }, key }
    if (sameDir(existing.localPath, dir)) return { item: { folder: dir, originUrl: origin, action: 'current', direct, course }, key }
    return { item: { folder: dir, originUrl: origin, action: 'relocate', direct, course, plan: await inspectFolder(ctx, { courseId: existing.id }, dir, opts) }, key }
  } catch (err) {
    return { item: { ...skip(err instanceof Error ? err.message : String(err), err, origin), ...(course ? { course } : {}) }, key }
  }
}

/** 已知的老师组织：已添加课程的课程库所在的组织（不含任何作业库的 owner），加上默认的老师组织 */
function knownTeacherOwners(ctx: AppContext): string[] {
  const courses = ctx.config.get().courses
  const students = new Set(courses.map((c) => c.owner.toLowerCase()))
  const owners = new Map<string, string>()
  for (const c of courses) {
    const up = c.upstreamUrl ? parseRepoUrl(c.upstreamUrl) : null
    if (up && !students.has(up.owner.toLowerCase())) owners.set(up.owner.toLowerCase(), up.owner)
  }
  for (const org of ctx.teacherOrgs) owners.set(org.toLowerCase(), org)
  return [...owners.values()]
}

/**
 * 选的文件夹里有哪些作业库（见 reposIn、scanRepo），按选的顺序；同一个文件夹只算一次。只检查，不改任何东西。
 * 同一个作业库找到了几份：课程正在用的那份为准；否则只有一份能用就用它；能用的有好几份时一份都不用（不替你猜哪份是在用的）。
 * teacherOwners：已知的老师组织（界面上用来判断找到的课程库像不像老师的，见 knownTeacherOwners）
 */
export async function scanFolders(ctx: AppContext, folders: string[]): Promise<FolderScan> {
  if (!Array.isArray(folders) || folders.some((f) => typeof f !== 'string')) throw new UserError('参数不对')
  const scanned: { item: FolderScanItem; key: string | null }[] = []
  const dirs: string[] = []
  for (const folder of folders) {
    const found = await reposIn(ctx, folder)
    if ('reason' in found) {
      scanned.push({ item: { folder, originUrl: null, action: 'skip', direct: true, reason: found.reason }, key: null })
      continue
    }
    for (const dir of found.repos) {
      if (dirs.some((d) => sameDir(d, dir))) continue
      dirs.push(dir)
      // 选的仓库本身、下面一层、它所在的仓库照常数未提交的修改（和只找一层时一样）；下面第二层的不数
      const rel = relative(resolve(folder), dir)
      scanned.push(await scanRepo(ctx, dir, found.direct, rel.startsWith('..') || rel.split(sep).length < 2))
    }
  }
  const toSkip = (s: { item: FolderScanItem }, reason: string): void => {
    const { folder, originUrl, direct, course } = s.item
    s.item = { folder, originUrl, action: 'skip', direct, reason, ...(course ? { course } : {}) }
  }
  for (const key of new Set(scanned.flatMap((s) => (s.key ? [s.key] : [])))) {
    const copies = scanned.filter((s) => s.key === key)
    if (copies.length < 2) continue
    const current = copies.find((s) => s.item.action === 'current')
    const usable = copies.filter((s) => s.item.action === 'add' || s.item.action === 'relocate')
    if (current) {
      for (const s of usable) toSkip(s, `「${current.item.course?.name}」已经在用 ${current.item.folder}`)
    } else if (usable.length > 1) {
      const where = usable.map((s) => s.item.folder).join('、')
      for (const s of usable) toSkip(s, `同一个作业库找到了 ${usable.length} 份（${where}），不知道你在用哪一份。请只选你在用的那一份`)
    }
  }
  return { items: scanned.map((s) => s.item), teacherOwners: knownTeacherOwners(ctx) }
}

/** 从配置中移除课程及其手动设置、备忘、默认截止时间、AI 检查的勾选、运行状态；deleteLocal 时把本地副本移到废纸篓（复用的、你自己的仓库永远不删） */
export async function removeCourse(ctx: AppContext, courseId: string, opts: { deleteLocal: boolean }): Promise<void> {
  requireCourse(ctx, courseId)
  await ctx.withCourseLock(courseId, async () => {
    // 工作区锁：保存文件不走课程锁，不能写进正在移走的目录
    await withWorktreeLock(ctx, courseId, async () => {
      const course = requireCourse(ctx, courseId)
      if (opts.deleteLocal && !course.reused && existsSync(course.localPath)) await ctx.shell.trash(course.localPath)
      ctx.config.update((c) => {
        c.courses = c.courses.filter((x) => x.id !== courseId)
        for (const key of Object.keys(c.overrides)) if (key.startsWith(`${courseId}/`)) delete c.overrides[key]
        // 发过的截止提醒留着（截止后自动清掉）：马上重新添加这门课也不会再提醒一遍
        if (c.memos) c.memos = Object.fromEntries(Object.entries(c.memos).filter(([key]) => !key.startsWith(`${courseId}/`)))
        if (c.courseDeadlines) {
          delete c.courseDeadlines[courseId]
          if (!Object.keys(c.courseDeadlines).length) delete c.courseDeadlines
        }
        if (c.aiCheckExclude) {
          c.aiCheckExclude = Object.fromEntries(Object.entries(c.aiCheckExclude).filter(([key]) => !key.startsWith(`${courseId}/`)))
          if (!Object.keys(c.aiCheckExclude).length) delete c.aiCheckExclude
        }
        delete c.courseState[courseId]
      })
    })
  })
  ctx.emit({ type: 'courses-changed' })
  ctx.emit({ type: 'assignments-changed' })
}
