import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createConflictsApi(_ctx: AppContext): Api['conflicts'] {
  return notImplemented<Api['conflicts']>('conflicts')
}
