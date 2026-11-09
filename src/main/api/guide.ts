import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { guideState, markTourSeen, type GuideOptions } from '../core/guide'

/** SPRINGSENSE_NO_TOUR=1：不自动放引导（E2E 默认设上，见 e2e/app.ts） */
const options = (): GuideOptions => ({ noAutoTour: process.env.SPRINGSENSE_NO_TOUR === '1' })

export function createGuideApi(ctx: AppContext): Api['guide'] {
  return {
    state: async () => guideState(ctx, options()),
    markTourSeen: async () => markTourSeen(ctx, options())
  }
}
