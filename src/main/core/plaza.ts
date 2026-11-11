// 作业广场（#40）：读写公开的 GitHub 仓库（一条作业 = 一个 issue，格式见 shared/plaza.ts）。
// 读不用 Token（公开仓库）。响应的 ETag 记在内存里，下次带 If-None-Match，没变时回 304（带 Token 时不算次数，不带 Token 照样算）。
// 有 Token 时 30 秒内读过的列表、15 秒内读过的详情直接用；没 Token 时 GitHub 按网络出口每小时只给 60 次（同一个校园网、宿舍网的同学一起算），
// 读过的 5 分钟内直接用，点开一条用列表里的那一条、只多读一次讨论。发布、评论、提出异议、处理异议要 Token（public_repo / repo 权限）。
// 拉取到看板的那份（和自己发布的那份）和作业广场的那条连着（ManualAssignment.plaza）：读到那条改过了就跟着改（followPlaza）。
// 每周的时间是北京时间（#44，见 shared/plaza.ts）：发布时换成北京时间，拉取下来的按北京时间算。讨论里自己发的、管理员什么都能删掉（#47，deletePlazaComment）。
import { createHash } from 'node:crypto'
import { BEIJING_TZ, scheduleZone, type ManualAssignment } from '@shared/manualAssignments'
import {
  canDeleteComment,
  canModerate,
  changedFields,
  deleteCommentDenied,
  manualSchedule,
  PLAZA_COMMENT_MAX,
  PLAZA_REASON_MAX,
  PLAZA_REPO,
  PLAZA_SUBJECT_MAX,
  plazaCourseKey,
  plazaDecisionBody,
  plazaIssueTitle,
  plazaItemBody,
  plazaItemFromIssue,
  plazaObjectionBody,
  plazaRawComment,
  plazaSchedule,
  plazaSubject,
  plazaThread,
  readPlazaFields,
  rebaseFields,
  sameCourseKey,
  samePlazaRepo,
  stripHiddenBlocks,
  validPlazaRepo,
  plazaWriteHint,
  type PlazaBlock,
  type PlazaComment,
  type PlazaDetail,
  type PlazaFields,
  type PlazaItem,
  type PlazaList,
  type PlazaViewer
} from '@shared/plaza'
import { getGithubToken, githubTokenUnreadable, type AppContext } from './context'
import { UserError } from './errors'
import { githubGet, githubSend, TOKEN_INVALID } from './githubApi'
import { createManualAssignment, followPlaza, linkManualToPlaza, listManualAssignments, unlinkPlaza, zoneManualCopies } from './manualAssignments'

const LIST_FRESH_MS = 30_000
const DETAIL_FRESH_MS = 15_000
/** 没 Token 时：读过的列表、详情这么久内直接用（每小时只有 60 次，同一个网络出口的同学一起算，304 也算次数） */
const ANON_FRESH_MS = 5 * 60_000
/** 「刷新」时列表和这一条一起读：这么久之内读到的列表里的这一条就是最新的，不再单独读一次 */
const JUST_READ_MS = 2_000
const ADMIN_FRESH_MS = 10 * 60_000
/** 刚改过的作业：读接口最多这么久跟不上（过了就用读到的） */
const WRITTEN_MS = 60_000
/** 列表最多读这么多页（每页 100 条） */
const LIST_PAGES = 5
/** 一条作业的评论最多读这么多页（每页 100 条） */
const COMMENT_PAGES = 10
export const PLAZA_CLOSED = '作业广场还没开放'
const GONE = '这条作业已经不在了（可能被删掉了），请刷新作业广场'
const BAD_JSON = 'GitHub 返回的内容读不出来，请稍后再试'

interface Cached {
  etag: string | null
  data: unknown
}

interface State {
  /** `${anon|token} ${path}` → 上次的 ETag 和内容 */
  responses: Map<string, Cached>
  list: { repo: string; closed: boolean; items: PlazaItem[]; at: number; fetchedAt: string } | null
  /** raw：这次显示的讨论的原始 JSON（刚删掉一条时从里面拿掉重新算，见 deletePlazaComment） */
  details: Map<number, { repo: string; item: PlazaItem; comments: PlazaComment[]; raw: unknown[]; at: number }>
  /** 有没有 push 权限（按 Token 记：换了 Token 重新问） */
  admin: { key: string; value: boolean; at: number } | null
  /** 读的时候 401 了的 Token（之后读不带它；发布、评论前要在设置里重新设置） */
  badToken: string | null
  /**
   * 这次运行里刚写上去的（GitHub 的读接口偶尔晚几秒才跟上）：读到的还是写之前的版本时用它，读到的跟上了就不记了。
   * written：改过的作业（item）、改之前是哪几版（old：隐藏块里的 updatedAt）、什么时候改的；posted：发的评论（原始 JSON）；closed：删掉的作业
   */
  written: Map<number, { item: PlazaItem; old: string[]; at: number }>
  posted: Map<number, unknown[]>
  /** 刚删掉的评论（评论的 id → 哪条作业、什么时候删的）：一分钟内读到了也不显示（读接口还没跟上） */
  deleted: Map<number, { issue: number; at: number }>
  closed: Set<number>
  /** 这次运行里刚发布的（GitHub 的列表偶尔晚几秒才有它）：列表里还没有时照样放在最前面，读到了或过了一分钟就不记了 */
  published: Map<number, { repo: string; item: PlazaItem; at: number }>
  /** 正在读的列表：这期间要读列表、要读其中一条的等它，不再读一次 */
  listing: { repo: string; done: Promise<void> } | null
  /** 发布时没收到 GitHub 的回复（超时、读不出来），可能已经发上去了：手动作业的 id → 那一次发的隐藏块（再发布前先找它） */
  unsure: Map<string, PlazaBlock>
}

const states = new WeakMap<AppContext, State>()

function state(ctx: AppContext): State {
  let s = states.get(ctx)
  if (!s) {
    s = {
      responses: new Map(),
      list: null,
      details: new Map(),
      admin: null,
      badToken: null,
      written: new Map(),
      posted: new Map(),
      deleted: new Map(),
      closed: new Set(),
      published: new Map(),
      listing: null,
      unsure: new Map()
    }
    states.set(ctx, s)
  }
  return s
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const pad = (n: number): string => String(n).padStart(2, '0')
/** 只记 Token 的指纹（不在内存里多放一份 Token） */
const tokenKey = (token: string): string => createHash('sha256').update(token).digest('hex').slice(0, 16)

/** 作业广场的仓库：默认 PLAZA_REPO；SPRINGSENSE_PLAZA_REPO 可以换（测试用） */
export function plazaRepo(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.SPRINGSENSE_PLAZA_REPO?.trim()
  return v && validPlazaRepo(v) ? v : PLAZA_REPO
}

type Action = 'read' | 'publish' | 'comment' | 'moderate' | 'delete'

/** GitHub 的失败 → 中文说明（次数用完了、Token 失效、没有权限、已经不在了、GitHub 出错） */
async function plazaFailure(res: Response, authed: boolean, action: Action): Promise<UserError> {
  const text = await res.text().catch(() => '')
  if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(text))) {
    if (/secondary rate limit/i.test(text)) return new UserError('发得太快了，GitHub 让等一会儿再发', text)
    const reset = Number(res.headers.get('x-ratelimit-reset'))
    const at = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : null
    const when = at ? `，约 ${pad(at.getHours())}:${pad(at.getMinutes())} 恢复` : '，请过一会儿再试'
    return new UserError(`GitHub 接口的请求次数用完了${when}${authed ? '' : '（没连接 GitHub Token 时每小时只有 60 次，在设置里连接 Token 能多很多）'}`, text)
  }
  if (res.status === 401) return new UserError(TOKEN_INVALID, text)
  if (action === 'delete' && res.status === 403) return new UserError('GitHub 不让删除这条：只有发表的人和作业广场的管理员能删除', text)
  if (res.status === 403 || res.status === 404 || res.status === 410) {
    if (action === 'publish') return new UserError(`${PLAZA_CLOSED}，或者这个 GitHub Token 不能在那里发布（需要勾选了 public_repo 或 repo 权限的 classic Token）`, text)
    if (action === 'moderate') return new UserError(res.status === 410 ? GONE : '只有发布这条作业的人和作业广场的管理员能改它', text)
    if (res.status === 403)
      return new UserError(
        action === 'comment'
          ? 'GitHub 不让这个 Token 在作业广场发言（需要勾选了 public_repo 或 repo 权限的 classic Token），或者这条作业的讨论已经锁定了'
          : `读不了作业广场（${res.status}）`,
        text
      )
    return new UserError(GONE, text)
  }
  if (res.status === 422) return new UserError('GitHub 不接受这个内容（可能太长了），改短一点再试', text)
  if (res.status >= 500) return new UserError(`GitHub 暂时出错了（${res.status}），请稍后再试`, text)
  return new UserError(`GitHub 请求失败（${res.status}）`, text)
}

async function json(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch (err) {
    throw new UserError(BAD_JSON, errText(err))
  }
}

/** 读的时候用的 Token：有、而且没有 401 过 */
function readToken(ctx: AppContext): string | null {
  const token = getGithubToken(ctx)
  return token && state(ctx).badToken !== tokenKey(token) ? token : null
}

/** 读过的这么久内直接用：没 Token 时长一些（见文件开头） */
const freshMs = (ctx: AppContext, ms: number): number => (readToken(ctx) ? ms : ANON_FRESH_MS)

/** 连着的 Token 的用户名（没有 Token、Token 失效了为 null） */
function myLogin(ctx: AppContext): string | null {
  return readToken(ctx) ? ctx.config.get().github.login : null
}

/** 带 ETag 的 GET：没变（304）用上次的内容；不存在（404 / 410）返回 missing；Token 失效（401）不带 Token 再读一次 */
async function cachedGet(ctx: AppContext, path: string): Promise<{ missing: true } | { missing: false; data: unknown }> {
  const st = state(ctx)
  let token = readToken(ctx)
  for (;;) {
    const key = `${token ? 'token' : 'anon'} ${path}`
    const hit = st.responses.get(key)
    const res = await githubGet(ctx, path, token, hit?.etag ? { ifNoneMatch: hit.etag } : {})
    if (res.status === 304 && hit) return { missing: false, data: hit.data }
    if (res.status === 401 && token) {
      st.badToken = tokenKey(token)
      token = null
      continue
    }
    if (res.status === 404 || res.status === 410) return { missing: true }
    if (!res.ok) throw await plazaFailure(res, !!token, 'read')
    const data = await json(res)
    st.responses.set(key, { etag: res.headers.get('etag'), data })
    return { missing: false, data }
  }
}

/** 有没有作业广场仓库的 push 权限（管理员）。连不上、没 Token 当作不是 */
async function isAdmin(ctx: AppContext, token: string, repo: string, force: boolean): Promise<boolean> {
  const st = state(ctx)
  const key = `${tokenKey(token)} ${repo}`
  if (!force && st.admin?.key === key && Date.now() - st.admin.at < ADMIN_FRESH_MS) return st.admin.value
  try {
    const res = await githubGet(ctx, `/repos/${repo}`, token)
    if (res.status === 401) st.badToken = tokenKey(token)
    const value = res.ok ? (await json(res) as { permissions?: { push?: unknown } } | null)?.permissions?.push === true : false
    st.admin = { key, value, at: Date.now() }
    return value
  } catch (err) {
    console.error('[plaza] 读管理员权限失败:', err)
    return false
  }
}

/** 现在的账号在作业广场能做什么 */
async function viewer(ctx: AppContext, repo: string, force = false): Promise<PlazaViewer> {
  const token = getGithubToken(ctx)
  const bad = !!token && state(ctx).badToken === tokenKey(token)
  const login = token && !bad ? ctx.config.get().github.login : null
  let hint = bad ? TOKEN_INVALID : plazaWriteHint({ hasToken: !!token, tokenUnreadable: githubTokenUnreadable(ctx), scopes: ctx.config.get().github.scopes })
  if (!hint && !login) hint = '在设置里重新连接 GitHub Token 后才能发布、评论和提出异议'
  const admin = token && login ? await isAdmin(ctx, token, repo, force) : false
  // 读权限时才发现 Token 失效了
  if (token && state(ctx).badToken === tokenKey(token)) return { login: null, canWrite: false, writeHint: TOKEN_INVALID, admin: false }
  return { login, canWrite: !hint, writeHint: hint, admin }
}

/**
 * 读到的还是改之前的那几版（读接口还没跟上）：用刚写上去的（评论数用读到的）。读到写上去的这一版：用读到的，接着记着（读接口有时一会儿新一会儿旧）；
 * 读到别的版本（别人之后又改的）、或者改了已经一分钟了：用读到的，不再记着。不比较隐藏块里的时间（那是各人电脑上的时间，钟不一样准）
 */
function newest(st: State, item: PlazaItem): PlazaItem {
  const w = st.written.get(item.number)
  if (!w) return item
  const fresh = Date.now() - w.at < WRITTEN_MS
  if (fresh && w.old.includes(item.updatedAt)) return { ...w.item, comments: Math.max(item.comments, w.item.comments), state: item.state }
  if (!fresh || item.updatedAt !== w.item.updatedAt) st.written.delete(item.number)
  return item
}

/**
 * 拉取的那份（和自己发布的那份）跟着作业广场上的这些条改：隐藏块里的 updatedAt 和连着的不一样就改（名称、说明、循环规则；完成记录照旧）。
 * 内容其实一样（比如自己在看板上也改成了这样）时只记下跟到了这一版，不提示「已按作业广场更新」。
 * 这一版之前的副本（每周的按本机时间存着）：星期几和时间和作业广场上的一样时先改成按北京时间算（zoneManualCopies）。出错只记日志（不影响读作业广场）
 */
function follow(ctx: AppContext, repo: string, items: PlazaItem[]): void {
  try {
    const by = new Map(items.filter((i) => i.state === 'open').map((i) => [i.number, i]))
    const linked = (m: ManualAssignment): PlazaItem | undefined => (m.plaza && samePlazaRepo(m.plaza.repo, repo) ? by.get(m.plaza.number) : undefined)
    const at = ctx.now()
    const old = listManualAssignments(ctx).filter((m) => {
      const it = linked(m)
      return !!it && m.schedule.kind === 'weekly' && !scheduleZone(m.schedule) && it.schedule.kind === 'weekly' && changedFields(m, { ...m, schedule: it.schedule }).length === 0
    })
    if (old.length) zoneManualCopies(ctx, old.map((m) => m.id), BEIJING_TZ)
    const now = at.toISOString()
    const changes = listManualAssignments(ctx).flatMap((m) => {
      const link = m.plaza
      const it = linked(m)
      if (!link || !it || it.updatedAt === link.updatedAt) return []
      // 按作业广场的写法比（每周的换成北京时间）
      const differs = changedFields({ title: m.title, note: m.note, schedule: plazaSchedule(m.schedule, at) }, it).length > 0
      return [{ id: m.id, title: it.title, note: it.note, schedule: manualSchedule(it.schedule), link: { ...link, updatedAt: it.updatedAt, ...(differs ? { changedAt: now } : {}) } }]
    })
    if (changes.length) followPlaza(ctx, changes)
  } catch (err) {
    console.error('[plaza] 拉取的作业没能跟着作业广场改:', err)
  }
}

/** 读列表；正在读的话等那一次（打开页面时、「刷新」时读这一条的也在等它，见 fetchIssue） */
function fetchList(ctx: AppContext, repo: string): Promise<void> {
  const st = state(ctx)
  if (st.listing?.repo === repo) return st.listing.done
  const done = readList(ctx, repo).finally(() => {
    if (st.listing?.done === done) st.listing = null
  })
  st.listing = { repo, done }
  return done
}

async function readList(ctx: AppContext, repo: string): Promise<void> {
  const st = state(ctx)
  const raw: unknown[] = []
  for (let page = 1; page <= LIST_PAGES; page++) {
    const got = await cachedGet(ctx, `/repos/${repo}/issues?state=open&per_page=100&page=${page}`)
    if (got.missing) {
      if (page > 1) break
      st.list = { repo, closed: true, items: [], at: Date.now(), fetchedAt: ctx.now().toISOString() }
      return
    }
    if (!Array.isArray(got.data)) throw new UserError(BAD_JSON)
    raw.push(...got.data)
    if (got.data.length < 100) break
  }
  const read = raw
    .map((r) => plazaItemFromIssue(r, repo))
    .filter((i): i is PlazaItem => !!i && i.state === 'open' && !st.closed.has(i.number))
    .map((i) => newest(st, i))
  // 刚发布的列表里还没有（读接口没跟上）：放在最前面；读到了、删掉了、过了一分钟就不再记着
  const seen = new Set(read.map((i) => i.number))
  for (const [n, p] of st.published) if (p.repo !== repo || seen.has(n) || st.closed.has(n) || Date.now() - p.at >= WRITTEN_MS) st.published.delete(n)
  const items = [...[...st.published.values()].map((p) => p.item).sort((a, b) => b.number - a.number), ...read]
  st.list = { repo, closed: false, items, at: Date.now(), fetchedAt: ctx.now().toISOString() }
  follow(ctx, repo, items)
}

/** 作业广场上的作业（新发布的在前）。读不到时有之前读到的就用之前的（stale 说原因），没有就抛错 */
export async function listPlaza(ctx: AppContext, opts: { force?: boolean } = {}): Promise<PlazaList> {
  const st = state(ctx)
  const repo = plazaRepo()
  const ours = (): boolean => st.list?.repo === repo
  let stale: string | null = null
  if (opts.force || !ours() || Date.now() - st.list!.at >= freshMs(ctx, LIST_FRESH_MS)) {
    try {
      await fetchList(ctx, repo)
    } catch (err) {
      if (!ours()) throw err
      stale = errText(err)
    }
  }
  const list = st.list!
  return {
    state: list.closed ? 'closed' : 'ok',
    repo,
    repoUrl: `https://github.com/${repo}`,
    items: list.items,
    stale,
    fetchedAt: list.fetchedAt,
    viewer: await viewer(ctx, repo, !!opts.force)
  }
}

function requireNumber(n: unknown): number {
  if (!Number.isSafeInteger(n) || (n as number) <= 0) throw new UserError('作业广场的这一条不存在')
  return n as number
}

/**
 * 这一条本身：列表读得够近、里面有它就用列表里的（点开一条只多读一次讨论）——平时是列表的有效期内（见 freshMs）；force（「刷新」、处理之前）要列表刚读过。
 * 列表正在读（打开页面时、「刷新」时和这一条一起读）先等它读完。列表里没有（删掉了的、太靠后的）单独读
 */
async function fetchIssue(ctx: AppContext, repo: string, number: number, force: boolean): Promise<PlazaItem> {
  const st = state(ctx)
  const asked = Date.now()
  if (st.listing?.repo === repo) await st.listing.done.catch(() => undefined)
  const since = force ? asked - JUST_READ_MS : Date.now() - freshMs(ctx, LIST_FRESH_MS)
  const listed = st.list?.repo === repo && st.list.at >= since ? st.list.items.find((i) => i.number === number) : undefined
  if (listed) return listed
  const got = await cachedGet(ctx, `/repos/${repo}/issues/${number}`)
  if (got.missing) throw new UserError(GONE)
  const parsed = plazaItemFromIssue(got.data, repo)
  if (!parsed) throw new UserError('这一条不是作业广场的作业（内容格式不对），读不出来')
  return newest(st, st.closed.has(number) ? { ...parsed, state: 'closed' } : parsed)
}

async function fetchDetail(ctx: AppContext, repo: string, number: number, force: boolean): Promise<void> {
  const st = state(ctx)
  const item = await fetchIssue(ctx, repo, number, force)
  const raw: unknown[] = []
  for (let page = 1; page <= COMMENT_PAGES; page++) {
    const c = await cachedGet(ctx, `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`)
    if (c.missing) break
    if (!Array.isArray(c.data)) throw new UserError(BAD_JSON)
    raw.push(...c.data)
    if (c.data.length < 100) break
  }
  // 刚发的评论读接口还没跟上：补在后面；跟上了就不记了
  const seen = new Set(raw.map((r) => plazaRawComment(r)?.id))
  const posted = (st.posted.get(number) ?? []).filter((r) => !seen.has(plazaRawComment(r)?.id))
  if (posted.length) st.posted.set(number, posted)
  else st.posted.delete(number)
  // 刚删掉的评论读接口还读得到：一分钟内不显示（删掉的不会再回来，过了一分钟按读到的）
  const gone = new Set<number>()
  for (const [id, d] of st.deleted) {
    if (Date.now() - d.at >= WRITTEN_MS) st.deleted.delete(id)
    else if (d.issue === number) gone.add(id)
  }
  const kept = [...raw, ...posted].filter((r) => !gone.has(plazaRawComment(r)?.id ?? 0))
  const comments = plazaThread(kept, item.author)
  // 评论数：GitHub 记的可能还算着刚删掉的（读到的讨论是准的）
  st.details.set(number, { repo, item: { ...item, comments: Math.max(item.comments - gone.size, comments.length) }, comments, raw: kept, at: Date.now() })
  // 列表里的这一条也换成最新的（评论数、改过的内容）；已经删掉的从列表里拿掉
  if (st.list?.repo === repo)
    st.list.items = item.state === 'open' ? st.list.items.map((i) => (i.number === number ? st.details.get(number)!.item : i)) : st.list.items.filter((i) => i.number !== number)
  if (item.state === 'open') follow(ctx, repo, [item])
  // 自己发布的被删掉了（管理员删的、在别的电脑上删的）：看板上的那份不再连着，改好后能重新发布（同 closePlazaItem）
  else if (myLogin(ctx)?.toLowerCase() === item.author.toLowerCase()) {
    try {
      unlinkPlaza(ctx, repo, number)
    } catch (err) {
      console.error('[plaza] 删掉了的作业没能取消连接:', err)
    }
  }
}

/**
 * 一条作业的详情和讨论。读不到时有之前读到的就用之前的（stale 说原因）；
 * strict（要按读到的写：处理异议、修改、提出异议之前）时读不到最新的就报错，不按之前读到的写
 */
export async function plazaDetail(ctx: AppContext, n: number, opts: { force?: boolean; strict?: boolean } = {}): Promise<PlazaDetail> {
  const number = requireNumber(n)
  const st = state(ctx)
  const repo = plazaRepo()
  const ours = (): boolean => st.details.get(number)?.repo === repo
  let stale: string | null = null
  if (opts.force || !ours() || Date.now() - st.details.get(number)!.at >= freshMs(ctx, DETAIL_FRESH_MS)) {
    try {
      await fetchDetail(ctx, repo, number, !!opts.force)
    } catch (err) {
      if (opts.strict || !ours()) throw err
      stale = errText(err)
    }
  }
  const d = st.details.get(number)!
  const v = await viewer(ctx, repo)
  return { item: d.item, comments: d.comments, canModerate: d.item.state === 'open' && canModerate(v, d.item.author), stale, viewer: v }
}

/** 发布、评论、提出异议前：要能写（有 Token、权限够），不能就说原因 */
async function writer(ctx: AppContext, repo: string): Promise<string> {
  const v = await viewer(ctx, repo)
  const token = getGithubToken(ctx)
  if (!v.canWrite || !token) throw new UserError(v.writeHint ?? '在设置里连接 GitHub Token 后才能发布、评论和提出异议')
  return token
}

/** 把一个手动作业发布到作业广场（要属于某门课：大家按课程找）；发布后它和那条连着 */
/**
 * 发布一个手动作业。属于某门课时科目是那门课的课程库仓库名；没有课程库的（不属于任何课）用 subject：自己填的科目名（如 语文）
 */
export async function publishToPlaza(ctx: AppContext, manualId: string, opts: { subject?: string } = {}): Promise<PlazaItem> {
  const repo = plazaRepo()
  const st = state(ctx)
  const find = (): ManualAssignment | undefined => listManualAssignments(ctx).find((x) => x.id === manualId)
  const m = find()
  if (!m) throw new UserError('找不到这个作业，可能已经删掉了')
  if (m.plaza && samePlazaRepo(m.plaza.repo, repo)) throw new UserError('这个作业已经在作业广场上了')
  const course = m.courseId ? ctx.config.course(m.courseId) : undefined
  const key = course ? plazaCourseKey(course) : plazaSubject(opts.subject)
  if (!key)
    throw new UserError(
      course ? '认不出这门课的课程代号，没法发布到作业广场' : `作业广场按科目分：选一门课，或者填一个科目名（1–${PLAZA_SUBJECT_MAX} 个字，不能有方括号、尖括号、斜杠）再发布`
    )
  // 每周的换成北京时间（作业广场上的都是北京时间；在北京的电脑上不变）
  const fields = readPlazaFields({ title: m.title, note: m.note, schedule: plazaSchedule(m.schedule, ctx.now()) })
  if (!fields) throw new UserError('作业的内容格式不对，没法发布')
  const token = await writer(ctx, repo)
  // 等网络的时候删掉了：发布了的照样在作业广场上，这里不再连。看板上的这份换成按北京时间算的（同一个时刻截止）；等的时候改了循环规则就只连上
  const link = (item: PlazaItem): void => {
    const cur = find()
    if (!cur) return
    const same = !changedFields({ ...fields, schedule: plazaSchedule(cur.schedule, ctx.now()) }, { ...fields, schedule: item.schedule }).length
    linkManualToPlaza(ctx, manualId, { repo, number: item.number, updatedAt: item.updatedAt }, same ? manualSchedule(item.schedule) : undefined)
  }
  // 上次发布没收到 GitHub 的回复（超时、读不出来），可能已经发上去了：先在作业广场上找那一次发的（自己发的，课程、名称、隐藏块里的时间都一样），
  // 找到了就连上它，不再发一条
  const unsure = st.unsure.get(manualId)
  if (unsure) {
    await fetchList(ctx, repo)
    const login = myLogin(ctx)?.toLowerCase()
    const same = (i: PlazaItem): boolean => i.updatedAt === unsure.updatedAt && i.title === unsure.title && sameCourseKey(i.course, unsure.course) && i.author.toLowerCase() === login
    const sent = st.list?.repo === repo ? st.list.items.find(same) : undefined
    if (sent) {
      st.unsure.delete(manualId)
      link(sent)
      return sent
    }
  }
  const block: PlazaBlock = { course: key, ...fields, updatedAt: ctx.now().toISOString() }
  let res: Response
  try {
    res = await githubSend(ctx, 'POST', `/repos/${repo}/issues`, token, { title: plazaIssueTitle(block), body: plazaItemBody(block), labels: [key] })
  } catch (err) {
    st.unsure.set(manualId, block)
    throw err
  }
  if (!res.ok) throw await plazaFailure(res, true, 'publish')
  const item = plazaItemFromIssue(await res.json().catch(() => null), repo)
  if (!item) {
    st.unsure.set(manualId, block)
    throw new UserError('已经发布了，但 GitHub 返回的内容读不出来，请刷新作业广场看看')
  }
  st.unsure.delete(manualId)
  link(item)
  st.published.set(item.number, { repo, item, at: Date.now() })
  if (st.list?.repo === repo) st.list.items = [item, ...st.list.items.filter((i) => i.number !== item.number)]
  return item
}

/** 拉取到自己的看板：新建一个和这条连着的手动作业（有同一门课的就属于那门课）。已经拉取过（或自己发布的）报错，不拉第二份 */
export async function pullFromPlaza(ctx: AppContext, n: number): Promise<ManualAssignment> {
  const number = requireNumber(n)
  const repo = plazaRepo()
  const st = state(ctx)
  const pulled = (): boolean => listManualAssignments(ctx).some((m) => !!m.plaza && samePlazaRepo(m.plaza.repo, repo) && m.plaza.number === number)
  if (pulled()) throw new UserError('已经拉取到看板上了')
  const item = (st.list?.repo === repo ? st.list.items.find((i) => i.number === number) : undefined) ?? (await plazaDetail(ctx, number)).item
  if (item.state !== 'open') throw new UserError('这条作业已经从作业广场删掉了')
  // 等网络的时候又点了一次
  if (pulled()) throw new UserError('已经拉取到看板上了')
  const course = ctx.config.get().courses.find((c) => {
    const k = plazaCourseKey(c)
    return !!k && sameCourseKey(k, item.course)
  })
  // 每周的按北京时间算（在哪个时区都在同一个时刻截止）
  return createManualAssignment(ctx, { title: item.title, note: item.note, courseId: course?.id ?? null, schedule: manualSchedule(item.schedule) }, { repo, number, updatedAt: item.updatedAt })
}

/** 发一条评论（或异议、处理结果）；GitHub 的读接口还没跟上时也能马上看到 */
async function postComment(ctx: AppContext, repo: string, token: string, number: number, body: string, failure?: string): Promise<void> {
  const res = await githubSend(ctx, 'POST', `/repos/${repo}/issues/${number}/comments`, token, { body })
  if (!res.ok) {
    const err = await plazaFailure(res, true, 'comment')
    throw failure ? new UserError(`${failure}：${err.message}`, err.detail) : err
  }
  const st = state(ctx)
  const raw = await res.json().catch(() => null)
  if (plazaRawComment(raw)) st.posted.set(number, [...(st.posted.get(number) ?? []), raw])
}

export async function commentOnPlaza(ctx: AppContext, n: number, text: string): Promise<PlazaDetail> {
  const number = requireNumber(n)
  // 普通评论里的隐藏块去掉：不能冒充异议、处理结果
  const body = typeof text === 'string' ? stripHiddenBlocks(text.replace(/\r\n?/g, '\n')).trim() : ''
  if (!body) throw new UserError('请先写点什么')
  if (body.length > PLAZA_COMMENT_MAX) throw new UserError(`评论最多 ${PLAZA_COMMENT_MAX} 个字`)
  const repo = plazaRepo()
  const token = await writer(ctx, repo)
  await postComment(ctx, repo, token, number, body)
  return plazaDetail(ctx, number, { force: true })
}

/**
 * 删掉讨论里的一条（#47）：自己发的评论、自己提的还没处理的异议（撤回）；管理员什么都能删（见 canDeleteComment）。
 * 删之前重新读一次讨论（这期间异议被处理了就不能撤回了，读不到最新的不删）；已经不在了（别处删掉了）也算删掉了。
 * 管理员删掉处理结果：那条异议又变回待处理（作业广场上的内容不变）；删掉处理过的异议：处理结果留着（讨论里写「一条已删掉的异议」）
 */
export async function deletePlazaComment(ctx: AppContext, n: number, commentId: number): Promise<PlazaDetail> {
  const number = requireNumber(n)
  if (!Number.isSafeInteger(commentId) || commentId <= 0) throw new UserError('找不到这条评论，可能已经删掉了')
  const repo = plazaRepo()
  const token = await writer(ctx, repo)
  const d = await plazaDetail(ctx, number, { force: true, strict: true })
  const c = d.comments.find((x) => x.id === commentId)
  if (!c) return d
  if (!canDeleteComment(d.viewer, c)) throw new UserError(deleteCommentDenied(c))
  const res = await githubSend(ctx, 'DELETE', `/repos/${repo}/issues/comments/${commentId}`, token)
  // 404 / 410：已经不在了（别处刚删掉）
  if (!res.ok && res.status !== 404 && res.status !== 410) throw await plazaFailure(res, true, 'delete')
  const st = state(ctx)
  st.deleted.set(commentId, { issue: number, at: Date.now() })
  const posted = (st.posted.get(number) ?? []).filter((r) => plazaRawComment(r)?.id !== commentId)
  if (posted.length) st.posted.set(number, posted)
  else st.posted.delete(number)
  // 接着重新读一次；读不到（连不上、次数用完了）时显示之前读到的：先从里面拿掉这一条（评论数减一，删掉处理结果时异议跟着变回待处理），删掉了的不会还在
  const old = st.details.get(number)
  if (old?.repo === repo) {
    const kept = old.raw.filter((r) => plazaRawComment(r)?.id !== commentId)
    const comments = plazaThread(kept, old.item.author)
    const item = { ...old.item, comments: Math.max(old.item.comments - 1, comments.length) }
    st.details.set(number, { ...old, item, raw: kept, comments })
    if (st.list?.repo === repo) st.list.items = st.list.items.map((i) => (i.number === number ? item : i))
  }
  return plazaDetail(ctx, number, { force: true })
}

/** 改的内容和理由（和打开表单时的内容）：类型、长度都要对 */
function cleanObjection(input: unknown): { fields: PlazaFields; reason: string; seen: PlazaFields | null } {
  const i = (input && typeof input === 'object' ? input : {}) as { fields?: unknown; reason?: unknown; seen?: unknown }
  const fields = readPlazaFields(i.fields)
  if (!fields) throw new UserError('内容的格式不对：名称必填、最多 200 个字，说明最多 2000 个字')
  const reason = typeof i.reason === 'string' ? i.reason.replace(/\r\n?/g, '\n').trim() : ''
  if (!reason) throw new UserError('请写一下理由（为什么要这样改）')
  if (reason.length > PLAZA_REASON_MAX) throw new UserError(`理由最多 ${PLAZA_REASON_MAX} 个字`)
  const seen = i.seen === undefined ? null : readPlazaFields(i.seen)
  if (i.seen !== undefined && !seen) throw new UserError('格式不对')
  return { fields, reason, seen }
}

/**
 * 提出异议：改成 fields + 理由（和现在一样的不发）。seen：打开表单时的内容（表单按它填好）；
 * 这期间这条又改过的话只提自己改了的那几项，别的照现在的（不把别人刚改的又改回去，见 rebaseFields）
 */
export async function objectOnPlaza(ctx: AppContext, n: number, input: { fields: PlazaFields; reason: string; seen?: PlazaFields }): Promise<PlazaDetail> {
  const number = requireNumber(n)
  const { fields, reason, seen } = cleanObjection(input)
  const repo = plazaRepo()
  const token = await writer(ctx, repo)
  const { item } = await plazaDetail(ctx, number, { force: true, strict: true })
  if (item.state !== 'open') throw new UserError('这条作业已经从作业广场删掉了')
  const proposed = seen ? rebaseFields(item, seen, fields) : fields
  if (!changedFields(item, proposed).length) throw new UserError('和现在的内容一样，没有要改的')
  await postComment(ctx, repo, token, number, plazaObjectionBody(item, proposed, reason))
  return plazaDetail(ctx, number, { force: true })
}

/** 正文改成 fields（发布的人或管理员才能改，GitHub 也只让他们改）；拉取的那份马上跟着改 */
async function patchItem(ctx: AppContext, repo: string, token: string, cur: PlazaItem, fields: PlazaFields): Promise<void> {
  const st = state(ctx)
  const block: PlazaBlock = { course: cur.course, ...fields, updatedAt: ctx.now().toISOString() }
  const res = await githubSend(ctx, 'PATCH', `/repos/${repo}/issues/${cur.number}`, token, { title: plazaIssueTitle(block), body: plazaItemBody(block) })
  if (!res.ok) throw await plazaFailure(res, true, 'moderate')
  const item = plazaItemFromIssue(await res.json().catch(() => null), repo) ?? { ...cur, ...block }
  // cur 可能就是上一次刚写上去的（读接口还没跟上）：那之前的版本也还算旧的
  st.written.set(cur.number, { item, old: [...(st.written.get(cur.number)?.old ?? []), cur.updatedAt], at: Date.now() })
  if (st.list?.repo === repo) st.list.items = st.list.items.map((i) => (i.number === cur.number ? item : i))
  follow(ctx, repo, [item])
}

/** 要能处理这一条（发布的人或管理员），返回最新的详情（读不到最新的就报错，不按之前读到的处理） */
async function moderated(ctx: AppContext, number: number): Promise<PlazaDetail> {
  const d = await plazaDetail(ctx, number, { force: true, strict: true })
  if (d.item.state !== 'open') throw new UserError('这条作业已经从作业广场删掉了')
  if (!d.canModerate) throw new UserError('只有发布这条作业的人和作业广场的管理员能做这个')
  return d
}

/**
 * 通过 / 拒绝一条异议：通过时把作业改成异议里的内容，再在讨论里记下结果和处理的内容（改好了但没记下时再点一次就行）。
 * seen：点的时候界面上看到的异议内容；和重新读到的不一样（提出的人刚在 GitHub 上改过评论）就不处理，不按没看过的内容改
 */
export async function decideObjection(ctx: AppContext, n: number, objection: number, approve: boolean, seen: PlazaFields): Promise<PlazaDetail> {
  const number = requireNumber(n)
  if (typeof approve !== 'boolean') throw new UserError('格式不对')
  const shown = readPlazaFields(seen)
  if (!shown) throw new UserError('格式不对')
  const repo = plazaRepo()
  const token = await writer(ctx, repo)
  const d = await moderated(ctx, number)
  const c = d.comments.find((x) => x.id === objection && x.kind === 'objection')
  if (!c?.objection) throw new UserError('找不到这条异议，可能已经删掉了')
  if (c.objection.status !== 'pending') throw new UserError('这条异议已经处理过了')
  const fields = c.objection.fields
  if (changedFields(shown, fields).length) throw new UserError('这条异议刚被提出的人改过，请重新看一下改成了什么再处理')
  if (approve && changedFields(d.item, fields).length) await patchItem(ctx, repo, token, d.item, fields)
  await postComment(
    ctx,
    repo,
    token,
    number,
    plazaDecisionBody(repo, number, objection, approve, fields),
    approve ? '作业已经按异议改好了，但没能在讨论里记下「已通过」，请再点一次「通过」' : undefined
  )
  return plazaDetail(ctx, number, { force: true })
}

/** 发布的人或管理员直接修改 */
export async function editPlazaItem(ctx: AppContext, n: number, input: PlazaFields): Promise<PlazaDetail> {
  const number = requireNumber(n)
  const fields = readPlazaFields(input)
  if (!fields) throw new UserError('内容的格式不对：名称必填、最多 200 个字，说明最多 2000 个字')
  const repo = plazaRepo()
  const token = await writer(ctx, repo)
  const d = await moderated(ctx, number)
  if (!changedFields(d.item, fields).length) throw new UserError('没有改动')
  await patchItem(ctx, repo, token, d.item, fields)
  return plazaDetail(ctx, number, { force: true })
}

/**
 * 发布的人或管理员从作业广场删掉（GitHub 上关掉这个 issue）。拉取了的同学看板上的那份还在，只是不再跟着改；
 * 自己看板上和它连着的那份（自己发布的、拉取的）不再连着：发布的人改好后能重新发布
 */
export async function closePlazaItem(ctx: AppContext, n: number): Promise<void> {
  const number = requireNumber(n)
  const repo = plazaRepo()
  const token = await writer(ctx, repo)
  await moderated(ctx, number)
  const res = await githubSend(ctx, 'PATCH', `/repos/${repo}/issues/${number}`, token, { state: 'closed', state_reason: 'not_planned' })
  if (!res.ok) throw await plazaFailure(res, true, 'moderate')
  const st = state(ctx)
  st.closed.add(number)
  st.written.delete(number)
  st.details.delete(number)
  if (st.list?.repo === repo) st.list.items = st.list.items.filter((i) => i.number !== number)
  unlinkPlaza(ctx, repo, number)
}

/**
 * 刷新（手动、定时、打开窗口时）之后：看板上有和作业广场连着的作业时读一次作业广场，那边改过的跟着改。
 * 有 Token 时每次都重新读（没变时 GitHub 回 304，不算次数）；没 Token 时 304 也算次数，几分钟内读过的就不再读（见 freshMs）
 */
export async function followPlazaAfterRefresh(ctx: AppContext): Promise<void> {
  const repo = plazaRepo()
  try {
    if (!listManualAssignments(ctx).some((m) => !!m.plaza && samePlazaRepo(m.plaza.repo, repo))) return
    await listPlaza(ctx, { force: !!readToken(ctx) })
  } catch (err) {
    console.error('[plaza] 刷新后读作业广场失败:', err)
  }
}
