import type { SettingsView } from '@shared/types'

export interface GithubConnection {
  /** token = 设置了 GitHub Token；ssh = 没有 Token，但 SSH 密钥已测通；null = 都没有 */
  via: 'token' | 'ssh' | null
  login: string | null
}

/** 连接 GitHub 的两种方式任选其一：GitHub Token，或测通的 SSH 密钥 */
export function githubConnection(view: SettingsView | null): GithubConnection {
  if (!view) return { via: null, login: null }
  if (view.github.hasToken) return { via: 'token', login: view.github.login }
  if (view.ssh.verifiedLogin) return { via: 'ssh', login: view.ssh.verifiedLogin }
  return { via: null, login: null }
}
