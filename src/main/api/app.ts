import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createAppApi(_ctx: AppContext): Api['app'] {
  return notImplemented<Api['app']>('app')
}
