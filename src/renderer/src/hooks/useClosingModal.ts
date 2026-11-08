import { useRef, useState } from 'react'

export interface ClosingModal<T> {
  /** 要不要渲染弹窗：开着，或者正在放关闭的动画 */
  mounted: boolean
  /** 弹窗里显示的内容：开着时是现在的，关的时候停在关之前的样子（不然动画里内容会变成空的 / 「已经不在了」） */
  value: T
  /** 交给 antd Modal 的 afterClose：关闭的动画放完了才拿掉 */
  afterClose(): void
}

/**
 * 「open 时才渲染」的弹窗也有关闭动画（规则 6）：open 变成 false 后先留着，把 open={false} 交给 antd Modal 放完关闭的动画，
 * afterClose 时再拿掉。系统设置了「减少动态效果」时 antd 不放动画，afterClose 马上来，直接没了
 */
export function useClosingModal<T>(open: boolean, value: T): ClosingModal<T> {
  const [mounted, setMounted] = useState(open)
  const last = useRef(value)
  if (open) last.current = value
  // 打开时马上挂上（渲染时按 open 改，不等 effect：不然第一帧没有弹窗）
  if (open && !mounted) setMounted(true)
  return {
    mounted: open || mounted,
    value: open ? value : last.current,
    afterClose: () => setMounted(false)
  }
}
