import styles from './WorkspaceLayout.module.css'

interface Props {
  label: string
  /** 当前宽度（top：高度） */
  value: number
  min: number
  max: number
  /** 向右拖是变宽（左栏）还是变窄（右栏）；top：横着的拖动条，在下面那块（终端面板）的上边，向上拖变高 */
  side: 'left' | 'right' | 'top'
  onChange(width: number): void
}

/** 栏与栏之间的拖动条（也可以用方向键调整：左右栏用左右键，top 用上下键） */
export default function ResizeHandle({ label, value, min, max, side, onChange }: Props): React.JSX.Element {
  const clamp = (w: number): number => Math.max(min, Math.min(max, Math.round(w)))
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const start = value
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX
      onChange(clamp(side === 'top' ? start - (ev.clientY - startY) : side === 'left' ? start + dx : start - dx))
    }
    const up = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      document.body.style.cursor = ''
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    document.body.style.cursor = side === 'top' ? 'row-resize' : 'col-resize'
  }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (side === 'top') {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      e.preventDefault()
      onChange(clamp(value + (e.key === 'ArrowUp' ? 16 : -16)))
      return
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const dir = e.key === 'ArrowRight' ? 1 : -1
    onChange(clamp(value + (side === 'left' ? dir : -dir) * 16))
  }
  return (
    <div
      role="separator"
      aria-orientation={side === 'top' ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={side === 'top' ? styles.handleRow : styles.handle}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <span className={styles.handleLine} />
    </div>
  )
}
