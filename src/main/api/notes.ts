import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import * as files from '../core/files'
import { notesFolder, setNotesFolder } from '../core/notes'

export function createNotesApi(ctx: AppContext): Api['notes'] {
  return {
    folder: async () => notesFolder(ctx),
    setFolder: async (path) => setNotesFolder(ctx, path),
    save: async (id, path, content, saved) => ({ kept: await files.write(ctx, id, path, content, saved) })
  }
}
