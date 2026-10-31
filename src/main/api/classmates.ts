import type { Api } from '@shared/api'
import { cancelClassmateFile, classmateFolder, classmatesOverview, prepareClassmateFile, readClassmateFile, refreshClassmates } from '../core/classmates'
import type { AppContext } from '../core/context'
import { UserError } from '../core/errors'

const text = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new UserError('参数不对')
  return v
}

export function createClassmatesApi(ctx: AppContext): Api['classmates'] {
  return {
    overview: async () => classmatesOverview(ctx),
    refresh: (courseId) => refreshClassmates(ctx, courseId === undefined || courseId === null ? undefined : text(courseId)),
    files: (courseId, login, dir) => classmateFolder(ctx, text(courseId), text(login), text(dir)),
    read: (courseId, login, path) => readClassmateFile(ctx, text(courseId), text(login), text(path)),
    prepare: (courseId, login, path) => prepareClassmateFile(ctx, text(courseId), text(login), text(path)),
    cancel: async (courseId, login, path) => cancelClassmateFile(ctx, text(courseId), text(login), text(path))
  }
}
