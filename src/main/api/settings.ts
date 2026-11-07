import type { Api } from '@shared/api'
import { updateAutoRefreshMinutes } from '../core/autoRefresh'
import type { AppContext } from '../core/context'
import { listAiModels, testDeepseek } from '../core/extractor'
import { sendTestReminder, updateReminders } from '../core/reminders'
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
import { updateMenuBar } from '../core/upcoming'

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
    async setAutoRefresh(minutes) {
      updateAutoRefreshMinutes(ctx, minutes)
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
    // 指定编辑中的供应商；未保存草稿必须带自己的 Key
    listAiModels: (opts) => listAiModels(ctx, opts),
    async setReminders(patch) {
      updateReminders(ctx, patch)
      return settingsView(ctx)
    },
    testReminder: async () => sendTestReminder(ctx),
    async setMenuBar(patch) {
      updateMenuBar(ctx, patch)
      return settingsView(ctx)
    }
  }
}
