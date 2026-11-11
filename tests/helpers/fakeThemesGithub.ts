// 主题工坊（#46）测试用的假 GitHub：issue（主题）+ reactions（👍）+ GraphQL 问自己点没点过 👍。按 Token 认人，admins 有 push 权限；读带 ETag（没变时回 304）。
// 单元测试用 fetch（换掉 ctx.fetch），E2E 用 handle 包一个本机的 http 服务（SPRINGSENSE_GITHUB_API_BASE）
import { createHash } from 'node:crypto'
import { customCssBytes } from '../../src/shared/customCss'
import { normalizeThemeCss, themeIssueBody, type ThemeFields } from '../../src/shared/themes'

export interface FakeThemeIssue {
  number: number
  title: string
  body: string
  user: { login: string }
  state: 'open' | 'closed'
  state_reason?: string
  created_at: string
  /** 👍：reaction 的 id 和谁点的 */
  likes: { id: number; login: string }[]
}

export interface FakeCall {
  method: string
  path: string
  /** 用的哪个账号（没带 Token 是 null，Token 不认识是 'bad'） */
  who: string | null
  ifNoneMatch: string | null
  status: number
  body?: unknown
}

export interface FakeReply {
  status: number
  headers: Record<string, string>
  text: string | null
}

export function createFakeThemes(opts: { repo: string; tokens: Record<string, string>; admins?: string[] }) {
  const { repo } = opts
  const admins = opts.admins ?? []
  const gh = {
    exists: true,
    offline: false,
    rateLimited: false,
    /** 读接口跟不上：列表、单个、👍 都回冻住的那一刻的内容（写照常） */
    frozen: null as string | null,
    /** 下一次发布：GitHub 收到了、建好了，回复没传回来（超时） */
    lostReply: false,
    issues: [] as FakeThemeIssue[],
    calls: [] as FakeCall[],
    nextReaction: 9000
  }
  const view = (i: FakeThemeIssue): unknown => ({
    number: i.number,
    title: i.title,
    body: i.body,
    user: i.user,
    state: i.state,
    created_at: i.created_at,
    comments: 0,
    reactions: { url: `https://api.github.com/repos/${repo}/issues/${i.number}/reactions`, total_count: i.likes.length, '+1': i.likes.length, '-1': 0 }
  })
  const reactionView = (r: { id: number; login: string }): unknown => ({ id: r.id, user: { login: r.login }, content: '+1', created_at: '2026-11-10T00:00:00Z' })
  /** 读接口看到的（冻住时是冻住那一刻的） */
  const visible = (): FakeThemeIssue[] => (gh.frozen ? (JSON.parse(gh.frozen) as FakeThemeIssue[]) : gh.issues)

  function handle(method: string, rawUrl: string, headers: Record<string, string | undefined>, rawBody: string | null): FakeReply {
    const url = new URL(rawUrl, 'http://fake')
    const token = headers.authorization?.replace(/^Bearer /, '') ?? null
    const who = token ? (opts.tokens[token] ?? 'bad') : null
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined
    const call: FakeCall = { method, path: url.pathname + url.search, who, ifNoneMatch: headers['if-none-match'] ?? null, status: 0, body }
    gh.calls.push(call)
    const send = (status: number, data?: unknown, extra: Record<string, string> = {}): FakeReply => {
      let text: string | null = status === 204 ? null : JSON.stringify(data ?? {})
      const h: Record<string, string> = { 'content-type': 'application/json', ...extra }
      if (status === 200 && method === 'GET') {
        const tag = `"${createHash('sha1').update(text!).digest('hex')}"`
        h.etag = tag
        if (call.ifNoneMatch === tag) {
          status = 304
          text = null
        }
      }
      call.status = status
      return { status, headers: h, text }
    }
    if (gh.rateLimited) return send(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1793000000' })
    if (who === 'bad') return send(401, { message: 'Bad credentials' })
    // GraphQL（只认主题工坊问 👍 的那种：别名 t<编号>: issue(number: <编号>)）：要 Token；不在的 issue 是 null（同 GitHub，另带 errors）
    if (url.pathname === '/graphql' && method === 'POST') {
      if (!who) return send(401, { message: 'This endpoint requires you to be authenticated.' })
      const vars = (body?.variables ?? {}) as { owner?: unknown; name?: unknown }
      if (!gh.exists || `${vars.owner}/${vars.name}` !== repo) return send(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND' }] })
      const out: Record<string, unknown> = {}
      for (const m of String(body?.query).matchAll(/(t\d+): issue\(number: (\d+)\)/g)) {
        const i = visible().find((x) => x.number === Number(m[2]))
        out[m[1]] = i
          ? {
              reactionGroups: [
                { content: 'THUMBS_UP', viewerHasReacted: i.likes.some((r) => r.login === who) },
                { content: 'HEART', viewerHasReacted: false }
              ]
            }
          : null
      }
      return send(200, { data: { repository: out } })
    }
    const p = url.pathname
    if (!p.startsWith(`/repos/${repo}`) || !gh.exists) return send(404, { message: 'Not Found' })
    if (p === `/repos/${repo}` && method === 'GET') return send(200, { full_name: repo, ...(who ? { permissions: { push: admins.includes(who) } } : {}) })
    if (p === `/repos/${repo}/issues` && method === 'GET') {
      const page = Number(url.searchParams.get('page'))
      const open = visible()
        .filter((i) => i.state === 'open')
        .reverse()
      return send(200, open.slice((page - 1) * 100, page * 100).map(view))
    }
    if (p === `/repos/${repo}/issues` && method === 'POST') {
      if (!who) return send(401, {})
      const issue: FakeThemeIssue = { number: gh.issues.length + 1, title: String(body!.title), body: String(body!.body), user: { login: who }, state: 'open', created_at: new Date().toISOString(), likes: [] }
      gh.issues.push(issue)
      if (gh.lostReply) {
        gh.lostReply = false
        call.status = -1
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return send(201, view(issue))
    }
    const m = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)(?:\/reactions(?:\/(\d+))?)?$/.exec(p)
    const reactions = p.includes('/reactions')
    const issue = m ? gh.issues.find((i) => i.number === Number(m[1])) : undefined
    const seen = m ? visible().find((i) => i.number === Number(m[1])) : undefined
    if (!m || !issue) return send(404, { message: 'Not Found' })
    if (!reactions && method === 'GET') return seen ? send(200, view(seen)) : send(404, { message: 'Not Found' })
    if (!reactions && method === 'PATCH') {
      if (!who || (who !== issue.user.login && !admins.includes(who))) return send(403, { message: 'Must have admin rights to Repository.' })
      Object.assign(issue, body)
      return send(200, view(issue))
    }
    if (reactions && method === 'GET') {
      const page = Number(url.searchParams.get('page'))
      const list = (seen ?? issue).likes.filter(() => url.searchParams.get('content') === '+1')
      return send(200, list.slice((page - 1) * 100, page * 100).map(reactionView))
    }
    if (reactions && method === 'POST') {
      if (!who) return send(401, {})
      if (body?.content !== '+1') return send(422, { message: 'Validation Failed' })
      const had = issue.likes.find((r) => r.login === who)
      if (had) return send(200, reactionView(had))
      const r = { id: gh.nextReaction++, login: who }
      issue.likes.push(r)
      return send(201, reactionView(r))
    }
    if (reactions && method === 'DELETE' && m[2]) {
      if (!who) return send(401, {})
      const r = issue.likes.find((x) => x.id === Number(m[2]))
      if (!r) return send(404, { message: 'Not Found' })
      if (r.login !== who) return send(403, { message: 'Forbidden' })
      issue.likes = issue.likes.filter((x) => x !== r)
      return send(204)
    }
    return send(404, { message: 'Not Found' })
  }

  /** 给 ctx.fetch 用 */
  const fetchFn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    if (gh.offline) throw new TypeError('fetch failed')
    const h = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    const r = handle(init.method ?? 'GET', String(input), h, init.body ? String(init.body) : null)
    return new Response(r.text, { status: r.status, headers: r.headers })
  }

  /** 别人（在别的电脑上）发布的一个主题；likers：谁点过 👍 */
  const seed = (login: string, fields: ThemeFields, css: string, likers: string[] = [], updatedAt = '2026-11-01T08:00:00.000Z'): FakeThemeIssue => {
    const text = normalizeThemeCss(css)
    const issue: FakeThemeIssue = {
      number: gh.issues.length + 1,
      title: fields.name,
      body: themeIssueBody({ ...fields, updatedAt, bytes: customCssBytes(text) }, text),
      user: { login },
      state: 'open',
      created_at: '2026-11-01T08:00:00Z',
      likes: likers.map((l) => ({ id: gh.nextReaction++, login: l }))
    }
    gh.issues.push(issue)
    return issue
  }
  const freeze = (): void => {
    gh.frozen = JSON.stringify(gh.issues)
  }
  const unfreeze = (): void => {
    gh.frozen = null
  }
  return { gh, handle, fetch: fetchFn as typeof fetch, seed, freeze, unfreeze }
}
