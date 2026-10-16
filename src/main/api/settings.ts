import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createSettingsApi(_ctx: AppContext): Api['settings'] {
  return notImplemented<Api['settings']>('settings')
}
