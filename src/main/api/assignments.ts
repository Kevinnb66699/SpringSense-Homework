import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createAssignmentsApi(_ctx: AppContext): Api['assignments'] {
  return notImplemented<Api['assignments']>('assignments')
}
