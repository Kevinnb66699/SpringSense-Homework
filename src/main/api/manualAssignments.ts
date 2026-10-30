import type { Api } from '@shared/api'
import { listManualFolders } from '../core/assignments'
import type { AppContext } from '../core/context'
import { createManualAssignment, deleteManualAssignment, listManualAssignments, openManualFolder, setManualDone, updateManualAssignment } from '../core/manualAssignments'

export function createManualApi(ctx: AppContext): Api['manual'] {
  return {
    list: async () => listManualAssignments(ctx),
    create: async (input) => createManualAssignment(ctx, input),
    update: async (id, input) => updateManualAssignment(ctx, id, input),
    delete: async (id) => deleteManualAssignment(ctx, id),
    setDone: async (id, cycle, done) => setManualDone(ctx, id, cycle, done),
    openFolder: (id) => openManualFolder(ctx, id),
    folders: () => listManualFolders(ctx)
  }
}
