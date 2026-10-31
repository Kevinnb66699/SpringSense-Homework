// 同学的提交情况（只读）。全部用 GitHub 的只读接口（GET），不下载同学的整个仓库，也不写任何东西：
// - 课程库的 fork 列表（GET /repos/{课程库}/forks）= 同学们的作业库（不含自己的）；
// - 每个 fork 和课程库的差异（GET /repos/{课程库}/compare/{分支}...{同学}:{仓库}:{分支}，三点比较，和看板上"已提交"的算法一样）
//   改动了哪些顶层文件夹 = 他在哪些作业里提交了改动（文件夹名区分大小写，和课程库里的一致）；
// - 查看某位同学某个作业文件夹里的文件（contents / trees 接口）。文件内容由主进程读取，Token 不经过渲染进程。
// 结果按课程缓存（内存 + cache/classmates.json），30 分钟内不重复查；fork 的 pushed_at 没变就沿用上次的比较结果，不再请求。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLASSMATE_PREVIEW_MAX, CLASSMATE_TEXT_MAX, fromClassmateFileUrl } from '@shared/fileUrl'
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
/**
 * 同时下载的图片 / PDF 数（另外排队，不占上面的名额）：网络慢时几 MB 的文件要下载好几分钟，
 * 不能让同学的文件列表、文本文件和后台的比较一直等着
 */
const PREVIEW_CONCURRENCY = 2
/** 同时读的同学文本文件数（也另外排队）：几 MB 的 notebook、数据文件同样要下载好几分钟，不能占着列文件夹和比较的名额 */
const TEXT_CONCURRENCY = 2
const FORK_PAGES_MAX = 10
const FOLDER_FILES_MAX = 500
/** 列一个作业文件夹时最多请求几次 trees 接口（每个子文件夹一次） */
const TREE_REQUESTS_MAX = 40
/** compare 接口最多只给这么多个改动的文件：正好这么多就是被截断了 */
const COMPARE_FILES_MAX = 300
/** 等 GitHub 回应（响应头）最多这么久 */
const HEADER_MS = 30_000
/** 下载时这么久没收到新数据才算失败。不限制总时间：学校网络到 GitHub 实测只有十几 KB/s，几 MB 的图片、PDF 要下载好几分钟 */
const IDLE_MS = 30_000
/** 一次下载最多这么久 */
const DOWNLOAD_MAX_MS = 10 * 60_000
/** 出错时（状态码不是 2xx）GitHub 的说明最多读这么多 */
const ERROR_BODY_MAX = 64 * 1024
/** 同学作业库里不列出的依赖 / 缓存文件夹（任何一层都算；有的同学把 8000 多个文件的 .venv 也提交了） */
const SKIP_DIRS = new Set(['.git', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages', '.ipynb_checkpoints', '.pytest_cache', '.mypy_cache', '.idea'])
const SKIP_FILES = new Set(['.DS_Store'])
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
  /**
   * true = 改动的文件超过 compare 接口的上限（300 个），dirs 是比较顶层文件夹的 tree sha 得到的；
   * 查看文件夹时也不再 compare，改成和课程库在合并基础（base，commit sha）上的同一个文件夹比较。
   * 旧版本（0.2.15 及以前）查的没有这一项（读到也会忽略）
   */
  capped?: boolean
  base?: string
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

interface Slots {
  active: number
  queue: (() => void)[]
}

/** 另外排队的请求：previews = 图片 / PDF 的下载（PREVIEW_CONCURRENCY），texts = 读同学的文本文件（TEXT_CONCURRENCY） */
type Lane = 'previews' | 'texts'
const LANE_MAX: Record<Lane, number> = { previews: PREVIEW_CONCURRENCY, texts: TEXT_CONCURRENCY }

/** 进行中的下载：几个调用方共用一个；waiters = 还有几个在等，都不等了就用 ac 中断 */
interface Shared<T> {
  promise: Promise<T>
  ac: AbortController
  waiters: number
}

interface Runtime extends Slots {
  file: CacheFile
  /** courseId → 进行中的查询 */
  checking: Map<string, Promise<void>>
  previews: Slots
  texts: Slots
  /** 预览过的图片 / PDF（PDF 阅读器会多次请求同一个地址） */
  blobs: Map<string, { at: number; data: Buffer }>
  /** 正在下载的图片 / PDF：同一个文件同时只下载一次 */
  downloads: Map<string, Shared<Buffer>>
  /** 正在读的文本文件：同一个文件同时只读一次 */
  reads: Map<string, Shared<FileContent>>
  /** 界面在等的 prepare / read（课程、同学、路径 → 放手的函数）：classmates.cancel 时放手 */
  viewing: Map<string, (() => void)[]>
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
/** 界面不等了（换了文件、关了弹窗），下载中断了：界面不会显示这个说明 */
class CancelledError extends UserError {
  constructor() {
    super('已取消')
  }
}
/** 同学的图片 / PDF 没读到：status 是 hwfile 协议回给预览的状态码 */
class PreviewError extends UserError {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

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
  if (!s) runtimes.set(ctx, (s = { file: loadFile(ctx), checking: new Map(), active: 0, queue: [], previews: { active: 0, queue: [] }, texts: { active: 0, queue: [] }, blobs: new Map(), downloads: new Map(), reads: new Map(), viewing: new Map(), invalidToken: null }))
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
 * urgent：学生正在看的（同学的文件列表、文件内容）排到队伍最前面，不用等后台几百个比较请求；
 * lane：同学的图片 / PDF、文本文件另外排队（见 Lane）；signal 中断了的（界面不等了）还在排队就从队伍里拿掉，不占名额
 */
function limited<T>(ctx: AppContext, fn: () => Promise<T>, urgent = false, lane?: Lane, signal?: AbortSignal): Promise<T> {
  const s = state(ctx)
  const slots: Slots = lane ? s[lane] : s
  const max = lane ? LANE_MAX[lane] : CONCURRENCY
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      slots.active++
      fn()
        .then(resolve, reject)
        .finally(() => {
          slots.active--
          slots.queue.shift()?.()
        })
    }
    if (signal?.aborted) reject(new CancelledError())
    else if (slots.active < max) run()
    else {
      if (urgent) slots.queue.unshift(run)
      else slots.queue.push(run)
      signal?.addEventListener(
        'abort',
        () => {
          const i = slots.queue.indexOf(run)
          if (i < 0) return
          slots.queue.splice(i, 1)
          reject(new CancelledError())
        },
        { once: true }
      )
    }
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
function ghGet(ctx: AppContext, path: string, token: string, opts?: { accept?: string; signal?: AbortSignal }): Promise<Response> {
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

const sizeText = (n: number): string => (n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/**
 * GET 一个接口并读完响应体，最多 limit 字节（超过返回 data = null，不再继续下载）；状态码不是 2xx 时 data = null，调用方看 res
 * （GitHub 的说明也已经读好了：同样有超时，调用方再读它不会卡住）。
 * 等响应头最多 HEADER_MS；之后只要一直有数据就接着读，IDLE_MS 没收到新数据才算失败，最多 DOWNLOAD_MAX_MS。
 * 太慢、读到一半连接断了抛中文说明：what 是在读什么（如「fig.png」），tail 接在说明后面。
 * signal 中断（界面不等了）时马上停下，抛 CancelledError
 */
async function fetchBody(
  ctx: AppContext,
  path: string,
  token: string,
  what: string,
  opts: { limit?: number; accept?: string; tail?: string; signal?: AbortSignal } = {}
): Promise<{ res: Response; data: Buffer | null }> {
  const { limit = Infinity, tail = '，可以重试或在 GitHub 上查看', signal } = opts
  if (signal?.aborted) throw new CancelledError()
  const ac = new AbortController()
  let slow = false
  let cancel: (() => void) | undefined
  const stop = (): void => {
    slow = true
    ac.abort()
    // 不跟着 signal 中断的响应体：直接取消读取
    cancel?.()
  }
  signal?.addEventListener('abort', stop, { once: true })
  let idle = setTimeout(stop, HEADER_MS)
  const total = setTimeout(stop, DOWNLOAD_MAX_MS)
  try {
    let res: Response
    try {
      res = await ghGet(ctx, path, token, { accept: opts.accept, signal: ac.signal })
    } catch (err) {
      if (signal?.aborted) throw new CancelledError()
      if (slow) throw new UserError(`从 GitHub 读取${what}超时（${HEADER_MS / 1000} 秒没有回应）${tail}`)
      throw err
    }
    const max = res.ok ? limit : ERROR_BODY_MAX
    const length = Number(res.headers.get('content-length')) || 0
    if (length > max) {
      await discard(res)
      return { res, data: null }
    }
    // 压缩传输时 content-length 是压缩后的大小，和读到的字节数对不上：不显示总大小
    const size = res.headers.has('content-encoding') ? 0 : length
    if (!res.body) return { res, data: res.ok ? Buffer.alloc(0) : null }
    const reader = res.body.getReader()
    cancel = () => void reader.cancel().catch(() => {})
    const chunks: Buffer[] = []
    let got = 0
    const progress = (): string => `已下载 ${sizeText(got)}${size ? ` / ${sizeText(size)}` : ''}`
    try {
      for (;;) {
        clearTimeout(idle)
        idle = setTimeout(stop, IDLE_MS)
        const { done, value } = await reader.read()
        if (done || slow) break
        got += value.length
        if (got > max) {
          cancel()
          return { res, data: null }
        }
        chunks.push(Buffer.from(value))
      }
    } catch (err) {
      if (!slow) throw new UserError(`从 GitHub 下载${what}时连接断了（${progress()}）${tail}`, err instanceof Error ? err.message : String(err))
    }
    if (signal?.aborted) throw new CancelledError()
    if (slow) throw new UserError(`从 GitHub 下载${what}太慢，没下载完（${progress()}）${tail}`)
    const data = Buffer.concat(chunks)
    if (!res.ok) return { res: new Response(data.length ? new Uint8Array(data) : null, { status: res.status, statusText: res.statusText, headers: res.headers }), data: null }
    return { res, data }
  } finally {
    clearTimeout(idle)
    clearTimeout(total)
    signal?.removeEventListener('abort', stop)
  }
}

/** 读一个 JSON 接口（超时同 fetchBody）；状态码不是 2xx 时 json 为 undefined */
async function getJson(ctx: AppContext, path: string, token: string, what: string, tail?: string): Promise<{ res: Response; json: unknown }> {
  const { res, data } = await fetchBody(ctx, path, token, what, { tail })
  return { res, json: res.ok && data ? JSON.parse(data.toString('utf8')) : undefined }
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
      // 一页 100 个 fork 有几百 KB：网络慢时也是只要一直有数据就接着读
      const { res, json } = await getJson(ctx, `${repoPath(t.owner, t.repo)}/forks?per_page=100&page=${page}`, token, '课程库的 fork 列表', '')
      if (!(await checkResponse(ctx, res)))
        throw new UserError(
          res.status === 404
            ? '找不到课程库，或者你的 GitHub Token 没有权限看到它的 fork 列表'
            : res.status === 403
              ? '你的 GitHub Token 没有权限查看课程库的 fork 列表'
              : `查询同学的作业库失败（GitHub 返回 ${res.status}）`
        )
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

interface Compared {
  files: CompareFile[]
  /** 改动的文件超过 COMPARE_FILES_MAX 个，files 只是其中一部分 */
  capped: boolean
  /** 和课程库的合并基础（commit sha） */
  base?: string
}

/**
 * 同学的 fork 相对课程库改动的文件。GitHub 说这一个查不到（没有权限、是空仓库、分支不存在）返回 null；
 * GitHub 自己出错（5xx）、连不上、超时抛错（调用方可以重试）
 */
async function compareFiles(ctx: AppContext, token: string, t: Target, f: ForkRecord): Promise<Compared | null> {
  const head = [f.login, f.repo, f.branch].map(enc).join(':')
  // per_page=1：提交列表只要一条，改动的文件列表照样有（最多 300 个，带着改动内容，几百个文件时有 1 MB 左右：网络慢时要下载一两分钟）
  const { res, json } = await getJson(ctx, `${repoPath(t.owner, t.repo)}/compare/${enc(t.branch)}...${head}?per_page=1`, token, '同学的改动', '')
  if (!(await checkResponse(ctx, res))) {
    if (res.status >= 500) throw new UserError(`GitHub 暂时出错（返回 ${res.status}）`)
    return null
  }
  const j = json as { files?: CompareFile[]; merge_base_commit?: { sha?: string } } | null
  const files = Array.isArray(j?.files) ? j.files : []
  return { files, capped: files.length >= COMPARE_FILES_MAX, base: j?.merge_base_commit?.sha }
}

/**
 * compare 被截断时（改动超过 300 个文件，常见的是同学把 .venv 也提交了）：比较 fork 的分支和合并基础的顶层 tree，
 * sha 不同、或者只有一边有的文件夹就是改动过的（和三点比较的结果一样）。两个小请求；GitHub 说读不了时只能按 compare 给的那一部分算
 */
async function touchedByTrees(ctx: AppContext, token: string, t: Target, f: ForkRecord, c: Compared & { base: string }): Promise<string[]> {
  const top = async (owner: string, repo: string, ref: string): Promise<Map<string, string> | null> => {
    const { res, json } = await getJson(ctx, `${repoPath(owner, repo)}/git/trees/${enc(ref)}`, token, '同学的改动', '')
    if (!(await checkResponse(ctx, res))) {
      if (res.status >= 500) throw new UserError(`GitHub 暂时出错（返回 ${res.status}）`)
      return null
    }
    const tree = (json as { tree?: { path?: string; type?: string; sha?: string }[] } | null)?.tree ?? []
    return new Map(tree.flatMap((e) => (e.type === 'tree' && e.path && e.sha ? [[e.path, e.sha] as const] : [])))
  }
  // 一个接一个（已经占着一个并发名额）
  const mine = await top(f.login, f.repo, f.branch)
  const theirs = mine && (await top(t.owner, t.repo, c.base))
  if (!mine || !theirs) return foldersTouched(c.files)
  return [...new Set([...mine.keys(), ...theirs.keys()])].filter((d) => mine.get(d) !== theirs.get(d)).sort()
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
        // 旧版本查的（没有 capped）不知道 compare 有没有被截断：重新比较一次
        if (was?.dirs && was.capped !== undefined && was.pushedAt === f.pushedAt && was.repo === f.repo && was.branch === f.branch) {
          f.dirs = was.dirs
          f.capped = was.capped
          f.base = was.base
          return
        }
        const done = await limited(ctx, async () => {
          for (let tries = 1; !stop; tries++) {
            try {
              const c = await compareFiles(ctx, token, target, f)
              const base = c?.capped ? c.base : undefined
              f.dirs = c && (base ? await touchedByTrees(ctx, token, target, f, { ...c, base }) : foldersTouched(c.files))
              f.capped = !!base
              f.base = base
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
        f.capped = was?.capped
        f.base = was?.base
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

interface Walked {
  files: { path: string; size: number; sha: string }[]
  /** 没进去的依赖 / 缓存文件夹 */
  skipped: string[]
  truncated: boolean
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/**
 * 某个仓库 ref 上 dir 文件夹里的所有文件（只读）；没有这个文件夹返回 null。子文件夹一层一层用 trees 接口取（不用 recursive：
 * 同学提交的 .venv 有几千个文件，整个取下来又大又慢，还会把他自己的文件挤出列表），依赖 / 缓存文件夹不进去，最多请求 TREE_REQUESTS_MAX 次
 */
async function walkFolder(ctx: AppContext, token: string, owner: string, repo: string, ref: string, dir: string): Promise<Walked | null> {
  const base = repoPath(owner, repo)
  const what = '同学的文件列表'
  // 列不出文件夹时界面上没有 GitHub 的链接
  const tail = '，可以重试'
  const out: Walked = { files: [], skipped: [], truncated: false }
  let level: { path: string; sha: string }[] = []
  const add = (path: string, type: string | undefined, sha: string | undefined, size: number | undefined, into: typeof level): void => {
    const name = nameOf(path)
    if (type === 'file' || type === 'blob') {
      if (!SKIP_FILES.has(name)) out.files.push({ path, size: size ?? 0, sha: sha ?? '' })
    } else if ((type === 'dir' || type === 'tree') && sha) {
      if (SKIP_DIRS.has(name)) out.skipped.push(path)
      else into.push({ path, sha })
    }
  }
  const entries = await limited(ctx, async () => {
    const { res, json } = await getJson(ctx, `${base}/contents/${encPath(dir)}?ref=${enc(ref)}`, token, what, tail)
    if (res.status === 404) {
      await discard(res)
      return null
    }
    if (!res.ok) throw await readFailure(ctx, res, '读取同学的文件列表')
    return Array.isArray(json) ? (json as ContentJson[]) : null
  }, true)
  if (!entries) return null
  for (const e of entries) if (e.path) add(e.path, e.type, e.sha, e.size, level)
  for (let requests = 0; level.length; ) {
    const now = level.slice(0, TREE_REQUESTS_MAX - requests)
    if (now.length < level.length) out.truncated = true
    requests += now.length
    const next: typeof level = []
    await Promise.all(
      now.map((d) =>
        limited(ctx, async () => {
          const { res, json } = await getJson(ctx, `${base}/git/trees/${enc(d.sha)}`, token, what, tail)
          if (!res.ok) throw await readFailure(ctx, res, '读取同学的文件列表')
          const tree = json as { tree?: { path?: string; type?: string; sha?: string; size?: number }[]; truncated?: boolean } | null
          if (tree?.truncated) out.truncated = true
          for (const t of tree?.tree ?? []) if (t.path) add(`${d.path}/${t.path}`, t.type, t.sha, t.size, next)
        }, true)
      )
    )
    level = next
  }
  return out
}

/**
 * 他在这个作业文件夹里新加或改过哪些文件：和看板上的统计同一个比较，现查（缓存里只记了文件夹）。
 * compare 最多只给 300 个文件：被截断的（看板查询时记下了，或者这次才发现）改成和课程库在合并基础上的同一个文件夹逐个比较 blob sha
 */
async function changedIn(ctx: AppContext, token: string, target: Target, fork: ForkRecord, d: string): Promise<(f: { path: string; sha: string }) => boolean> {
  let base = fork.capped ? fork.base : undefined
  if (!base) {
    const c = await limited(ctx, () => compareFiles(ctx, token, target, fork), true)
    if (!c) return () => false
    if (!c.capped || !c.base) {
      const files = new Set(c.files.map((f) => f.filename ?? '').filter((p) => p.startsWith(`${d}/`)))
      return (f) => files.has(f.path)
    }
    base = c.base
  }
  const up = await walkFolder(ctx, token, target.owner, target.repo, base, d)
  const shas = new Map((up?.files ?? []).map((f) => [f.path, f.sha]))
  return (f) => shas.get(f.path) !== f.sha
}

/** 某位同学作业库里这个作业文件夹下的所有文件（只读，最多 FOLDER_FILES_MAX 个）；标出哪些是他新加或改过的 */
export async function classmateFolder(ctx: AppContext, courseId: string, login: string, dir: string): Promise<ClassmateFolder> {
  const { token, fork, target } = requireFork(ctx, courseId, login)
  const d = normalizeRepoPath(dir)
  if (d.includes('/')) throw new UserError('非法路径')
  // 作业文件夹里常有老师放的题目、代码，要和同学自己的改动分开；查不到就都不标
  const changed = changedIn(ctx, token, target, fork, d).catch(() => () => false)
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
  const walked = await walkFolder(ctx, token, fork.login, fork.repo, fork.branch, d)
  if (!walked) return { ...result, exists: false }
  const mine = await changed
  result.files = walked.files.map((f) => ({ path: f.path, size: f.size, changed: mine(f) }))
  result.truncated = walked.truncated
  if (walked.skipped.length) result.skipped = walked.skipped.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
  // 他改过的在前（文件太多被截断时也先留下这些）
  result.files.sort((a, b) => Number(b.changed) - Number(a.changed) || a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
  if (result.files.length > FOLDER_FILES_MAX) {
    result.files = result.files.slice(0, FOLDER_FILES_MAX)
    result.truncated = true
  }
  return result
}

/** 同学的一个文件的原始内容（lane：图片 / PDF、文本文件各自排队，不占列文件夹和比较的名额）；signal 中断时停下 */
function fetchRaw(ctx: AppContext, token: string, fork: ForkRecord, path: string, limit: number, lane: Lane, signal: AbortSignal): Promise<{ res: Response; data: Buffer | null }> {
  const url = `${repoPath(fork.login, fork.repo)}/contents/${encPath(path)}?ref=${enc(fork.branch)}`
  return limited(ctx, () => fetchBody(ctx, url, token, `「${nameOf(path)}」`, { limit, accept: RAW, signal }), true, lane, signal)
}

const fileKey = (courseId: string, fork: ForkRecord, path: string): string => [courseId, fork.login, fork.repo, fork.branch, path].join('\0')

/**
 * 同一个 key 同时只做一次 start，进行中的就跟着等。返回结果和 release（不等了，可以调用多次）：
 * 最后一个等着的放手时中断它（排着队的不再占名额，下载到一半的停下），之后再请求这个 key 就重新开始
 */
function joinJob<T>(jobs: Map<string, Shared<T>>, key: string, start: (signal: AbortSignal) => Promise<T>): { promise: Promise<T>; release: () => void } {
  let job = jobs.get(key)
  if (!job) {
    const ac = new AbortController()
    const created: Shared<T> = {
      ac,
      waiters: 0,
      promise: start(ac.signal).finally(() => {
        if (jobs.get(key) === created) jobs.delete(key)
      })
    }
    jobs.set(key, (job = created))
  }
  const j = job
  j.waiters++
  let released = false
  return {
    promise: j.promise,
    release: () => {
      if (released) return
      released = true
      if (--j.waiters > 0 || jobs.get(key) !== j) return
      jobs.delete(key)
      j.ac.abort()
    }
  }
}

const viewKey = (courseId: string, login: string, path: string): string => [courseId, login.toLowerCase(), path].join('\0')

/** 界面在等的 prepare / read：记下来，classmates.cancel（换了文件、关了弹窗）时放手；有结果了也放手 */
async function forViewer<T>(ctx: AppContext, key: string, job: { promise: Promise<T>; release: () => void }): Promise<T> {
  const { viewing } = state(ctx)
  viewing.set(key, [...(viewing.get(key) ?? []), job.release])
  try {
    return await job.promise
  } finally {
    job.release()
    const rest = viewing.get(key)?.filter((r) => r !== job.release)
    if (rest?.length) viewing.set(key, rest)
    else viewing.delete(key)
  }
}

/** 读同学的一个文件：文本返回内容；二进制（或超过 5MB）只返回大小，图片 / PDF 由界面用 hwfile://classmate/… 地址显示 */
export async function readClassmateFile(ctx: AppContext, courseId: string, login: string, path: string): Promise<FileContent> {
  const { token, fork } = requireFork(ctx, courseId, login)
  const p = normalizeRepoPath(path)
  const job = joinJob(state(ctx).reads, fileKey(courseId, fork, p), async (signal): Promise<FileContent> => {
    const { res, data } = await fetchRaw(ctx, token, fork, p, CLASSMATE_TEXT_MAX, 'texts', signal)
    if (!res.ok) throw await readFailure(ctx, res, '读取同学的文件')
    if (!data) return { kind: 'binary', size: Number(res.headers.get('content-length')) || CLASSMATE_TEXT_MAX + 1 }
    return isBinary(data) ? { kind: 'binary', size: data.length } : { kind: 'text', content: data.toString('utf8') }
  })
  return forViewer(ctx, viewKey(courseId, login, p), job)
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

/**
 * 同学的一个图片 / PDF：下载过的 BLOB_TTL_MS 内用缓存；同一个文件同时只下载一次（预览前的 prepare、Markdown 里的同一张图、PDF 阅读器都会请求），
 * 等着的都放手（release）了就中断。没读到抛中文说明：限流是 RateLimitError，其它是 PreviewError（带着给 hwfile 协议的状态码）或下载太慢、连接断了的 UserError
 */
function classmateBlob(ctx: AppContext, courseId: string, found: { token: string; fork: ForkRecord }, path: string): { promise: Promise<Buffer>; release: () => void } {
  const s = state(ctx)
  const { token, fork } = found
  const key = fileKey(courseId, fork, path)
  const cached = s.blobs.get(key)
  if (cached && ctx.now().getTime() - cached.at <= BLOB_TTL_MS) return { promise: Promise.resolve(cached.data), release: () => {} }
  return joinJob(s.downloads, key, async (signal) => {
    const { res, data } = await fetchRaw(ctx, token, fork, path, CLASSMATE_PREVIEW_MAX, 'previews', signal)
    // 被限流也要记下来（readFailure 抛 RateLimitError），之后的请求先不发
    if (!res.ok) throw new PreviewError((await readFailure(ctx, res, '读取同学的文件')).message, res.status === 404 ? 404 : 502)
    if (!data) throw new PreviewError(`「${nameOf(path)}」文件太大（超过 ${CLASSMATE_PREVIEW_MAX / 1024 / 1024} MB），不在应用里预览`, 413)
    // 下载可能花了好几分钟：从下载完开始算缓存时间
    remember(s, key, data, ctx.now().getTime())
    return data
  })
}

/** 预览同学的图片 / PDF 之前先下载好（界面在这期间显示进度说明，失败时显示原因、可以重试）；之后 hwfile 地址直接用缓存 */
export async function prepareClassmateFile(ctx: AppContext, courseId: string, login: string, path: string): Promise<{ size: number }> {
  const found = requireFork(ctx, courseId, login)
  const p = normalizeRepoPath(path)
  if (!PREVIEW_TYPES[extOf(p)]) throw new UserError('这种文件不能在应用里预览')
  return { size: (await forViewer(ctx, viewKey(courseId, login, p), classmateBlob(ctx, courseId, found, p))).length }
}

/**
 * 界面不再等 read / prepare 的这个文件了（换了文件、关了弹窗）：放手。没有别人在等（如页面上还在显示的同一张图）就中断下载，
 * 不让没人看的大文件占着名额、让正在看的文件排在它后面
 */
export function cancelClassmateFile(ctx: AppContext, courseId: string, login: string, path: string): void {
  let p: string
  try {
    p = normalizeRepoPath(path)
  } catch {
    return
  }
  const { viewing } = state(ctx)
  const key = viewKey(courseId, login, p)
  const releases = viewing.get(key) ?? []
  viewing.delete(key)
  for (const release of releases) release()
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
  const headers: Record<string, string> = { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
  // SVG 里可以写脚本：就算被当成页面打开也不执行
  if (type === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  // 也算在等这个下载，有结果才放手：界面不再等 prepare（classmates.cancel）时，页面上还在显示的图片照样下载完
  const job = classmateBlob(ctx, parsed.courseId, found, path)
  try {
    return new Response(new Uint8Array(await job.promise), { headers })
  } catch (err) {
    const status = err instanceof RateLimitError ? 429 : err instanceof PreviewError ? err.status : 502
    // 说明是中文的（PDF 预览里会直接显示出来）
    return new Response(err instanceof UserError ? err.message : 'unreachable', {
      status,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
    })
  } finally {
    job.release()
  }
}
