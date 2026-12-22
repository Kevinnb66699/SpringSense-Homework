import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import type { TerminalManager } from '../core/terminal'
import type { Updater } from '../core/updater'
import { createAgentApi } from './agent'
import { createAppApi } from './app'
import { createAssignmentsApi } from './assignments'
import { createClassmatesApi } from './classmates'
import { createConflictsApi } from './conflicts'
import { createCoursesApi } from './courses'
import { createFeedbackApi } from './feedback'
import { createFilesApi } from './files'
import { createGitApi } from './git'
import { createGithubApi } from './github'
import { createGuideApi } from './guide'
import { createManualApi } from './manualAssignments'
import { createMemosApi } from './memos'
import { createNotesApi } from './notes'
import { createPlazaApi } from './plaza'
import { createPositionsApi } from './positions'
import { createSettingsApi } from './settings'
import { createSshApi } from './ssh'
import { createTabsApi } from './tabs'
import { createTerminalApi } from './terminal'
import { createThemesApi } from './themes'

export function createApi(ctx: AppContext, updater: Updater, wallpaper: Api['wallpaper'], terminals: TerminalManager, customCss: Api['customCss']): Api {
  return {
    wallpaper,
    customCss,
    app: createAppApi(ctx, updater),
    settings: createSettingsApi(ctx),
    guide: createGuideApi(ctx),
    github: createGithubApi(ctx),
    ssh: createSshApi(ctx),
    courses: createCoursesApi(ctx),
    assignments: createAssignmentsApi(ctx),
    classmates: createClassmatesApi(ctx),
    feedback: createFeedbackApi(ctx),
    memos: createMemosApi(ctx),
    notes: createNotesApi(ctx),
    manual: createManualApi(ctx),
    plaza: createPlazaApi(ctx),
    themes: createThemesApi(ctx),
    terminal: createTerminalApi(ctx, terminals),
    tabs: createTabsApi(),
    positions: createPositionsApi(),
    files: createFilesApi(ctx),
    git: createGitApi(ctx),
    agent: createAgentApi(ctx),
    conflicts: createConflictsApi(ctx)
  }
}
