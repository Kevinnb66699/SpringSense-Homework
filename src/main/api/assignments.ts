import type { Api } from '@shared/api'
import { aiCheckPreview, cancelAiCheck, runAiCheck } from '../core/aiCheck'
import { addSpentTime } from '../core/assignmentTime'
import { getAssignment, listAssignments, reextractAssignment, setAssignmentEstimate, setAssignmentMemo, setAssignmentOverride } from '../core/assignments'
import type { AppContext } from '../core/context'

export function createAssignmentsApi(ctx: AppContext): Api['assignments'] {
  return {
    list: () => listAssignments(ctx),
    get: (key) => getAssignment(ctx, key),
    setOverride: (key, override) => setAssignmentOverride(ctx, key, override),
    setMemo: (key, memo) => setAssignmentMemo(ctx, key, memo),
    reextract: (key) => reextractAssignment(ctx, key),
    setEstimate: (key, minutes) => setAssignmentEstimate(ctx, key, minutes),
    addTime: async (key, ms) => addSpentTime(ctx, key, ms),
    checkPreview: (key) => aiCheckPreview(ctx, key),
    check: (key, opts) => runAiCheck(ctx, key, opts ?? {}),
    cancelCheck: async (key) => cancelAiCheck(ctx, key)
  }
}
