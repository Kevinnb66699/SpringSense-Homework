import type { Api } from '@shared/api'
import { getAssignment, listAssignments, reextractAssignment, setAssignmentOverride } from '../core/assignments'
import type { AppContext } from '../core/context'

export function createAssignmentsApi(ctx: AppContext): Api['assignments'] {
  return {
    list: () => listAssignments(ctx),
    get: (key) => getAssignment(ctx, key),
    setOverride: (key, override) => setAssignmentOverride(ctx, key, override),
    reextract: (key) => reextractAssignment(ctx, key)
  }
}
