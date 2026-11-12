import type { Api } from '@shared/api'
import { requireCourse, type AppContext } from '../core/context'
import { setCourseDeadlineRule } from '../core/courseDeadlines'
import {
  addCourse,
  getCourseStatus,
  inspectCourseUrl,
  inspectFolder,
  listCourseStatuses,
  relocateCourse,
  removeCourse,
  scanFolders,
  updateCourse
} from '../core/courses'
import { retryRestoreAutostash, syncCourse } from '../core/sync'

export function createCoursesApi(ctx: AppContext): Api['courses'] {
  return {
    list: () => listCourseStatuses(ctx),
    inspect: (originUrl) => inspectCourseUrl(ctx, originUrl),
    add: async (input) => getCourseStatus(ctx, (await addCourse(ctx, input)).id),
    update: async (id, patch) => getCourseStatus(ctx, (await updateCourse(ctx, id, patch)).id),
    setDefaultDeadline: async (id, rule) => {
      setCourseDeadlineRule(ctx, id, rule)
      return getCourseStatus(ctx, id)
    },
    remove: (id, opts) => removeCourse(ctx, id, opts),
    sync: (id) => syncCourse(ctx, id),
    restoreStash: (id) => retryRestoreAutostash(ctx, id),
    reveal: async (id) => ctx.shell.reveal(requireCourse(ctx, id).localPath),
    inspectFolder: (target, folder) => inspectFolder(ctx, target, folder),
    relocate: async (id, folder, opts) => getCourseStatus(ctx, (await relocateCourse(ctx, id, folder, opts)).id),
    scanFolders: (folders) => scanFolders(ctx, folders)
  }
}
