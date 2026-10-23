import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { listAiModels, testDeepseek } from '../core/extractor'
import {
  addAiProvider,
  removeAiProvider,
  selectAiProvider,
  settingsView,
  updateDeepseek,
  updateGitSource,
  updateIdentity,
  updateReposRoot
} from '../core/settings'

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
    async setReposRoot(path) {
      updateReposRoot(ctx, path)
      return settingsView(ctx)
    },
    async setDeepseek(opts) {
      updateDeepseek(ctx, opts)
      return settingsView(ctx)
    },
    testDeepseek: () => testDeepseek(ctx),
    async addAiProvider(input) {
      addAiProvider(ctx, input)
      return settingsView(ctx)
    },
    async selectAiProvider(id) {
      selectAiProvider(ctx, id)
      return settingsView(ctx)
    },
    async removeAiProvider(id) {
      removeAiProvider(ctx, id)
      return settingsView(ctx)
    },
    // 界面只能列出当前供应商或还没保存的新供应商的模型
    listAiModels: (opts) => listAiModels(ctx, { baseUrl: opts?.baseUrl, apiKey: opts?.apiKey })
  }
}
