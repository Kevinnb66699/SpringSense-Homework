import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import * as fileMove from '../core/fileMove'
import * as files from '../core/files'

export function createFilesApi(ctx: AppContext): Api['files'] {
  return {
    tree: (courseId, dir) => files.tree(ctx, courseId, dir),
    read: (courseId, path) => files.read(ctx, courseId, path),
    write: (courseId, path, content) => files.write(ctx, courseId, path, content),
    create: (courseId, path, type) => files.create(ctx, courseId, path, type),
    rename: (courseId, from, to) => files.rename(ctx, courseId, from, to),
    trash: (courseId, path) => files.trash(ctx, courseId, path),
    move: (courseId, input) => fileMove.move(ctx, courseId, input),
    undoMove: (courseId, undoId) => fileMove.undoMove(ctx, courseId, undoId),
    finishMove: (courseId, undoId) => fileMove.finishMove(ctx, courseId, undoId),
    saveImage: (courseId, mdPath, fileName, data) => files.saveImage(ctx, courseId, mdPath, fileName, data),
    importData: (courseId, destDir, fileName, data) => files.importData(ctx, courseId, destDir, fileName, data),
    addToGitignore: (courseId, path) => files.addToGitignore(ctx, courseId, path),
    reveal: (courseId, path) => files.reveal(ctx, courseId, path),
    openExternal: (courseId, path) => files.openExternal(ctx, courseId, path)
  }
}
