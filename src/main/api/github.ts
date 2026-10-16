import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { clearGithubToken, importGhToken, saveGithubToken, settingsView } from '../core/settings'

export function createGithubApi(ctx: AppContext): Api['github'] {
  return {
    async setToken(token) {
      await saveGithubToken(ctx, token, 'manual')
      return settingsView(ctx)
    },
    async importFromGh() {
      await importGhToken(ctx)
      return settingsView(ctx)
    },
    async clearToken() {
      clearGithubToken(ctx)
      return settingsView(ctx)
    }
  }
}
