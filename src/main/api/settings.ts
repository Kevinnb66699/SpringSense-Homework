import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { listDeepseekModels, testDeepseek } from '../core/extractor'
import { settingsView, updateDeepseek, updateGitSource, updateIdentity } from '../core/settings'

export function createSettingsApi(ctx: AppContext): Api['settings'] {
  return {
    get: () => settingsView(ctx),
    async setGitSource(source) {
      await updateGitSource(ctx, source)
      return settingsView(ctx)
    },
    async setIdentity(identity) {
      updateIdentity(ctx, identity)
      return settingsView(ctx)
    },
    async setDeepseek(opts) {
      updateDeepseek(ctx, opts)
      return settingsView(ctx)
    },
    testDeepseek: () => testDeepseek(ctx),
    listDeepseekModels: (opts) => listDeepseekModels(ctx, opts)
  }
}
