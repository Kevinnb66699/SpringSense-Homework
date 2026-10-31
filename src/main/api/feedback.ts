import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { listFeedback, markFeedbackNotified, markFeedbackSeen, readFeedback } from '../core/feedback'

export function createFeedbackApi(ctx: AppContext): Api['feedback'] {
  return {
    list: () => listFeedback(ctx),
    read: (courseId, path) => readFeedback(ctx, courseId, path),
    markSeen: async (courseId, path, blob) => markFeedbackSeen(ctx, courseId, path, blob),
    markNotified: async (items) => markFeedbackNotified(ctx, items)
  }
}
