import { create } from 'zustand'
import { tourReducer, type Available, type TourAction, type TourStatus } from '../guide/tour'
import { TOUR_STEPS } from '../guide/tourSteps'

interface TourStore {
  status: TourStatus
  /** 等着开始：auto = 第一次打开（到了看板、看板画好、没有弹窗时）；manual = 「重新看一遍引导」（回到看板就开始） */
  pending: 'auto' | 'manual' | null
  request(kind: 'auto' | 'manual'): void
  /** 按了按钮（available：这一步现在能不能放，界面按页面上有没有目标判断） */
  act(action: TourAction, available: Available): void
}

/** 引导放到哪一步（同一时间只有一个引导；指南页的「重新看一遍引导」和顶栏共用） */
export const useTourStore = create<TourStore>()((set) => ({
  status: { running: false },
  pending: null,
  request(kind) {
    // 自动的不盖掉手动的（手动的不用等看板画好）
    set((s) => ({ pending: s.pending === 'manual' ? 'manual' : kind }))
  },
  act(action, available) {
    set((s) => ({ status: tourReducer(s.status, action, TOUR_STEPS, available), pending: action === 'start' ? null : s.pending }))
  }
}))
