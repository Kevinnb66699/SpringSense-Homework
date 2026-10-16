// OWNER: settings-auth agent. 以下为跨模块依赖的签名桩，实现时保持签名不变。
import type { AppContext } from './context'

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

/** GET /user（用传入的 token）；无效 Token 抛 UserError */
export async function getAuthenticatedUser(_ctx: AppContext, _token: string): Promise<GithubUser> {
  throw new Error('未实现')
}

/** GET /repos/{owner}/{repo}（用已保存的 Token，如有）；404 返回 null；其它失败抛 UserError */
export async function getRepo(_ctx: AppContext, _owner: string, _repo: string): Promise<GithubRepoInfo | null> {
  throw new Error('未实现')
}
