import { describe, expect, it } from 'vitest'
import type { SettingsView } from '@shared/types'
import { githubConnection } from '../../src/renderer/src/lib/connection'

const OFFICIAL = { id: 'official', name: 'DeepSeek 官方', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com', hasKey: false, jsonMode: true, official: true, free: false }

const view = (hasToken: boolean, login: string | null, verifiedLogin: string | null): SettingsView => ({
  git: { source: 'bundled', bundledVersion: null, systemPath: null, systemVersion: null },
  github: { hasToken, tokenUnreadable: false, login, scopes: [], tokenSource: hasToken ? 'manual' : null },
  ssh: { mode: 'existing', keyPath: '/k', publicKey: null, verifiedLogin },
  deepseek: { ...OFFICIAL, providerId: 'official', providerName: 'DeepSeek 官方', providers: [OFFICIAL] },
  identity: { name: null, email: null, source: null },
  reposRoot: '/r',
  reposRootDefault: true,
  autoRefreshMinutes: 30,
  reminders: { enabled: true, leadMinutes: [1440, 120] },
  menuBar: { tray: true, dockBadge: true }
})

describe('githubConnection', () => {
  it('Token 优先，其次是测通的 SSH 密钥，都没有就是未连接', () => {
    expect(githubConnection(null)).toEqual({ via: null, login: null })
    expect(githubConnection(view(true, 'octo', 'octo'))).toEqual({ via: 'token', login: 'octo' })
    expect(githubConnection(view(false, null, 'Kevinnb66699'))).toEqual({ via: 'ssh', login: 'Kevinnb66699' })
    expect(githubConnection(view(false, null, null))).toEqual({ via: null, login: null })
  })
})
