// GitHub REST 客户端。Token 只放在请求头里，不写日志。
import { getGithubToken, githubTokenUnreadable, type AppContext } from './context'
import { UserError } from './errors'

export interface GithubUser {
  login: string
  id: number
  name: string | null
  email: string | null
  /** classic / OAuth Token 的 x-oauth-scopes；fine-grained Token 为空数组 */
  scopes: string[]
}

export interface GithubRepoInfo {
  owner: string
  repo: string
  private: boolean
  fork: boolean
  defaultBranch: string
  parent: { owner: string; repo: string; defaultBranch: string } | null
}

export interface UploadKeyResult {
  ok: boolean
  message: string
  settingsUrl?: string
}

const SSH_SETTINGS_URL = 'https://github.com/settings/ssh/new'
export const NETWORK_UNREACHABLE = '无法连接 GitHub，请检查网络后重试'

interface RepoJson {
  name: string
  owner: { login: string }
  private: boolean
  fork: boolean
  default_branch: string
  parent?: { name: string; owner: { login: string }; default_branch: string }
}

async function request(
  ctx: AppContext,
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  opts: { accept?: string; timeoutMs?: number; signal?: AbortSignal; ifNoneMatch?: string } = {}
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: opts.accept ?? 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'SpringSense-Homework'
  }
  if (token) headers.Authorization = `Bearer ${token}`
  if (opts.ifNoneMatch) headers['If-None-Match'] = opts.ifNoneMatch
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  try {
    return await ctx.fetch(`${ctx.githubApiBase}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: opts.signal ?? AbortSignal.timeout(opts.timeoutMs ?? 15000)
    })
  } catch (err) {
    throw new UserError(NETWORK_UNREACHABLE, err instanceof Error ? err.message : String(err))
  }
}

async function failure(res: Response): Promise<UserError> {
  const text = await res.text().catch(() => '')
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0')
    return new UserError('GitHub 接口请求次数已达上限，请稍后再试', text)
  return new UserError(`GitHub 请求失败（${res.status}）`, text)
}

/** GET /user（用传入的 token）；无效 Token 抛 UserError */
export async function getAuthenticatedUser(ctx: AppContext, token: string): Promise<GithubUser> {
  const res = await request(ctx, 'GET', '/user', token)
  if (res.status === 401) throw new UserError('Token 无效或已过期')
  if (!res.ok) throw await failure(res)
  const json = (await res.json()) as { login: string; id: number; name?: string | null; email?: string | null }
  const scopes = (res.headers.get('x-oauth-scopes') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return { login: json.login, id: json.id, name: json.name || null, email: json.email || null, scopes }
}

/**
 * 只读的 GET（用传入的 token），状态码由调用方判断；连不上抛 UserError(NETWORK_UNREACHABLE)。
 * accept：如 application/vnd.github.raw+json（直接取文件内容）；timeoutMs 含读取响应体的时间，默认 15 秒；
 * 传了 signal 就由调用方自己控制超时（不再用 timeoutMs）；ifNoneMatch：上次的 ETag（没变时 GitHub 回 304：带 Token 时不算请求次数，不带 Token 照样算）
 */
export function githubGet(
  ctx: AppContext,
  path: string,
  token: string | null,
  opts: { accept?: string; timeoutMs?: number; signal?: AbortSignal; ifNoneMatch?: string } = {}
): Promise<Response> {
  return request(ctx, 'GET', path, token, undefined, opts)
}

/** 写操作（POST / PATCH 带 JSON 请求体，DELETE 不带，用传入的 token），状态码由调用方判断；连不上抛 UserError(NETWORK_UNREACHABLE) */
export function githubSend(ctx: AppContext, method: 'POST' | 'PATCH' | 'DELETE', path: string, token: string, body?: unknown): Promise<Response> {
  return request(ctx, method, path, token, body)
}

export const TOKEN_INVALID = 'GitHub Token 无效或已过期，请在设置中重新设置'

/** GET /repos/{owner}/{repo}（用已保存的 Token，如有）；404 返回 null；其它失败抛 UserError */
export async function getRepo(ctx: AppContext, owner: string, repo: string): Promise<GithubRepoInfo | null> {
  const res = await request(ctx, 'GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, getGithubToken(ctx))
  if (res.status === 404) return null
  if (res.status === 401) throw new UserError(TOKEN_INVALID)
  if (!res.ok) throw await failure(res)
  const json = (await res.json()) as RepoJson
  return {
    owner: json.owner.login,
    repo: json.name,
    private: json.private,
    fork: json.fork,
    defaultBranch: json.default_branch,
    parent: json.parent ? { owner: json.parent.owner.login, repo: json.parent.name, defaultBranch: json.parent.default_branch } : null
  }
}

/** POST /user/keys。权限不足或没有 Token 时不抛错，返回手动添加的提示 */
export async function uploadSshKey(ctx: AppContext, title: string, publicKey: string): Promise<UploadKeyResult> {
  const token = getGithubToken(ctx)
  if (!token)
    return {
      ok: false,
      message: githubTokenUnreadable(ctx)
        ? '之前保存的 GitHub Token 读不出来了，请先在上面重新导入 Token 再上传；也可以复制公钥后在 GitHub 网页上手动添加。'
        : '还没有设置 GitHub Token，无法自动上传。可以复制公钥后在 GitHub 网页上手动添加。',
      settingsUrl: SSH_SETTINGS_URL
    }
  const res = await request(ctx, 'POST', '/user/keys', token, { title, key: publicKey })
  if (res.status === 201) return { ok: true, message: '公钥已添加到 GitHub' }
  const text = await res.text().catch(() => '')
  if (res.status === 422 && /already in use/i.test(text)) return { ok: true, message: '这把公钥已经添加到 GitHub 了' }
  if (res.status === 403 || res.status === 404)
    return {
      ok: false,
      message: '当前 Token 没有上传公钥的权限（需要 admin:public_key）。可以复制公钥后在 GitHub 网页上手动添加。',
      settingsUrl: SSH_SETTINGS_URL
    }
  if (res.status === 401)
    return { ok: false, message: 'GitHub Token 无效或已过期。可以复制公钥后在 GitHub 网页上手动添加。', settingsUrl: SSH_SETTINGS_URL }
  return { ok: false, message: `上传公钥失败（${res.status}）。可以复制公钥后在 GitHub 网页上手动添加。`, settingsUrl: SSH_SETTINGS_URL }
}
