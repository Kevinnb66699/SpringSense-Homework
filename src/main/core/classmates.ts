// 同学的提交情况（只读）。全部用 GitHub 的只读接口（GET），不下载同学的整个仓库，也不写任何东西：
// - 课程库的 fork 列表（GET /repos/{课程库}/forks）= 同学们的作业库（不含自己的）；
// - 每个 fork 和课程库的差异（GET /repos/{课程库}/compare/{分支}...{同学}:{仓库}:{分支}，三点比较，和看板上"已提交"的算法一样）
//   改动了哪些顶层文件夹 = 他在哪些作业里提交了改动（文件夹名区分大小写，和课程库里的一致）；
// - 查看某位同学某个作业文件夹里的文件（contents / trees 接口）。文件内容由主进程读取，Token 不经过渲染进程。
// 结果按课程缓存（内存 + cache/classmates.json），30 分钟内不重复查；fork 的 pushed_at 没变就沿用上次的比较结果，不再请求。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLASSMATE_PREVIEW_MAX, fromClassmateFileUrl } from '@shared/fileUrl'
import { parseRepoUrl, sameRepoUrl } from '@shared/githubUrl'
import type { ClassmateFolder, Course, CourseClassmates, FileContent } from '@shared/types'
import { getGithubToken, githubTokenUnreadable, requireCourse, type AppContext } from './context'
import { UserError } from './errors'
import { isBinary, normalizeRepoPath } from './files'
import { githubGet, TOKEN_INVALID } from './githubApi'

/** 查到的结果多久之后算过期（打开看板时在后台重新查） */
export const CLASSMATES_TTL_MS = 30 * 60_000
/** 上次没查完（网络等原因）时，过这么久再试 */
const RETRY_MS = 2 * 60_000
/** 连着这么多位同学都连不上（每位已经重试过一次）：多半是网络断了，这次先不查了 */
const NET_FAILS_MAX = 3
/** 同时进行的 GitHub 请求数（所有课程共用） */
const CONCURRENCY = 4
const FORK_PAGES_MAX = 10
const FOLDER_FILES_MAX = 500
const SUBDIRS_MAX = 20
/** 按文本读取的上限（和本地文件一样，超过就当二进制） */
const TEXT_MAX = 5 * 1024 * 1024
const BLOB_TTL_MS = 5 * 60_000
const BLOB_CACHE_MAX = 60 * 1024 * 1024
const RAW = 'application/vnd.github.raw+json'

/** 能在应用里预览的同学文件（经 hwfile://classmate/… 显示）；其它类型不提供，避免把同学仓库里的网页当成页面打开 */
const PREVIEW_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf'
}

interface ForkRecord {
  login: string
  /** fork 的仓库名（可能改过名） */
  repo: string
  /** fork 的默认分支 */
  branch: string
  pushedAt: string | null
  /** 相对课程库有改动的顶层文件夹；null = 查不到 */
  dirs: string[] | null
  /** dirs 为 null 时：true = 这次没查成（网络不稳定、被限流停下了），下次再查；否则是 GitHub 说没有权限、仓库是空的 */
  failed?: boolean
}

interface CourseCache {
  /** 课程库、分支、自己的作业库、GitHub 账号；变了就作废 */
  key: string
  /** 最近一次尝试查询结束的时间（决定什么时候再查：从结束算起，查得慢的不会一结束就又查） */
  attemptAt: string
  /** 现在这份结果是什么时候查到的；从没查到过为 null */
  checkedAt: string | null
  forks: ForkRecord[]
  error: string | null
  /** 上次失败是因为 Token 无效或已过期（界面给「去设置」；换了 Token 马上重新查） */
  tokenInvalid?: boolean
}

interface CacheFile {
  version: 1
  courses: Record<string, CourseCache>
  /** 被 GitHub 限流：这个时间之前不再请求 */
  limitedUntil?: string
}

interface Runtime {
  file: CacheFile
  /** courseId → 进行中的查询 */
  checking: Map<string, Promise<void>>
  active: number
  queue: (() => void)[]
  /** 预览过的图片 / PDF（PDF 阅读器会多次请求同一个地址） */
  blobs: Map<string, { at: number; data: Buffer }>
  /** 最后一个缓存过期时把缓存整个清掉（不再看同学的文件时不一直占着内存） */
  blobTimer?: ReturnType<typeof setTimeout>
  /** 被 GitHub 说无效的 Token（只在内存里）：换成别的 Token 后不用等 RETRY_MS */
  invalidToken: string | null
}

interface Target {
  owner: string
  repo: string
  branch: string
  key: string
}

class RateLimitError extends UserError {}

const runtimes = new WeakMap<AppContext, Runtime>()

function cacheFile(ctx: AppContext): string {
  return join(ctx.paths.cache, 'classmates.json')
}

function isFork(f: unknown): f is ForkRecord {
  const r = f as ForkRecord
  return !!r && typeof r.login === 'string' && typeof r.repo === 'string' && typeof r.branch === 'string' && (r.dirs === null || Array.isArray(r.dirs))
}

function loadFile(ctx: AppContext): CacheFile {
  const file: CacheFile = { version: 1, courses: {} }
  try {
    const raw = JSON.parse(readFileSync(cacheFile(ctx), 'utf8')) as Partial<CacheFile>
    if (raw?.version !== 1 || !raw.courses || typeof raw.courses !== 'object') return file
    for (const [id, c] of Object.entries(raw.courses))
      if (c && typeof c.key === 'string' && typeof c.attemptAt === 'string' && Array.isArray(c.forks))
        file.courses[id] = { ...c, forks: c.forks.filter(isFork), error: c.error ?? null, checkedAt: c.checkedAt ?? null }
    if (typeof raw.limitedUntil === 'string') file.limitedUntil = raw.limitedUntil
  } catch {
    // 没有或损坏：重新查
  }
  return file
}

function state(ctx: AppContext): Runtime {
  let s = runtimes.get(ctx)
  if (!s) runtimes.set(ctx, (s = { file: loadFile(ctx), checking: new Map(), active: 0, queue: [], blobs: new Map(), invalidToken: null }))
  return s
}

function saveFile(ctx: AppContext): void {
  const s = state(ctx)
  const ids = new Set(ctx.config.get().courses.map((c) => c.id))
  for (const id of Object.keys(s.file.courses)) if (!ids.has(id)) delete s.file.courses[id]
  mkdirSync(ctx.paths.cache, { recursive: true })
  const file = cacheFile(ctx)
  writeFileSync(`${file}.tmp`, JSON.stringify(s.file), 'utf8')
  renameSync(`${file}.tmp`, file)
}

/**
 * 所有课程共用的并发限制：最多 CONCURRENCY 个请求同时进行。
 * urgent：学生正在看的（同学的文件列表、文件内容）排到队伍最前面，不用等后台几百个比较请求
 */
function limited<T>(ctx: AppContext, fn: () => Promise<T>, urgent = false): Promise<T> {
  const s = state(ctx)
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      s.active++
      fn()
        .then(resolve, reject)
        .finally(() => {
          s.active--
          s.queue.shift()?.()
        })
    }
    if (s.active < CONCURRENCY) run()
    else if (urgent) s.queue.unshift(run)
    else s.queue.push(run)
  })
}

const enc = encodeURIComponent
const encPath = (path: string): string => path.split('/').map(enc).join('/')
const repoPath = (owner: string, repo: string): string => `/repos/${enc(owner)}/${enc(repo)}`

function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 不读响应体时也要释放连接 */
async function discard(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => {})
}

/** 被 GitHub 限流时返回可以再请求的时间（毫秒），否则 null */
export function rateLimitedUntil(res: Response, now: number): number | null {
  if (res.status !== 403 && res.status !== 429) return null
  const retry = Number(res.headers.get('retry-after'))
  if (retry > 0) return now + retry * 1000
  if (res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'))
    return reset > 0 ? Math.max(reset * 1000, now + 1000) : now + 60_000
  }
  return res.status === 429 ? now + 60_000 : null
}

function limitMessage(until: number): string {
  return `GitHub 接口请求次数已达上限，${hhmm(until)} 之后再查`
}

function assertNotLimited(ctx: AppContext): void {
  const until = Date.parse(state(ctx).file.limitedUntil ?? '')
  if (until > ctx.now().getTime()) throw new RateLimitError(limitMessage(until))
}

/** 这个模块的所有 GitHub 请求：被限流的时间里一个都不发（GitHub 会封一直请求的应用），直接抛 RateLimitError */
function ghGet(ctx: AppContext, path: string, token: string, opts?: { accept?: string; timeoutMs?: number }): Promise<Response> {
  assertNotLimited(ctx)
  return githubGet(ctx, path, token, opts)
}

const isTokenInvalid = (err: unknown): boolean => err instanceof UserError && err.message === TOKEN_INVALID
/** 限流、Token 失效：之后的请求也不会成功，这次查询停下 */
const stopsCheck = (err: unknown): boolean => err instanceof RateLimitError || isTokenInvalid(err)

/** GitHub 的"次级限流"（短时间内请求太多）有时只回 403 和一句说明，没有限流的响应头：按说明认出来，等一分钟 */
export function secondaryLimited(status: number, body: string, now: number): number | null {
  return status === 403 && /rate limit/i.test(body) ? now + 60_000 : null
}

/** 限流 → 记下时间并抛 RateLimitError；Token 失效 → 抛 TOKEN_INVALID；其它失败返回 false（调用方自己决定怎么说） */
async function checkResponse(ctx: AppContext, res: Response): Promise<boolean> {
  if (res.ok) return true
  const now = ctx.now().getTime()
  let until = rateLimitedUntil(res, now)
  if (until === null && res.status === 403) until = secondaryLimited(403, await res.text().catch(() => ''), now)
  else await discard(res)
  if (until !== null) {
    state(ctx).file.limitedUntil = new Date(until).toISOString()
    // 看同学文件时被限流也马上存下来：重启应用后也不会马上再请求
    try {
      saveFile(ctx)
    } catch (err) {
      console.error('[classmates] save', err)
    }
    throw new RateLimitError(limitMessage(until))
  }
  if (res.status === 401) throw new UserError(TOKEN_INVALID)
  return false
}

/** 改动的文件 → 顶层文件夹（改名的文件两边都算）；仓库根目录下的文件不属于任何作业 */
export function foldersTouched(files: { filename?: string; previous_filename?: string }[]): string[] {
  const dirs = new Set<string>()
  for (const f of files)
    for (const p of [f.filename, f.previous_filename]) {
      const i = p ? p.indexOf('/') : -1
      if (p && i > 0) dirs.add(p.slice(0, i))
    }
  return [...dirs].sort()
}

/** 这门课查哪个课程库；查不了时返回原因 */
function targetOf(ctx: AppContext, course: Course): { target: Target } | { reason: string; needsToken?: boolean } {
  if (!course.upstreamUrl) return { reason: '这门课还没有关联课程库，查不到同学的提交情况' }
  const up = parseRepoUrl(course.upstreamUrl)
  // GitHub 的 SSH 主机别名也算（sameRepoUrl 认得）；gitee、GitHub Enterprise 等不是
  if (!up || !sameRepoUrl(course.upstreamUrl, `https://github.com/${up.owner}/${up.repo}`))
    return { reason: '课程库不在 GitHub 上，查不到同学的提交情况' }
  if (!course.upstreamBranch) return { reason: '还不知道课程库的分支，同步一次这门课之后再查' }
  if (githubTokenUnreadable(ctx))
    return { reason: '之前保存的 GitHub Token 读不出来了，请到「设置 → GitHub」里重新导入，之后就能看到同学的提交情况', needsToken: true }
  if (!getGithubToken(ctx))
    return {
      reason: '查看同学的提交情况需要 GitHub Token：同学的作业库是私有的，GitHub 只把 fork 列表告诉有权限的账号。请在「设置 → GitHub」里连接 Token',
      needsToken: true
    }
  const login = ctx.config.get().github.login ?? ''
  const key = [`${up.owner}/${up.repo}`.toLowerCase(), course.upstreamBranch, `${course.owner}/${course.repo}`.toLowerCase(), login.toLowerCase()].join('|')
  return { target: { owner: up.owner, repo: up.repo, branch: course.upstreamBranch, key } }
}

interface ForkJson {
  name?: string
  owner?: { login?: string }
  default_branch?: string
  pushed_at?: string | null
}

async function listForks(ctx: AppContext, token: string, t: Target): Promise<ForkRecord[]> {
  const forks: ForkRecord[] = []
  for (let page = 1; page <= FORK_PAGES_MAX; page++) {
    const list = await limited(ctx, async () => {
      const res = await ghGet(ctx, `${repoPath(t.owner, t.repo)}/forks?per_page=100&page=${page}`, token)
      if (!(await checkResponse(ctx, res)))
        throw new UserError(
          res.status === 404
            ? '找不到课程库，或者你的 GitHub Token 没有权限看到它的 fork 列表'
            : res.status === 403
              ? '你的 GitHub Token 没有权限查看课程库的 fork 列表'
              : `查询同学的作业库失败（GitHub 返回 ${res.status}）`
        )
      const json = (await res.json()) as unknown
      return Array.isArray(json) ? (json as ForkJson[]) : []
    })
    for (const f of list) {
      if (!f?.owner?.login || !f.name) continue
      forks.push({ login: f.owner.login, repo: f.name, branch: f.default_branch || t.branch, pushedAt: f.pushed_at ?? null, dirs: null })
    }
    if (list.length < 100) break
  }
  return forks
}

interface CompareFile {
  filename?: string
  previous_filename?: string
}

/**
 * 同学的 fork 相对课程库改动的文件。GitHub 说这一个查不到（没有权限、是空仓库、分支不存在）返回 null；
 * GitHub 自己出错（5xx）、连不上、超时抛错（调用方可以重试）
 */
async function compareFiles(ctx: AppContext, token: string, t: Target, f: ForkRecord): Promise<CompareFile[] | null> {
  const head = [f.login, f.repo, f.branch].map(enc).join(':')
  // per_page=1：提交列表只要一条，改动的文件列表照样是完整的（最多 300 个）
  const res = await ghGet(ctx, `${repoPath(t.owner, t.repo)}/compare/${enc(t.branch)}...${head}?per_page=1`, token, { timeoutMs: 30_000 })
  if (!(await checkResponse(ctx, res))) {
    if (res.status >= 500) throw new UserError(`GitHub 暂时出错（返回 ${res.status}）`)
    return null
  }
  const json = (await res.json()) as { files?: CompareFile[] }
  return Array.isArray(json.files) ? json.files : []
}

function messageOf(err: unknown): string {
  if (err instanceof UserError) return err.message
  console.error('[classmates]', err)
  return '查询同学的提交情况失败'
}

async function checkCourse(ctx: AppContext, course: Course, target: Target, token: string): Promise<void> {
  const s = state(ctx)
  const prev = s.file.courses[course.id]
  const old = prev?.key === target.key ? prev : undefined
  const startedAt = ctx.now().toISOString()
  let next: CourseCache
  try {
    assertNotLimited(ctx)
    const self = new Set([course.owner, ctx.config.get().github.login ?? ''].filter(Boolean).map((l) => l.toLowerCase()))
    const forks = (await listForks(ctx, token, target)).filter((f) => !self.has(f.login.toLowerCase()))
    const before = new Map((old?.forks ?? []).map((f) => [f.login.toLowerCase(), f]))
    // 限流、Token 失效：停下，之后的不再请求。某一位同学连不上、超时、GitHub 出错：再试一次，还不行就算他这次没查成，接着查别人；
    // 连着 NET_FAILS_MAX 位都这样，多半是网络断了，也停下
    let stop: unknown = null
    let failure: unknown = null
    let netFails = 0
    let missed = 0
    await Promise.all(
      forks.map(async (f) => {
        const was = before.get(f.login.toLowerCase())
        if (was?.dirs && was.pushedAt === f.pushedAt && was.repo === f.repo && was.branch === f.branch) {
          f.dirs = was.dirs
          return
        }
        const done = await limited(ctx, async () => {
          for (let tries = 1; !stop; tries++) {
            try {
              const files = await compareFiles(ctx, token, target, f)
              f.dirs = files && foldersTouched(files)
              netFails = 0
              return true
            } catch (err) {
              if (stopsCheck(err)) stop ??= err
              else if (tries >= 2) {
                failure = err
                if (++netFails >= NET_FAILS_MAX) stop ??= err
                return false
              }
            }
          }
          return false
        })
        if (done) return
        // 没查成：沿用上次的结果，连同上次的 pushed_at（下次就会重新比较）；从没查到过的记为"这次没查成"，不算成没有权限
        missed++
        f.dirs = was?.dirs ?? null
        f.pushedAt = was?.pushedAt ?? null
        f.failed = was ? was.failed : true
      })
    )
    forks.sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }))
    const error = stop
      ? `${messageOf(stop)}，部分同学的情况可能不是最新的`
      : missed
        ? `${missed} 位同学这次没查成（${messageOf(failure)}），过几分钟会自动再查`
        : null
    next = { key: target.key, attemptAt: ctx.now().toISOString(), checkedAt: startedAt, forks, error, tokenInvalid: isTokenInvalid(stop) }
  } catch (err) {
    next = { key: target.key, attemptAt: ctx.now().toISOString(), checkedAt: old?.checkedAt ?? null, forks: old?.forks ?? [], error: messageOf(err), tokenInvalid: isTokenInvalid(err) }
  }
  if (next.tokenInvalid) s.invalidToken = token
  // 查询期间课程被移除了
  if (!ctx.config.course(course.id)) return
  s.file.courses[course.id] = next
  saveFile(ctx)
}

function needsCheck(ctx: AppContext, courseId: string, key: string): boolean {
  const s = state(ctx)
  const now = ctx.now().getTime()
  if (Date.parse(s.file.limitedUntil ?? '') > now) return false
  const c = s.file.courses[courseId]
  if (!c || c.key !== key) return true
  // 上次 Token 无效，现在换了一个：马上重新查
  if (c.tokenInvalid && getGithubToken(ctx) !== s.invalidToken) return true
  // 时间读不出来（NaN）也算过期
  return !(now - Date.parse(c.attemptAt) < (c.error ? RETRY_MS : CLASSMATES_TTL_MS))
}

/** 开始查询（同一门课同时只有一个，进行中的直接返回它）；不需要查或查不了时返回 null。查完发 classmates-changed */
function startCheck(ctx: AppContext, course: Course, force: boolean): Promise<void> | null {
  const s = state(ctx)
  const running = s.checking.get(course.id)
  if (running) return running
  const r = targetOf(ctx, course)
  if ('reason' in r) return null
  if (!force && !needsCheck(ctx, course.id, r.target.key)) return null
  const p = checkCourse(ctx, course, r.target, getGithubToken(ctx) ?? '')
    .catch((err: unknown) => console.error('[classmates]', err))
    .finally(() => {
      s.checking.delete(course.id)
      ctx.emit({ type: 'classmates-changed' })
    })
  s.checking.set(course.id, p)
  return p
}

/**
 * 班级：fork 了你一半以上课程（只算查到过结果的）的账号，不分大小写。各门课的「同学已提交 x/N」都用这一个 N；
 * 只 fork 了个别课的账号（助教试用、别的班、只上一门课的）不算。刚发布、fork 数还不到最多那门课一半的课不参与计算（它的 N 照样是班级人数），
 * 不然新课一多，大家都「没 fork 一半以上」，N 会被拉低甚至变成 0。参与计算的课少于 3 门（两门时「一半以上」就是交集），
 * 或者算出来一个人都没有时为 null（各门课按自己的 fork 算）
 */
function classRoster(ctx: AppContext): Set<string> | null {
  const s = state(ctx)
  const lists: Set<string>[] = []
  for (const course of ctx.config.get().courses) {
    const r = targetOf(ctx, course)
    const c = s.file.courses[course.id]
    if ('reason' in r || !c || c.key !== r.target.key || !c.checkedAt) continue
    lists.push(new Set(c.forks.map((f) => f.login.toLowerCase())))
  }
  const most = Math.max(0, ...lists.map((l) => l.size))
  const voters = lists.filter((l) => l.size * 2 >= most)
  if (voters.length < 3) return null
  const count = new Map<string, number>()
  for (const list of voters) for (const login of list) count.set(login, (count.get(login) ?? 0) + 1)
  const roster = new Set([...count].filter(([, n]) => n > voters.length / 2).map(([login]) => login))
  return roster.size ? roster : null
}

function viewOf(ctx: AppContext, course: Course, roster: Set<string> | null): CourseClassmates {
  const s = state(ctx)
  const empty = { courseId: course.id, total: null, unknown: 0, unchecked: 0, submitted: {}, checkedAt: null, error: null }
  const r = targetOf(ctx, course)
  if ('reason' in r) return { ...empty, unavailable: r.reason, ...(r.needsToken ? { needsToken: true } : {}), checking: false }
  const checking = s.checking.has(course.id)
  const c = s.file.courses[course.id]
  if (!c || c.key !== r.target.key) return { ...empty, unavailable: null, checking }
  const submitted = new Map<string, string[]>()
  const outside = new Map<string, string[]>()
  let unknown = 0
  let unchecked = 0
  for (const f of c.forks) {
    const inClass = !roster || roster.has(f.login.toLowerCase())
    const into = inClass ? submitted : outside
    if (f.dirs) for (const d of f.dirs) into.set(d, [...(into.get(d) ?? []), f.login])
    else if (!inClass) continue
    else if (f.failed) unchecked++
    else unknown++
  }
  return {
    courseId: course.id,
    unavailable: null,
    ...(c.tokenInvalid ? { needsToken: true } : {}),
    total: c.checkedAt ? (roster ? roster.size : c.forks.length) : null,
    unknown: c.checkedAt ? unknown : 0,
    unchecked: c.checkedAt ? unchecked : 0,
    // Object.fromEntries 建的是自有属性：名叫 __proto__ 的文件夹也不会出问题
    submitted: c.checkedAt ? Object.fromEntries(submitted) : {},
    ...(c.checkedAt && outside.size ? { outside: Object.fromEntries(outside) } : {}),
    checkedAt: c.checkedAt,
    checking,
    error: c.error
  }
}

/** 各门课的同学提交情况：立即返回缓存的结果；过期了（或还没查过）的在后台重新查，查完发 classmates-changed。不会卡住看板 */
export function classmatesOverview(ctx: AppContext): CourseClassmates[] {
  const courses = ctx.config.get().courses
  for (const c of courses) void startCheck(ctx, c, false)
  const roster = classRoster(ctx)
  return courses.map((c) => viewOf(ctx, c, roster))
}

/** 马上重新查（不传 courseId = 所有课程），查完返回结果。被限流时不请求，结果里说明什么时候可以再查 */
export async function refreshClassmates(ctx: AppContext, courseId?: string): Promise<CourseClassmates[]> {
  const courses = courseId ? [requireCourse(ctx, courseId)] : ctx.config.get().courses
  await Promise.all(courses.map((c) => startCheck(ctx, c, true)))
  const roster = classRoster(ctx)
  return ctx.config.get().courses.map((c) => viewOf(ctx, c, roster))
}

/** 查到过的某位同学的作业库（只能读课程库 fork 列表里的同学，Token 不会被拿去读别的仓库） */
function requireFork(ctx: AppContext, courseId: string, login: string): { token: string; fork: ForkRecord; target: Target } {
  const course = requireCourse(ctx, courseId)
  const r = targetOf(ctx, course)
  if ('reason' in r) throw new UserError(r.reason)
  const c = state(ctx).file.courses[course.id]
  const name = String(login).toLowerCase()
  const fork = c?.key === r.target.key ? c.forks.find((f) => f.login.toLowerCase() === name) : undefined
  if (!fork) throw new UserError('找不到这位同学的作业库，请刷新同学的提交情况后再试')
  return { token: getGithubToken(ctx) ?? '', fork, target: r.target }
}

async function readFailure(ctx: AppContext, res: Response, what: string): Promise<UserError> {
  await checkResponse(ctx, res)
  if (res.status === 404) return new UserError(`${what}：找不到，可能同学刚刚改动过，刷新后再试`)
  if (res.status === 403) return new UserError(`${what}：你的 GitHub Token 没有权限读取这位同学的作业库`)
  return new UserError(`${what}失败（GitHub 返回 ${res.status}）`)
}

interface ContentJson {
  type?: string
  path?: string
  size?: number
  sha?: string
}

/** 某位同学作业库里这个作业文件夹下的所有文件（只读，最多 FOLDER_FILES_MAX 个）；标出哪些是他新加或改过的 */
export async function classmateFolder(ctx: AppContext, courseId: string, login: string, dir: string): Promise<ClassmateFolder> {
  const { token, fork, target } = requireFork(ctx, courseId, login)
  const d = normalizeRepoPath(dir)
  if (d.includes('/')) throw new UserError('非法路径')
  // 和看板上的统计同一个比较，现查（缓存里只记了文件夹）：作业文件夹里常有老师放的题目、代码，要和同学自己的改动分开；查不到就都不标
  const changed = limited(ctx, () => compareFiles(ctx, token, target, fork), true).then(
    (files) => new Set((files ?? []).map((f) => f.filename ?? '').filter((p) => p.startsWith(`${d}/`))),
    () => new Set<string>()
  )
  const base = repoPath(fork.login, fork.repo)
  const ref = `ref=${enc(fork.branch)}`
  const result: ClassmateFolder = {
    login: fork.login,
    dir: d,
    repo: `${fork.login}/${fork.repo}`,
    branch: fork.branch,
    webUrl: `https://github.com/${enc(fork.login)}/${enc(fork.repo)}/tree/${enc(fork.branch)}/${encPath(d)}`,
    exists: true,
    files: [],
    truncated: false
  }
  const entries = await limited(ctx, async () => {
    const res = await ghGet(ctx, `${base}/contents/${encPath(d)}?${ref}`, token)
    if (res.status === 404) {
      await discard(res)
      return null
    }
    if (!res.ok) throw await readFailure(ctx, res, '读取同学的文件列表')
    const json = (await res.json()) as unknown
    return Array.isArray(json) ? (json as ContentJson[]) : null
  }, true)
  if (!entries) return { ...result, exists: false }
  const subdirs: ContentJson[] = []
  for (const e of entries) {
    if (e.type === 'file' && typeof e.path === 'string') result.files.push({ path: e.path, size: e.size ?? 0, changed: false })
    else if (e.type === 'dir' && e.path && e.sha) subdirs.push(e)
  }
  if (subdirs.length > SUBDIRS_MAX) result.truncated = true
  // 子文件夹（如 assets/）用 trees 接口一次取完
  await Promise.all(
    subdirs.slice(0, SUBDIRS_MAX).map((sd) =>
      limited(ctx, async () => {
        const res = await ghGet(ctx, `${base}/git/trees/${enc(sd.sha ?? '')}?recursive=1`, token)
        if (!res.ok) throw await readFailure(ctx, res, '读取同学的文件列表')
        const json = (await res.json()) as { tree?: { path?: string; type?: string; size?: number }[]; truncated?: boolean }
        if (json.truncated) result.truncated = true
        for (const t of json.tree ?? []) if (t.type === 'blob' && t.path) result.files.push({ path: `${sd.path}/${t.path}`, size: t.size ?? 0, changed: false })
      }, true)
    )
  )
  const mine = await changed
  for (const f of result.files) f.changed = mine.has(f.path)
  // 他改过的在前（文件太多被截断时也先留下这些）
  result.files.sort((a, b) => Number(b.changed) - Number(a.changed) || a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
  if (result.files.length > FOLDER_FILES_MAX) {
    result.files = result.files.slice(0, FOLDER_FILES_MAX)
    result.truncated = true
  }
  return result
}

/** 读到 limit 字节为止；超过返回 null（不再继续下载） */
async function readLimited(res: Response, limit: number): Promise<Buffer | null> {
  if (Number(res.headers.get('content-length')) > limit) {
    await discard(res)
    return null
  }
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

async function fetchRaw(ctx: AppContext, token: string, fork: ForkRecord, path: string, limit: number): Promise<{ res: Response; data: Buffer | null }> {
  return limited(ctx, async () => {
    const res = await ghGet(ctx, `${repoPath(fork.login, fork.repo)}/contents/${encPath(path)}?ref=${enc(fork.branch)}`, token, {
      accept: RAW,
      timeoutMs: 120_000
    })
    if (!res.ok) return { res, data: null }
    return { res, data: await readLimited(res, limit) }
  }, true)
}

/** 读同学的一个文件：文本返回内容；二进制（或超过 5MB）只返回大小，图片 / PDF 由界面用 hwfile://classmate/… 地址显示 */
export async function readClassmateFile(ctx: AppContext, courseId: string, login: string, path: string): Promise<FileContent> {
  const { token, fork } = requireFork(ctx, courseId, login)
  const { res, data } = await fetchRaw(ctx, token, fork, normalizeRepoPath(path), TEXT_MAX)
  if (!res.ok) throw await readFailure(ctx, res, '读取同学的文件')
  if (!data) return { kind: 'binary', size: Number(res.headers.get('content-length')) || TEXT_MAX + 1 }
  return isBinary(data) ? { kind: 'binary', size: data.length } : { kind: 'text', content: data.toString('utf8') }
}

const extOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

/** 最近的排在最后；超过总大小或过期的从旧的开始扔掉 */
function remember(s: Runtime, key: string, data: Buffer, now: number): void {
  s.blobs.delete(key)
  s.blobs.set(key, { at: now, data })
  let total = 0
  for (const [k, b] of [...s.blobs].reverse()) {
    total += b.data.length
    if (total > BLOB_CACHE_MAX || now - b.at > BLOB_TTL_MS) s.blobs.delete(k)
  }
  // 最新的这个过期时，别的也都过期了
  clearTimeout(s.blobTimer)
  s.blobTimer = setTimeout(() => s.blobs.clear(), BLOB_TTL_MS)
  s.blobTimer.unref?.()
}

/** hwfile://classmate/<courseId>/<同学>/<path> 协议：只提供图片和 PDF，内容由主进程从 GitHub 读取（渲染进程拿不到 Token） */
export async function serveClassmateFile(ctx: AppContext, url: string): Promise<Response> {
  const parsed = fromClassmateFileUrl(url)
  if (!parsed) return new Response('bad request', { status: 400 })
  const type = PREVIEW_TYPES[extOf(parsed.path)]
  if (!type) return new Response('unsupported', { status: 415 })
  let found: { token: string; fork: ForkRecord }
  let path: string
  try {
    found = requireFork(ctx, parsed.courseId, parsed.login)
    path = normalizeRepoPath(parsed.path)
  } catch {
    return new Response('not found', { status: 404 })
  }
  const s = state(ctx)
  const now = ctx.now().getTime()
  const key = [parsed.courseId, found.fork.login, found.fork.repo, found.fork.branch, path].join('\0')
  const headers: Record<string, string> = { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
  // SVG 里可以写脚本：就算被当成页面打开也不执行
  if (type === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  const cached = s.blobs.get(key)
  if (cached && now - cached.at <= BLOB_TTL_MS) return new Response(new Uint8Array(cached.data), { headers })
  let got: { res: Response; data: Buffer | null }
  try {
    got = await fetchRaw(ctx, found.token, found.fork, path, CLASSMATE_PREVIEW_MAX)
  } catch (err) {
    return err instanceof RateLimitError ? new Response('rate limited', { status: 429 }) : new Response('unreachable', { status: 502 })
  }
  if (!got.res.ok) {
    try {
      // 图片被限流也要记下来，之后的请求先不发
      await checkResponse(ctx, got.res)
    } catch (err) {
      if (err instanceof RateLimitError) return new Response('rate limited', { status: 429 })
    }
    return new Response('not found', { status: got.res.status === 404 ? 404 : 502 })
  }
  if (!got.data) return new Response('too large', { status: 413 })
  remember(s, key, got.data, now)
  return new Response(new Uint8Array(got.data), { headers })
}
