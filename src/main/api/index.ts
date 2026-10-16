import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { createAppApi } from './app'
import { createAssignmentsApi } from './assignments'
import { createConflictsApi } from './conflicts'
import { createCoursesApi } from './courses'
import { createFilesApi } from './files'
import { createGitApi } from './git'
import { createGithubApi } from './github'
import { createSettingsApi } from './settings'
import { createSshApi } from './ssh'

export function createApi(ctx: AppContext): Api {
  return {
    app: createAppApi(ctx),
    settings: createSettingsApi(ctx),
    github: createGithubApi(ctx),
    ssh: createSshApi(ctx),
    courses: createCoursesApi(ctx),
    assignments: createAssignmentsApi(ctx),
    files: createFilesApi(ctx),
    git: createGitApi(ctx),
    conflicts: createConflictsApi(ctx)
  }
}
