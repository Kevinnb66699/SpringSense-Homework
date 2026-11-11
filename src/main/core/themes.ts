// 主题工坊（#46）：读写公开的 GitHub 仓库（一个主题 = 一个 issue，格式见 shared/themes.ts）。做法和作业广场（core/plaza.ts）一样：
// 读不用 Token（公开仓库）。响应的 ETag 记在内存里，下次带 If-None-Match，没变时回 304（带 Token 时不算次数，不带 Token 照样算）。
// 有 Token 时 30 秒内读过的列表直接用；没 Token 时 GitHub 按网络出口每小时只给 60 次（同一个校园网的同学一起算），读过的 5 分钟内直接用。
// 发布、点 👍 要 Token（public_repo / repo 权限）；更新、删除 = 发布的人或管理员（对仓库有 push 权限）。
// 自己点过哪些 👍：有 Token 时用 GraphQL 一次问一批（viewerHasReacted），列表只多等一次往返。GitHub 写后读有几秒延迟：自己刚写的在本地叠加一分钟
import { createHash } from 'node:crypto'
import {
  canEditTheme,
  myLikeId,
  normalizeThemeCss,
  reactionId,
  readThemeFields,
  THEMES_REPO,
  themeBodyError,
  themeCssError,
  themeFromIssue,
  themeIssueBody,
  themePreview,
  themeRemoteError,
  themeWriteHint,
  validThemesRepo,
  viewerLikes,
  type ThemeBlock,
  type ThemeFields,
  type ThemeItem,
  type ThemeList,
  type ThemeViewer
} from '@shared/themes'
import { customCssBytes } from '@shared/customCss'
import { getGithubToken, githubTokenUnreadable, type AppContext } from './context'
import { UserError } from './errors'
import { githubGet, githubSend, NETWORK_UNREACHABLE, TOKEN_INVALID } from './githubApi'

const LIST_FRESH_MS = 30_000
/** 没 Token 时：读过的列表这么久内直接用（每小时只有 60 次，同一个网络出口的同学一起算，304 也算次数） */
const ANON_FRESH_MS = 5 * 60_000
const ADMIN_FRESH_MS = 10 * 60_000
/** 刚写过的（发布、更新、点 👍）：读接口最多这么久跟不上（过了就用读到的） */
const WRITTEN_MS = 60_000
/** 列表最多读这么多页（每页 100 条） */
const LIST_PAGES = 5
/** 一个主题的 👍 最多读这么多页（取消 👍 时找自己点的那个） */
const REACTION_PAGES = 3
/** GraphQL 一次最多问这么多个主题点没点过 👍（几批一起发） */
const LIKES_BATCH = 100
export const THEMES_CLOSED = '主题工坊还没开放'
const GONE = '这个主题已经不在了（可能被删掉了），请刷新主题工坊'
const BAD_JSON = 'GitHub 返回的内容读不出来，请稍后再试'
const NO_RIGHT = '只有发布这个主题的人和主题工坊的管理员能改它'

interface Cached {
  etag: string | null
  data: unknown
}

/** 列表里的一个主题和它的 CSS */
interface Entry {
  item: ThemeItem
  css: string
}

interface State {
  /** `${anon|token} ${path}` → 上次的 ETag 和内容 */
  responses: Map<string, Cached>
  list: { repo: string; closed: boolean; items: ThemeItem[]; css: Map<number, string>; at: number; fetchedAt: string } | null
  /** 有没有 push 权限（按 Token 记：换了 Token 重新问） */
  admin: { key: string; value: boolean; at: number } | null
  /** 读的时候 401 了的 Token（之后读不带它；发布、点 👍 前要在设置里重新设置） */
  badToken: string | null
  /** 这次运行里刚发布的（列表偶尔晚几秒才有它）：列表里还没有时放在最前面，读到了、删掉了、过了一分钟就不记了 */
  published: Map<number, { repo: string; entry: Entry; at: number }>
  /** 刚更新的：读到的还是更新之前的那几版（隐藏块里的 updatedAt）时用它 */
  written: Map<number, { entry: Entry; old: string[]; at: number }>
  /** 刚删掉的 */
  closed: Set<number>
  /** 刚点的 / 取消的 👍：读到的跟不上时用它（一分钟）；id = 刚点的那个 reaction（这期间读到的还没有它，取消时用这个） */
  likes: Map<number, { liked: boolean; likes: number; id: number | null; at: number }>
  /** 自己点过的 👍（按 Token 记）：主题的编号 → reaction 的 id（取消时要用；GraphQL 读到的不知道 id，是 null，取消时再找） */
  mine: { key: string; ids: Map<number, number | null> } | null
  /** 正在读的列表：这期间要读的等它，不再读一次 */
  listing: { repo: string; done: Promise<void> } | null
  /** 上次发布没收到 GitHub 的回复（超时、读不出来），可能已经发上去了：那一次的隐藏块（再发布同名的之前先找它） */
  unsure: ThemeBlock | null
}

const states = new WeakMap<AppContext, State>()

function state(ctx: AppContext): State {
  let s = states.get(ctx)
  if (!s) {
    s = {
      responses: new Map(),
      list: null,
      admin: null,
      badToken: null,
      published: new Map(),
      written: new Map(),
      closed: new Set(),
      likes: new Map(),
      mine: null,
      listing: null,
      unsure: null
    }
    states.set(ctx, s)
  }
  return s
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const pad = (n: number): string => String(n).padStart(2, '0')
/** 只记 Token 的指纹（不在内存里多放一份 Token） */
const tokenKey = (token: string): string => createHash('sha256').update(token).digest('hex').slice(0, 16)

/** 主题工坊的仓库：默认 THEMES_REPO；SPRINGSENSE_THEMES_REPO 可以换（测试用） */
export function themesRepo(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.SPRINGSENSE_THEMES_REPO?.trim()
  return v && validThemesRepo(v) ? v : THEMES_REPO
}

type Action = 'read' | 'publish' | 'like' | 'moderate'

/** GitHub 的失败 → 中文说明（次数用完了、Token 失效、没有权限、已经不在了、GitHub 出错） */
async function themesFailure(res: Response, authed: boolean, action: Action): Promise<UserError> {
  const text = await res.text().catch(() => '')
  if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(text))) {
    if (/secondary rate limit/i.test(text)) return new UserError('操作得太快了，GitHub 让等一会儿再试', text)
    const reset = Number(res.headers.get('x-ratelimit-reset'))
    const at = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : null
    const when = at ? `，约 ${pad(at.getHours())}:${pad(at.getMinutes())} 恢复` : '，请过一会儿再试'
    return new UserError(`GitHub 接口的请求次数用完了${when}${authed ? '' : '（没连接 GitHub Token 时每小时只有 60 次，在设置里连接 Token 能多很多）'}`, text)
  }
  if (res.status === 401) return new UserError(TOKEN_INVALID, text)
  if (res.status === 403 || res.status === 404 || res.status === 410) {
    if (action === 'publish') return new UserError(`${THEMES_CLOSED}，或者这个 GitHub Token 不能在那里发布（需要勾选了 public_repo 或 repo 权限的 classic Token）`, text)
    if (action === 'moderate') return new UserError(res.status === 403 ? NO_RIGHT : GONE, text)
    if (action === 'like' && res.status === 403) return new UserError('GitHub 不让这个 Token 点 👍（需要勾选了 public_repo 或 repo 权限的 classic Token）', text)
    if (res.status === 403) return new UserError(`读不了主题工坊（${res.status}）`, text)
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

/** 取消 👍 用的 DELETE（githubApi 的 githubSend 只有 POST / PATCH）：同样的请求头，连不上抛 NETWORK_UNREACHABLE */
async function githubDelete(ctx: AppContext, path: string, token: string): Promise<Response> {
  try {
    return await ctx.fetch(`${ctx.githubApiBase}${path}`, {
      method: 'DELETE',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'SpringSense-Homework', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000)
    })
  } catch (err) {
    throw new UserError(NETWORK_UNREACHABLE, errText(err))
  }
}

/** 读的时候用的 Token：有、而且没有 401 过 */
function readToken(ctx: AppContext): string | null {
  const token = getGithubToken(ctx)
  return token && state(ctx).badToken !== tokenKey(token) ? token : null
}

/** 读过的这么久内直接用：没 Token 时长一些（见文件开头） */
const freshMs = (ctx: AppContext): number => (readToken(ctx) ? LIST_FRESH_MS : ANON_FRESH_MS)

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
    if (!res.ok) throw await themesFailure(res, !!token, 'read')
    const data = await json(res)
    st.responses.set(key, { etag: res.headers.get('etag'), data })
    return { missing: false, data }
  }
}

/** 有没有主题工坊仓库的 push 权限（管理员）。连不上、没 Token 当作不是 */
async function isAdmin(ctx: AppContext, token: string, repo: string, force: boolean): Promise<boolean> {
  const st = state(ctx)
  const key = `${tokenKey(token)} ${repo}`
  if (!force && st.admin?.key === key && Date.now() - st.admin.at < ADMIN_FRESH_MS) return st.admin.value
  try {
    const res = await githubGet(ctx, `/repos/${repo}`, token)
    if (res.status === 401) st.badToken = tokenKey(token)
    const value = res.ok ? ((await json(res)) as { permissions?: { push?: unknown } } | null)?.permissions?.push === true : false
    st.admin = { key, value, at: Date.now() }
    return value
  } catch (err) {
    console.error('[themes] 读管理员权限失败:', err)
    return false
  }
}

/** 现在的账号在主题工坊能做什么 */
async function viewer(ctx: AppContext, repo: string, force = false): Promise<ThemeViewer> {
  const token = getGithubToken(ctx)
  const bad = !!token && state(ctx).badToken === tokenKey(token)
  const login = token && !bad ? ctx.config.get().github.login : null
  let hint = bad ? TOKEN_INVALID : themeWriteHint({ hasToken: !!token, tokenUnreadable: githubTokenUnreadable(ctx), scopes: ctx.config.get().github.scopes })
  if (!hint && !login) hint = '在设置里重新连接 GitHub Token 后才能发布主题、点 👍'
  const admin = token && login ? await isAdmin(ctx, token, repo, force) : false
  // 读权限时才发现 Token 失效了
  if (token && state(ctx).badToken === tokenKey(token)) return { login: null, canWrite: false, writeHint: TOKEN_INVALID, admin: false }
  return { login, canWrite: !hint, writeHint: hint, admin }
}

/** 自己点过的 👍（按现在的 Token；换了 Token 重新记） */
function mine(ctx: AppContext): Map<number, number | null> {
  const st = state(ctx)
  const token = readToken(ctx)
  const key = token ? tokenKey(token) : ''
  if (st.mine?.key !== key) st.mine = { key, ids: new Map() }
  return st.mine.ids
}

/** 读一个主题的 👍，找自己点的那个（reaction 的 id）；没点过返回 null */
async function findMyLike(ctx: AppContext, repo: string, number: number, login: string): Promise<number | null> {
  for (let page = 1; page <= REACTION_PAGES; page++) {
    const got = await cachedGet(ctx, `/repos/${repo}/issues/${number}/reactions?content=${encodeURIComponent('+1')}&per_page=100&page=${page}`)
    if (got.missing || !Array.isArray(got.data)) return null
    const id = myLikeId(got.data, login)
    if (id !== null) return id
    if (got.data.length < 100) return null
  }
  return null
}

/** GraphQL：这些主题（编号是校验过的正整数，直接拼进去）上现在的账号点没点过 👍；别名 t<编号>（viewerLikes 按它读） */
const likesQuery = (numbers: number[]): string =>
  `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${numbers.map((n) => `t${n}: issue(number: ${n}) { reactionGroups { content viewerHasReacted } }`).join(' ')} } }`

/**
 * 有 Token 时：有 👍 的主题里哪些是自己点的。用 GraphQL 一次问一批（每批最多 LIKES_BATCH 个，几批一起发）：列表只多等一次往返，
 * 不再是每个有 👍 的主题读一次 reactions（有很多主题时要等好几秒）。reaction 的 id 这里不知道（记 null），取消 👍 时再找（findMyLike）。
 * 一批读不出来只记日志，那几个按之前知道的
 */
async function readMyLikes(ctx: AppContext, repo: string, entries: Entry[]): Promise<void> {
  const token = readToken(ctx)
  if (!token || !myLogin(ctx)) return
  const ids = mine(ctx)
  for (const e of entries) if (!e.item.likes) ids.delete(e.item.number)
  const todo = entries.filter((e) => e.item.likes > 0).map((e) => e.item.number)
  const [owner, name] = repo.split('/')
  const batches = Array.from({ length: Math.ceil(todo.length / LIKES_BATCH) }, (_, i) => todo.slice(i * LIKES_BATCH, (i + 1) * LIKES_BATCH))
  await Promise.all(
    batches.map(async (numbers) => {
      try {
        const res = await githubSend(ctx, 'POST', '/graphql', token, { query: likesQuery(numbers), variables: { owner, name } })
        if (!res.ok) throw await themesFailure(res, true, 'read')
        for (const [n, liked] of viewerLikes(await json(res), numbers)) {
          if (!liked) ids.delete(n)
          else if (!ids.has(n)) ids.set(n, null)
        }
      } catch (err) {
        console.error('[themes] 读 👍 失败:', err)
      }
    })
  )
}

/**
 * 读到的还是更新之前的那几版（读接口还没跟上）：用刚写上去的（👍 用读到的）。读到写上去的这一版：用读到的，接着记着；
 * 读到别的版本（别人之后又改的）、或者改了已经一分钟了：用读到的，不再记着。不比较隐藏块里的时间（那是各人电脑上的时间，钟不一样准）
 */
function newest(st: State, e: Entry): Entry {
  const w = st.written.get(e.item.number)
  if (!w) return e
  const fresh = Date.now() - w.at < WRITTEN_MS
  if (fresh && w.old.includes(e.item.updatedAt)) return { item: { ...w.entry.item, likes: e.item.likes }, css: w.entry.css }
  if (!fresh || e.item.updatedAt !== w.entry.item.updatedAt) st.written.delete(e.item.number)
  return e
}

/** 自己点过没有、👍 的个数：刚点过的一分钟内用点的时候的（读接口跟不上），之后用读到的 */
function withLike(ctx: AppContext, item: ThemeItem): ThemeItem {
  const st = state(ctx)
  const l = st.likes.get(item.number)
  if (l && Date.now() - l.at < WRITTEN_MS) return { ...item, liked: l.liked, likes: l.likes }
  if (l) st.likes.delete(item.number)
  return { ...item, liked: !!myLogin(ctx) && mine(ctx).has(item.number) }
}

/** 👍 多的在前，一样多的新发布的在前 */
const byLikes = (a: ThemeItem, b: ThemeItem): number => b.likes - a.likes || b.number - a.number

/** 读列表；正在读的话等那一次 */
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
      st.list = { repo, closed: true, items: [], css: new Map(), at: Date.now(), fetchedAt: ctx.now().toISOString() }
      return
    }
    if (!Array.isArray(got.data)) throw new UserError(BAD_JSON)
    raw.push(...got.data)
    if (got.data.length < 100) break
  }
  const parsed = raw.map((r) => themeFromIssue(r, repo)).filter((e): e is Entry => !!e)
  await readMyLikes(ctx, repo, parsed)
  // 刚删掉的不要、刚更新的用写上去的：读完 👍 再叠加（读 👍 的时候可能正好改完、删完，不能拿开始读时的样子盖掉）
  const read = parsed.filter((e) => !st.closed.has(e.item.number)).map((e) => newest(st, e))
  // 刚发布的列表里还没有（读接口没跟上）：放在最前面；读到了、删掉了、过了一分钟就不再记着
  const seen = new Set(read.map((e) => e.item.number))
  for (const [n, p] of st.published) if (p.repo !== repo || seen.has(n) || st.closed.has(n) || Date.now() - p.at >= WRITTEN_MS) st.published.delete(n)
  const fresh = [...st.published.values()].map((p) => p.entry).sort((a, b) => b.item.number - a.item.number)
  const entries = [...fresh, ...read.sort((a, b) => byLikes(a.item, b.item))].map((e) => ({ ...e, item: withLike(ctx, e.item) }))
  st.list = { repo, closed: false, items: entries.map((e) => e.item), css: new Map(entries.map((e) => [e.item.number, e.css])), at: Date.now(), fetchedAt: ctx.now().toISOString() }
}

/** 列表里的这一个换成 item（位置不变；没有就不动） */
function replaceInList(st: State, repo: string, item: ThemeItem, css?: string): void {
  if (st.list?.repo !== repo) return
  st.list.items = st.list.items.map((i) => (i.number === item.number ? item : i))
  if (css !== undefined && st.list.css.has(item.number)) st.list.css.set(item.number, css)
}

/** 主题工坊的主题（👍 多的在前）。读不到时有之前读到的就用之前的（stale 说原因），没有就抛错 */
export async function listThemes(ctx: AppContext, opts: { force?: boolean } = {}): Promise<ThemeList> {
  const st = state(ctx)
  const repo = themesRepo()
  const ours = (): boolean => st.list?.repo === repo
  let stale: string | null = null
  if (opts.force || !ours() || Date.now() - st.list!.at >= freshMs(ctx)) {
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
  if (!Number.isSafeInteger(n) || (n as number) <= 0) throw new UserError('主题工坊里没有这个主题')
  return n as number
}

/** 单独读一个主题（更新、删除之前要最新的；套用时列表里没有的） */
async function fetchEntry(ctx: AppContext, repo: string, number: number): Promise<Entry> {
  const st = state(ctx)
  const got = await cachedGet(ctx, `/repos/${repo}/issues/${number}`)
  if (st.closed.has(number)) throw new UserError(GONE)
  let parsed: Entry | null
  if (got.missing) {
    // 刚发布的：读接口一会儿还读不到（404）。用发布时 GitHub 回的那份（更新过的话是更新后的）；更新、删除直接发给主库，照样能成
    const p = st.published.get(number)
    if (!p || p.repo !== repo || Date.now() - p.at >= WRITTEN_MS) throw new UserError(GONE)
    parsed = p.entry
  } else {
    const data = got.data as { state?: unknown } | null
    if (data?.state !== 'open') throw new UserError(GONE)
    parsed = themeFromIssue(got.data, repo)
    if (!parsed) throw new UserError('这一条不是主题工坊的主题（内容格式不对），读不出来')
  }
  const e = newest(st, parsed)
  return { ...e, item: withLike(ctx, e.item) }
}

/** 一个主题的 CSS（套用时）：列表里读到的那份（没有就单独读）；按自定义 CSS 的规则再查一遍，不能用时报错（网上的地址说给看的人听） */
export async function themeCss(ctx: AppContext, n: number): Promise<string> {
  const number = requireNumber(n)
  const st = state(ctx)
  const repo = themesRepo()
  const listed = st.list?.repo === repo ? st.list.css.get(number) : undefined
  const css = listed ?? (await fetchEntry(ctx, repo, number)).css
  const error = themeRemoteError(css) ?? themeCssError(css)
  if (error) throw new UserError(error)
  return css
}

/** 发布、点 👍 前：要能写（有 Token、权限够），不能就说原因 */
async function writer(ctx: AppContext, repo: string): Promise<string> {
  const v = await viewer(ctx, repo)
  const token = getGithubToken(ctx)
  if (!v.canWrite || !token) throw new UserError(v.writeHint ?? '在设置里连接 GitHub Token 后才能发布主题、点 👍')
  return token
}

/** 名称、介绍：类型、长度都要对 */
function cleanFields(input: unknown): ThemeFields {
  const fields = readThemeFields(input)
  if (!fields) throw new UserError('名称或介绍的格式不对：名称必填、最多 40 个字、不能换行，介绍最多 200 个字')
  return fields
}

/** 要发布的 CSS：统一换行，再按规则检查（空的、太大、引用网上的地址都不行） */
function cleanCss(css: unknown): string {
  if (typeof css !== 'string') throw new UserError('主题的 CSS 只能是文字')
  const out = normalizeThemeCss(css)
  const error = themeCssError(out)
  if (error) throw new UserError(error)
  return out
}

/** 正文：太长（GitHub 不收）时报错 */
function bodyFor(block: ThemeBlock, css: string): string {
  const body = themeIssueBody(block, css)
  const error = themeBodyError(body)
  if (error) throw new UserError(error)
  return body
}

/** GitHub 回的 issue 读不出来时：按发出去的内容拼一个 */
function localItem(repo: string, number: number, author: string, createdAt: string, block: ThemeBlock, css: string): ThemeItem {
  return { ...block, number, url: `https://github.com/${repo}/issues/${number}`, author, createdAt, likes: 0, liked: false, preview: themePreview(css), cssError: themeRemoteError(css) }
}

/** 发布：名称、介绍、CSS（一般是自己现在的自定义 CSS）。要 Token；发布的 CSS 先按规则检查 */
export async function publishTheme(ctx: AppContext, input: { name?: unknown; description?: unknown; css?: unknown }): Promise<ThemeItem> {
  const i = (input && typeof input === 'object' ? input : {}) as { name?: unknown; description?: unknown; css?: unknown }
  const fields = cleanFields({ name: i.name, description: i.description ?? '' })
  const css = cleanCss(i.css)
  const repo = themesRepo()
  const st = state(ctx)
  const token = await writer(ctx, repo)
  const bytes = customCssBytes(css)
  // 上次同名的发布没收到 GitHub 的回复（超时、读不出来），可能已经发上去了：先在主题工坊里找那一次发的（自己发的、名称和隐藏块里的时间都一样）
  if (st.unsure && st.unsure.name === fields.name) {
    const unsure = st.unsure
    await fetchList(ctx, repo)
    const login = myLogin(ctx)?.toLowerCase()
    const sent = st.list?.repo === repo ? st.list.items.find((x) => x.updatedAt === unsure.updatedAt && x.name === unsure.name && x.author.toLowerCase() === login) : undefined
    if (sent) {
      st.unsure = null
      if (sent.bytes === bytes && sent.description === fields.description && st.list?.css.get(sent.number) === css) return sent
      throw new UserError(`上次的发布其实已经成功了：主题工坊里已经有「${sent.name}」，要换内容的话点它的「更新」`)
    }
  }
  const block: ThemeBlock = { ...fields, updatedAt: ctx.now().toISOString(), bytes }
  const body = bodyFor(block, css)
  let res: Response
  try {
    res = await githubSend(ctx, 'POST', `/repos/${repo}/issues`, token, { title: fields.name, body })
  } catch (err) {
    st.unsure = block
    throw err
  }
  if (!res.ok) throw await themesFailure(res, true, 'publish')
  const parsed = themeFromIssue(await res.json().catch(() => null), repo)
  if (!parsed) {
    st.unsure = block
    throw new UserError('已经发布了，但 GitHub 返回的内容读不出来，请刷新主题工坊看看')
  }
  st.unsure = null
  st.published.set(parsed.item.number, { repo, entry: parsed, at: Date.now() })
  if (st.list?.repo === repo) {
    st.list.items = [parsed.item, ...st.list.items.filter((x) => x.number !== parsed.item.number)]
    st.list.css.set(parsed.item.number, css)
  }
  return parsed.item
}

/** 要能改这个主题（发布的人或管理员），返回最新的（读不到最新的就报错，不按之前读到的改） */
async function editable(ctx: AppContext, repo: string, number: number): Promise<Entry> {
  const e = await fetchEntry(ctx, repo, number)
  if (!canEditTheme(await viewer(ctx, repo), e.item.author)) throw new UserError(NO_RIGHT)
  return e
}

/** 发布的人或管理员更新：名称、介绍；css 不传时 CSS 不变 */
export async function editTheme(ctx: AppContext, n: number, input: { name?: unknown; description?: unknown; css?: unknown }): Promise<ThemeItem> {
  const number = requireNumber(n)
  const i = (input && typeof input === 'object' ? input : {}) as { name?: unknown; description?: unknown; css?: unknown }
  const fields = cleanFields({ name: i.name, description: i.description ?? '' })
  const newCss = i.css === undefined ? null : cleanCss(i.css)
  const repo = themesRepo()
  const st = state(ctx)
  const token = await writer(ctx, repo)
  const cur = await editable(ctx, repo, number)
  const css = newCss ?? cur.css
  if (fields.name === cur.item.name && fields.description === cur.item.description && css === cur.css) throw new UserError('没有改动')
  const block: ThemeBlock = { ...fields, updatedAt: ctx.now().toISOString(), bytes: customCssBytes(css) }
  const res = await githubSend(ctx, 'PATCH', `/repos/${repo}/issues/${number}`, token, { title: fields.name, body: bodyFor(block, css) })
  if (!res.ok) throw await themesFailure(res, true, 'moderate')
  const parsed = themeFromIssue(await res.json().catch(() => null), repo)
  const item: ThemeItem = { ...(parsed?.item ?? localItem(repo, number, cur.item.author, cur.item.createdAt, block, css)), likes: cur.item.likes, liked: cur.item.liked }
  // cur 可能就是上一次刚写上去的（读接口还没跟上）：那之前的版本也还算旧的
  st.written.set(number, { entry: { item, css }, old: [...(st.written.get(number)?.old ?? []), cur.item.updatedAt], at: Date.now() })
  const p = st.published.get(number)
  if (p) p.entry = { item, css }
  replaceInList(st, repo, item, css)
  return item
}

/** 发布的人或管理员从主题工坊删掉（GitHub 上关掉这个 issue）；已经套用了的同学不受影响（套用是复制了一份） */
export async function closeTheme(ctx: AppContext, n: number): Promise<void> {
  const number = requireNumber(n)
  const repo = themesRepo()
  const token = await writer(ctx, repo)
  await editable(ctx, repo, number)
  const res = await githubSend(ctx, 'PATCH', `/repos/${repo}/issues/${number}`, token, { state: 'closed', state_reason: 'not_planned' })
  if (!res.ok) throw await themesFailure(res, true, 'moderate')
  const st = state(ctx)
  st.closed.add(number)
  st.written.delete(number)
  st.published.delete(number)
  st.likes.delete(number)
  if (st.list?.repo === repo) {
    st.list.items = st.list.items.filter((i) => i.number !== number)
    st.list.css.delete(number)
  }
}

/** 点 👍（liked = true）/ 取消。返回点完之后的这个主题（👍 个数、点过没有） */
export async function likeTheme(ctx: AppContext, n: number, liked: unknown): Promise<ThemeItem> {
  const number = requireNumber(n)
  if (typeof liked !== 'boolean') throw new UserError('参数不对')
  const repo = themesRepo()
  const st = state(ctx)
  const token = await writer(ctx, repo)
  const login = myLogin(ctx)
  const cur = (st.list?.repo === repo ? st.list.items.find((i) => i.number === number) : undefined) ?? (await fetchEntry(ctx, repo, number)).item
  const ids = mine(ctx)
  const recent = st.likes.get(number)
  let likes = cur.likes
  let made: number | null = null
  if (liked) {
    const res = await githubSend(ctx, 'POST', `/repos/${repo}/issues/${number}/reactions`, token, { content: '+1' })
    if (!res.ok) throw await themesFailure(res, true, 'like')
    made = reactionId(await res.json().catch(() => null))
    if (made !== null) ids.set(number, made)
    // 201 = 新点的；200 = 之前就点过（这边没读到）：个数里已经有了
    if (res.status === 201 && !cur.liked) likes += 1
  } else {
    // 刚点的（读到的 👍 里可能还没有它）> 读到的 > 再读一次
    const id = (recent && Date.now() - recent.at < WRITTEN_MS && recent.liked ? recent.id : null) ?? ids.get(number) ?? (login ? await findMyLike(ctx, repo, number, login) : null)
    if (id !== null) {
      const res = await githubDelete(ctx, `/repos/${repo}/issues/${number}/reactions/${id}`, token)
      // 404：已经不在了（在别处取消了）
      if (!res.ok && res.status !== 404) throw await themesFailure(res, true, 'like')
      if (res.ok || cur.liked) likes = Math.max(0, likes - 1)
    }
    ids.delete(number)
  }
  st.likes.set(number, { liked, likes, id: made, at: Date.now() })
  const item = { ...cur, liked, likes }
  replaceInList(st, repo, item)
  return item
}
