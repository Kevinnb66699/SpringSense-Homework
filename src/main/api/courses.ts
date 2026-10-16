import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { notImplemented } from './_stub'

export function createCoursesApi(_ctx: AppContext): Api['courses'] {
  return notImplemented<Api['courses']>('courses')
}
