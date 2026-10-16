import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createGithubApi(_ctx: AppContext): Api['github'] {
  return notImplemented<Api['github']>('github')
}
