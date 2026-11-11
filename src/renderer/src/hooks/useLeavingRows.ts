import { useState } from 'react'
import { withLeaving, type Row } from '../lib/leavingRows'

/**
 * 列表里不在了的行先留着放完收起的动画（规则 6），放完（leave）再拿掉：返回要显示的行（含正在离开的，见 lib/leavingRows）。
 * 讨论里刚删掉的评论用它（作业广场的列表在 usePlazaPage 里自己做）
 */
export function useLeavingRows<T>(items: T[], key: (item: T) => number | string): { rows: Row<T>[]; leave(k: number | string): void } {
  const [state, setState] = useState(() => ({ src: items, rows: withLeaving<T>([], items, key) }))
  let current = state
  if (state.src !== items) {
    current = { src: items, rows: withLeaving(state.rows, items, key) }
    setState(current)
  }
  return {
    rows: current.rows,
    leave: (k) => setState((s) => ({ ...s, rows: s.rows.filter((r) => !(r.leaving && key(r.item) === k)) }))
  }
}
