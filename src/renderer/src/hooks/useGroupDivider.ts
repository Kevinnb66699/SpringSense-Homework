/** 分成两栏时每栏至少这么宽（拖动两栏中间的拖动条时） */
const GROUP_MIN = 280
/** 两栏中间的拖动条按一下方向键挪多少（比例） */
const RATIO_STEP = 0.05

/** 分栏时左边一栏实际占多宽（0.2–0.8）：记着的比例不对时各一半 */
export const leftShare = (ratio: number): number => (Number.isFinite(ratio) ? Math.min(0.8, Math.max(0.2, ratio)) : 0.5)

/** 两栏的列宽（标签栏那一行和编辑区用同一个）：不分栏时右边一栏是 0（展开 / 收起时在这两个样子之间过渡）。记着的比例不对时各一半 */
export function columnsOf(split: boolean, ratio: number): string {
  const r = leftShare(ratio)
  return split ? `minmax(0, ${r * 100}fr) 1px minmax(0, ${(1 - r) * 100}fr)` : 'minmax(0, 100fr) 0px minmax(0, 0fr)'
}

/** 左边一栏的比例：两栏都至少 GROUP_MIN 宽（编辑区太窄时各一半） */
export function clampRatio(ratio: number, width: number): number {
  const min = Math.min(0.5, Math.max(0.2, GROUP_MIN / Math.max(width, 1)))
  return Math.max(min, Math.min(1 - min, ratio))
}

interface Options {
  /** 编辑区和标签栏那一行：列宽都是 columns */
  body: React.RefObject<HTMLDivElement | null>
  bars: React.RefObject<HTMLDivElement | null>
  /** 分成了两栏 */
  split: boolean
  /** 左边一栏占编辑区多宽（0–1） */
  ratio: number
  /** 拖完、按了方向键之后的比例：记下来 */
  onRatio(ratio: number): void
}

export interface GroupDivider {
  /** 两栏的列宽（grid-template-columns，见 columnsOf） */
  columns: string
  /** 在两栏中间的拖动条上按下：拖的时候直接改两行的列宽（不重新渲染），松开后交给 onRatio */
  onDividerDown(e: React.PointerEvent<HTMLElement>): void
  /** 拖动条上按左右方向键：一次挪 RATIO_STEP */
  onDividerKey(e: React.KeyboardEvent): void
}

/** 两栏的列宽和两栏中间的拖动条（逻辑部分；拖动条长什么样在组件里）：两栏都至少 GROUP_MIN 宽 */
export function useGroupDivider({ body, bars, split, ratio, onRatio }: Options): GroupDivider {
  const onDividerDown = (e: React.PointerEvent<HTMLElement>): void => {
    const bodyEl = body.current
    const barsEl = bars.current
    if (e.button !== 0 || !bodyEl || !barsEl) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const r = bodyEl.getBoundingClientRect()
    let next = ratio
    const move = (ev: PointerEvent): void => {
      next = clampRatio((ev.clientX - r.left) / r.width, r.width)
      bodyEl.style.gridTemplateColumns = barsEl.style.gridTemplateColumns = columnsOf(true, next)
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      document.body.style.cursor = ''
      onRatio(next)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    document.body.style.cursor = 'col-resize'
  }
  const onDividerKey = (e: React.KeyboardEvent): void => {
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!dir) return
    e.preventDefault()
    onRatio(clampRatio(ratio + dir * RATIO_STEP, body.current?.clientWidth ?? 0))
  }
  return { columns: columnsOf(split, ratio), onDividerDown, onDividerKey }
}
