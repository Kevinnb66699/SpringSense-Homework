// 使用指南：第一次打开应用（老用户第一次用这个版本）时自动放一次的引导。放过没有记在 config.json 的 guideTourSeen：
// 没有这一项 = 还没放过；旧版本读写配置时原样保留它不认识的顶层字段，热更新退回旧版本再回来也不会再放一次。
// 「重新看一遍引导」是界面自己放的，不改这一项。
import type { GuideState } from '@shared/api'
import type { AppContext } from './context'

export interface GuideOptions {
  /** 不自动放引导（E2E 默认关掉，免得盖住别的测试要点的按钮；测引导的用例自己打开） */
  noAutoTour?: boolean
}

export function guideState(ctx: AppContext, opts: GuideOptions = {}): GuideState {
  const tourSeen = ctx.config.get().guideTourSeen === true
  return { tourSeen, autoTour: !tourSeen && !opts.noAutoTour }
}

/** 引导放过了：一开始放就记下（中途退出了应用也不再自动放，想看可以在使用指南里重新看） */
export function markTourSeen(ctx: AppContext, opts: GuideOptions = {}): GuideState {
  if (ctx.config.get().guideTourSeen !== true)
    ctx.config.update((c) => {
      c.guideTourSeen = true
    })
  return guideState(ctx, opts)
}
