import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createGitApi(_ctx: AppContext): Api['git'] {
  return notImplemented<Api['git']>('git')
}
