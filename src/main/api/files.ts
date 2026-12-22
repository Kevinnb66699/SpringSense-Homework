import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import * as fileHistory from '../core/fileHistory'
import * as fileMove from '../core/fileMove'
import * as files from '../core/files'

export function createFilesApi(ctx: AppContext): Api['files'] {
  return {
    tree: (courseId, dir) => files.tree(ctx, courseId, dir),
    read: (courseId, path) => files.read(ctx, courseId, path),
    write: async (courseId, path, content) => void (await files.write(ctx, courseId, path, content)),
    create: (courseId, path, type, dir) => fileHistory.create(ctx, courseId, path, type, dir),
    rename: (courseId, from, to, dir) => fileHistory.rename(ctx, courseId, from, to, dir),
    remove: (courseId, input) => fileHistory.remove(ctx, courseId, input),
    move: (courseId, input) => fileMove.move(ctx, courseId, input),
    history: async (courseId, dir) => fileHistory.peek(ctx, courseId, dir),
    undo: (courseId, dir, id) => fileHistory.undo(ctx, courseId, dir, id),
    redo: (courseId, dir, id) => fileHistory.redo(ctx, courseId, dir, id),
    saveImage: (courseId, mdPath, fileName, data) => files.saveImage(ctx, courseId, mdPath, fileName, data),
    importData: async (courseId, destDir, fileName, data, dir) => files.importData(ctx, courseId, destDir, fileName, data, fileHistory.importTracker(ctx, courseId, dir, destDir)),
    addToGitignore: (courseId, path) => files.addToGitignore(ctx, courseId, path),
    reveal: (courseId, path) => files.reveal(ctx, courseId, path),
    openExternal: (courseId, path) => files.openExternal(ctx, courseId, path)
  }
}
