import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createSshApi(_ctx: AppContext): Api['ssh'] {
  return notImplemented<Api['ssh']>('ssh')
}
