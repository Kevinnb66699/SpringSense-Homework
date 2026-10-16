import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createFilesApi(_ctx: AppContext): Api['files'] {
  return notImplemented<Api['files']>('files')
}
