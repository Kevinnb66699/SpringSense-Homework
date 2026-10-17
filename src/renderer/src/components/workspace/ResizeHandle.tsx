import styles from './WorkspaceLayout.module.css'

interface Props {
  label: string
  /** 当前宽度 */
  value: number
  min: number
  max: number
  /** 向右拖是变宽（左栏）还是变窄（右栏） */
  side: 'left' | 'right'
  onChange(width: number): void
}

/** 栏与栏之间的拖动条（也可以用左右方向键调整） */
export default function ResizeHandle({ label, value, min, max, side, onChange }: Props): React.JSX.Element {
  const clamp = (w: number): number => Math.max(min, Math.min(max, Math.round(w)))
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const startX = e.clientX
    const start = value
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX
      onChange(clamp(side === 'left' ? start + dx : start - dx))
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
    document.body.style.cursor = 'col-resize'
  }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const dir = e.key === 'ArrowRight' ? 1 : -1
    onChange(clamp(value + (side === 'left' ? dir : -dir) * 16))
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={styles.handle}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <span className={styles.handleLine} />
    </div>
  )
}
