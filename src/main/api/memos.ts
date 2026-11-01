import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import {
  addMemoImage,
  createMemo,
  deleteMemo,
  deleteMemoImage,
  listMemos,
  memoPrefs,
  pickMemoImages,
  restoreMemo,
  restoreMemoImage,
  setMemoAutoSort,
  updateMemo
} from '../core/memos'

export function createMemosApi(ctx: AppContext): Api['memos'] {
  return {
    list: () => listMemos(ctx),
    create: (input) => createMemo(ctx, input),
    update: (id, patch) => updateMemo(ctx, id, patch),
    delete: (id) => deleteMemo(ctx, id),
    restore: (id, patch) => restoreMemo(ctx, id, patch),
    addImage: (id, fileName, data) => addMemoImage(ctx, id, fileName, data),
    pickImages: (id) => pickMemoImages(ctx, id),
    deleteImage: (id, name) => deleteMemoImage(ctx, id, name),
    restoreImage: (id, name) => restoreMemoImage(ctx, id, name),
    prefs: async () => memoPrefs(ctx),
    setAutoSort: async (on) => setMemoAutoSort(ctx, on)
  }
}
