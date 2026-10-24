import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { requireRepoCourse } from '../core/files'
import { discard, fileAt, log, restoreFile, revertCommit } from '../core/history'
import { listChanges, localChanges, push, submit } from '../core/submit'

export function createGitApi(ctx: AppContext): Api['git'] {
  return {
    changes: async (courseId, dir) => listChanges(ctx, requireRepoCourse(ctx, courseId), dir),
    localChanges: async (courseId) => localChanges(ctx, requireRepoCourse(ctx, courseId)),
    submit: (courseId, input) => submit(ctx, courseId, input),
    push: (courseId) => push(ctx, courseId),
    log: (courseId, opts) => log(ctx, courseId, opts),
    revertCommit: (courseId, sha) => revertCommit(ctx, courseId, sha),
    fileAt: (courseId, sha, path) => fileAt(ctx, courseId, sha, path),
    restoreFile: (courseId, sha, path, targetPath) => restoreFile(ctx, courseId, sha, path, targetPath),
    discard: (courseId, paths) => discard(ctx, courseId, paths)
  }
}
