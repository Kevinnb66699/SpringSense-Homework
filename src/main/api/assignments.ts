import type { Api } from '@shared/api'
import { aiCheckPreview, cancelAiCheck, runAiCheck, setAiCheckExclude } from '../core/aiCheck'
import { cancelAiFix, runAiFix } from '../core/aiFix'
import { addSpentTime } from '../core/assignmentTime'
import { getAssignment, listAssignments, reextractAssignment, setAssignmentEstimate, setAssignmentOverride } from '../core/assignments'
import type { AppContext } from '../core/context'

export function createAssignmentsApi(ctx: AppContext): Api['assignments'] {
  return {
    list: () => listAssignments(ctx),
    get: (key) => getAssignment(ctx, key),
    setOverride: (key, override) => setAssignmentOverride(ctx, key, override),
    reextract: (key) => reextractAssignment(ctx, key),
    setEstimate: (key, minutes) => setAssignmentEstimate(ctx, key, minutes),
    addTime: async (key, ms) => addSpentTime(ctx, key, ms),
    checkPreview: (key) => aiCheckPreview(ctx, key),
    setCheckExclude: (key, exclude) => setAiCheckExclude(ctx, key, exclude),
    check: (key, opts) => runAiCheck(ctx, key, opts ?? {}),
    cancelCheck: async (key) => cancelAiCheck(ctx, key),
    fix: (key, opts) => runAiFix(ctx, key, opts ?? {}),
    cancelFix: async (key) => cancelAiFix(ctx, key)
  }
}
