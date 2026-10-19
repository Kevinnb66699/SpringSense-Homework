// 课程（作业库 fork + 课程库 upstream）的添加、clone、状态、修改与移除
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { buildRepoUrl, courseIdOf, parseRepoUrl } from '@shared/githubUrl'
import type { AddCourseInput, Course, CourseInspectResult, CourseStatus, ParsedRepoUrl } from '@shared/types'
import type { CourseRuntimeState } from './config'
import { getConflictState } from './conflicts'
import {
  getBusy,
  getGithubToken,
  githubTokenUnreadable,
  requireCourse,
  setBusy,
  withWorktreeLock,
  type AppContext,
  type BusyHandle,
  type BusyInfo
} from './context'
import { errorDetail, UserError } from './errors'
import { getRepo, NETWORK_UNREACHABLE, TOKEN_INVALID } from './githubApi'
import { countCommits, currentBranch, isRepo, statusEntries } from './repo'
import { mergeIncoming, withFetchLock } from './sync'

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
    alreadyAdded: !!ctx.config.course(courseIdOf(parsed)),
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
  if (ctx.config.course(id)) throw new UserError('这门课已经添加过了')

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
  if (!upstreamUrl) {
    const info = await inspectCourseUrl(ctx, input.originUrl, { guess: false })
    branch = info.defaultBranch ?? ''
    if (info.upstreamUrl) {
      upstreamUrl = info.upstreamUrl
      upstreamSource = 'auto'
      upstreamBranch = info.upstreamBranch ?? ''
    }
  }
  const course: Course = {
    id,
    name: input.name?.trim() || parsed.repo,
    originUrl: buildRepoUrl(parsed, parsed.protocol),
    protocol: parsed.protocol,
    owner: parsed.owner,
    repo: parsed.repo,
    upstreamUrl,
    upstreamSource,
    branch: branch || 'main',
    upstreamBranch,
    localPath: join(ctx.paths.repos, id),
    addedAt: ctx.now().toISOString()
  }

  const existed = existsSync(course.localPath)
  if (existed && !(isRepo(course.localPath) && (await sameOrigin(ctx, course.localPath, parsed))))
    throw new UserError(`本地目录已存在且不是这门课的仓库：${course.localPath}`)
  // inspect 期间可能已被并发添加
  if (ctx.config.course(id)) throw new UserError('这门课已经添加过了')

  // 先写入配置，clone 期间课程列表就能显示进度
  ctx.config.update((c) => {
    c.courses.push(course)
    delete c.courseState[id]
  })
  ctx.emit({ type: 'courses-changed' })
  await ctx.withCourseLock(id, async () => {
    try {
      await cloneCourse(ctx, course)
    } catch (err) {
      ctx.config.update((c) => {
        c.courses = c.courses.filter((x) => x.id !== id)
        delete c.courseState[id]
      })
      // 删不掉（如 Windows 上文件仍被占用）时保留原来的错误
      if (!existed)
        try {
          rmSync(course.localPath, { recursive: true, force: true })
        } catch {
          /* 忽略 */
        }
      ctx.emit({ type: 'courses-changed' })
      throw err
    }
    await mergeUpstreamAfterClone(ctx, id)
  })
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
    if (!(await verifySameNameUpstream(ctx, courseId))) return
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

/** 远端（远端名或 URL）的默认分支 */
async function remoteHeadBranch(ctx: AppContext, cwd: string, remote: string): Promise<string | null> {
  const out = await ctx.git.runOk(['ls-remote', '--symref', remote, 'HEAD'], { cwd, network: true })
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(out)?.[1] ?? null
}

/**
 * clone course.originUrl 到 course.localPath，添加 upstream 远端并 fetch，设置提交身份。URL 可以是本地路径（测试用）。
 * localPath 已是该课程的仓库时跳过 clone，只补齐远端与身份。调用方须持有 course lock。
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
    if (isRepo(cwd)) await ctx.git.runOk(['remote', 'set-url', 'origin', course.originUrl], { cwd })
    else {
      const st = lstatSync(cwd, { throwIfNoEntry: false })
      if (st && !(st.isDirectory() && readdirSync(cwd).length === 0)) throw new UserError(`本地目录已存在且不是这门课的仓库：${cwd}`)
      const start: BusyInfo = { phase: 'clone', message: '正在下载作业库' }
      busy = setBusy(ctx, course.id, start)
      progress(start)
      // 先 clone 到临时目录，成功后再改名：clone 失败或被中断时 localPath 不会留下半成品仓库（isRepo 只看 .git 是否存在）
      const tmp = join(ctx.paths.repos, '.cloning', course.id)
      rmSync(tmp, { recursive: true, force: true })
      mkdirSync(join(ctx.paths.repos, '.cloning'), { recursive: true })
      try {
        await ctx.git.runOk(['clone', '--progress', course.originUrl, tmp], {
          cwd: ctx.paths.repos,
          network: true,
          onStderrLine: (line) => {
            const m = /(Receiving objects|Resolving deltas):\s+(\d+)%/.exec(line)
            if (!m) return
            const percent = Number(m[2])
            progress({ phase: 'clone', message: `${m[1] === 'Receiving objects' ? '正在下载作业库' : '正在处理文件'} ${percent}%`, percent })
          }
        })
        if (st) rmdirSync(cwd)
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

    const branch = (await currentBranch(ctx, cwd)) ?? (course.branch || 'main')
    let upstreamBranch = course.upstreamBranch
    if (course.upstreamUrl) {
      await setUpstreamRemote(ctx, cwd, course.upstreamUrl)
      const fetching: BusyInfo = { phase: 'fetch', message: '正在获取课程库' }
      if (busy) busy.update(fetching)
      else busy = setBusy(ctx, course.id, fetching)
      await emitCourseStatus(ctx, course.id)
      // 同步可能在这时获取更新（clone 阶段才会跳过），两个 fetch 不能同时写 refs/remotes
      await withFetchLock(ctx, course.id, () => ctx.git.runOk(['fetch', 'upstream'], { cwd, network: true }))
      if (!upstreamBranch) upstreamBranch = (await remoteHeadBranch(ctx, cwd, 'upstream')) ?? ''
    }

    const { name, email } = ctx.config.get().identity
    if (name && email) {
      await ctx.git.runOk(['config', 'user.name', name], { cwd })
      await ctx.git.runOk(['config', 'user.email', email], { cwd })
    }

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
    behindUpstream: 0,
    dirtyFiles: 0,
    stashPending: !!st.stashPending
  }
  const cwd = course.localPath
  // clone 进行中也显示进度（此时仓库还不完整，不做统计）
  if (!isRepo(cwd) || busy?.phase === 'clone') {
    status.state = busy ? { kind: 'busy', ...busy } : { kind: 'not_cloned' }
    return status
  }
  try {
    const [unpushed, behind, entries, conflict] = await Promise.all([
      countCommits(ctx, cwd, `origin/${course.branch}..HEAD`),
      course.upstreamUrl ? countCommits(ctx, cwd, `HEAD..upstream/${course.upstreamBranch}`) : Promise.resolve(0),
      statusEntries(ctx, cwd),
      getConflictState(ctx, course)
    ])
    status.unpushedCommits = unpushed
    status.behindUpstream = behind
    status.dirtyFiles = entries.length
    if (busy) status.state = { kind: 'busy', ...busy }
    else if (conflict) status.state = { kind: 'conflict', conflict }
    else if (st.lastError) status.state = { kind: 'error', ...st.lastError }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    status.state = { kind: 'error', message: `读取仓库状态失败：${message}`, detail: errorDetail(err) }
  }
  return status
}

export async function listCourseStatuses(ctx: AppContext): Promise<CourseStatus[]> {
  return Promise.all(ctx.config.get().courses.map((c) => getCourseStatus(ctx, c.id)))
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
        if (isRepo(course.localPath)) {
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

/** 从配置中移除课程及其手动设置、运行状态；deleteLocal 时把本地副本移到废纸篓 */
export async function removeCourse(ctx: AppContext, courseId: string, opts: { deleteLocal: boolean }): Promise<void> {
  requireCourse(ctx, courseId)
  await ctx.withCourseLock(courseId, async () => {
    // 工作区锁：保存文件不走课程锁，不能写进正在移走的目录
    await withWorktreeLock(ctx, courseId, async () => {
      const course = requireCourse(ctx, courseId)
      if (opts.deleteLocal && existsSync(course.localPath)) await ctx.shell.trash(course.localPath)
      ctx.config.update((c) => {
        c.courses = c.courses.filter((x) => x.id !== courseId)
        for (const key of Object.keys(c.overrides)) if (key.startsWith(`${courseId}/`)) delete c.overrides[key]
        delete c.courseState[courseId]
      })
    })
  })
  ctx.emit({ type: 'courses-changed' })
  ctx.emit({ type: 'assignments-changed' })
}
