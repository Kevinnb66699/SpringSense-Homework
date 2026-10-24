import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { createMemo, deleteMemo, listMemos, updateMemo } from '../core/memos'

export function createMemosApi(ctx: AppContext): Api['memos'] {
  return {
    list: () => listMemos(ctx),
    create: (input) => createMemo(ctx, input),
    update: (id, patch) => updateMemo(ctx, id, patch),
    delete: (id) => deleteMemo(ctx, id)
  }
}
