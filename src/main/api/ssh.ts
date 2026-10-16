import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { settingsView } from '../core/settings'
import { generateSshKey, listSshKeys, selectSshKey, testSsh, uploadCurrentSshKey } from '../core/ssh'

export function createSshApi(ctx: AppContext): Api['ssh'] {
  return {
    listKeys: () => listSshKeys(ctx),
    async useKey(privatePath) {
      await selectSshKey(ctx, privatePath)
      return settingsView(ctx)
    },
    async generateKey() {
      await generateSshKey(ctx)
      return settingsView(ctx)
    },
    uploadKey: () => uploadCurrentSshKey(ctx),
    test: () => testSsh(ctx)
  }
}
