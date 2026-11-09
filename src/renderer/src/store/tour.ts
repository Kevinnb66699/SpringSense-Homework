import { create } from 'zustand'
import { tourReducer, type Available, type TourAction, type TourStatus } from '../guide/tour'
import { TOUR_STEPS } from '../guide/tourSteps'

interface TourStore {
  status: TourStatus
  /** 等着开始：auto = 第一次打开（到了看板、看板画好、没有弹窗时）；manual = 「重新看一遍引导」、被弹窗打断后接着放（回到看板、没有弹窗就开始） */
  pending: 'auto' | 'manual' | null
  /** 开始时从第几步放（TOUR_STEPS 的下标）：从头放是 0，被弹窗打断时是打断的那一步 */
  from: number
  request(kind: 'auto' | 'manual'): void
  /** 按了按钮（available：这一步现在能不能放，界面按页面上有没有目标判断） */
  act(action: TourAction, available: Available): void
  /** 放着的时候弹出了别的弹窗：先停下，弹窗都关了再从这一步接着放（还在看板上时；离开了就等回到看板） */
  pause(): void
}

/** 引导放到哪一步（同一时间只有一个引导；指南页的「重新看一遍引导」和顶栏共用） */
export const useTourStore = create<TourStore>()((set) => ({
  status: { running: false },
  pending: null,
  from: 0,
  request(kind) {
    // 自动的不盖掉手动的（手动的不用等看板画好）；都从头放
    set((s) => ({ pending: s.pending === 'manual' ? 'manual' : kind, from: 0 }))
  },
  act(action, available) {
    set((s) =>
      action === 'start'
        ? { status: tourReducer(s.status, action, TOUR_STEPS, available, s.from), pending: null, from: 0 }
        : { status: tourReducer(s.status, action, TOUR_STEPS, available) }
    )
  },
  pause() {
    set((s) => (s.status.running ? { status: { running: false }, pending: 'manual', from: s.status.index } : s))
  }
}))
