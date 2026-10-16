import type { Api } from '@shared/api'
import { requireCourse, type AppContext } from '../core/context'
import { abortConflict, completeConflict, conflictVersions, getConflictState, markConflictResolved, resolveConflict } from '../core/conflicts'

export function createConflictsApi(ctx: AppContext): Api['conflicts'] {
  return {
    get: (courseId) => getConflictState(ctx, requireCourse(ctx, courseId)),
    versions: (courseId, path) => conflictVersions(ctx, requireCourse(ctx, courseId), path),
    resolve: (courseId, path, choice) => resolveConflict(ctx, requireCourse(ctx, courseId), path, choice),
    markResolved: (courseId, path) => markConflictResolved(ctx, requireCourse(ctx, courseId), path),
    complete: (courseId) => completeConflict(ctx, requireCourse(ctx, courseId)),
    abort: (courseId) => abortConflict(ctx, requireCourse(ctx, courseId))
  }
}
