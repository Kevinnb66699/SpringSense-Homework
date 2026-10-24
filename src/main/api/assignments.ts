import type { Api } from '@shared/api'
import { getAssignment, listAssignments, reextractAssignment, setAssignmentMemo, setAssignmentOverride } from '../core/assignments'
import type { AppContext } from '../core/context'

export function createAssignmentsApi(ctx: AppContext): Api['assignments'] {
  return {
    list: () => listAssignments(ctx),
    get: (key) => getAssignment(ctx, key),
    setOverride: (key, override) => setAssignmentOverride(ctx, key, override),
    setMemo: (key, memo) => setAssignmentMemo(ctx, key, memo),
    reextract: (key) => reextractAssignment(ctx, key)
  }
}
