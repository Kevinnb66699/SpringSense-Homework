import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { AppearanceSettings } from '@shared/wallpaper'
import { drawClicks, drawTrail, pointerSettings, clickLifetime, pointerBounds, type TrailPoint, type ClickPoint } from './pointerDrawing'

import { EffectClock } from './pointerTiming'

const CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [role="combobox"], [contenteditable="true"], .ant-modal, .ant-select-dropdown, .ant-popover'

/** Event-driven canvas: no React updates on pointer movement, no frames at rest. */
export default function PointerEffects({ effects, accent }: { effects: AppearanceSettings['effects']; accent: string }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const settings = useRef(pointerSettings(effects, accent))
  settings.current = pointerSettings(effects, accent)
  const active = effects.enabled && (effects.click !== 'none' || effects.trail !== 'none')
  useEffect(() => {
    const node = canvas.current, g = node?.getContext('2d')
    if (!node || !g || !active) return
    let trail: TrailPoint[] = [], clicks: ClickPoint[] = [], raf = 0, hue = 0, seed = 0
    const clock = new EffectClock()
    let dirty: ReturnType<typeof pointerBounds> = null
    const nextHue = (): number => (hue = (hue + 24) % 360)
    const clear = (): void => { cancelAnimationFrame(raf); raf = 0; trail = []; clicks = []; dirty = null; clock.reset(); g.resetTransform(); g.clearRect(0, 0, node.width, node.height) }
    const kick = (): void => { if (!raf && !document.hidden) raf = requestAnimationFrame(frame) }
    const frame = (now: number): void => {
      raf = 0
      if (!clock.ready(now)) { kick(); return }
      const st = settings.current
      const life = st.trail ? st.lifeMs : 0
      trail = trail.filter(p => now - p.t <= life)
      clicks = st.click ? clicks.filter(p => now - p.t0 < clickLifetime(st)) : []
      const width = innerWidth, height = innerHeight, dpr = window.devicePixelRatio || 1
      const w = Math.round(width * dpr), h = Math.round(height * dpr)
      if (node.width !== w || node.height !== h) { node.width = w; node.height = h; dirty = null }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      if (dirty) g.clearRect(dirty.x, dirty.y, dirty.width, dirty.height)
      dirty = pointerBounds(st, trail, clicks)
      if (dirty) {
        g.save(); g.beginPath(); g.rect(dirty.x, dirty.y, dirty.width, dirty.height); g.clip()
        g.globalCompositeOperation = 'lighter'
        drawTrail(g, now, st, trail); drawClicks(g, now, st, clicks)
        g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.shadowBlur = 0
        g.restore()
        kick()
      } else clock.reset()
    }
    const move = (e: PointerEvent): void => {
      if (!settings.current.trail || document.hidden) return
      const last = trail[trail.length - 1]
      if (last && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 3) return
      trail.push({ x: e.clientX, y: e.clientY, t: performance.now(), hue: nextHue() })
      if (trail.length > 96) trail.splice(0, trail.length - 96)
      kick()
    }
    const down = (e: PointerEvent): void => {
      if (!settings.current.click || document.hidden || (e.target instanceof Element && e.target.closest(CONTROLS))) return
      clicks.push({ x: e.clientX, y: e.clientY, t0: performance.now(), seed: ++seed, hue: nextHue() })
      if (clicks.length > 24) clicks.splice(0, clicks.length - 24)
      kick()
    }
    const visibility = (): void => { if (document.hidden) clear() }
    document.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerdown', down, { passive: true })
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('resize', kick)
    return () => {
      clear()
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerdown', down)
      document.removeEventListener('visibilitychange', visibility); window.removeEventListener('resize', kick)
    }
  }, [active])
  // Outside the app shell so backdrop filters cannot blur the pointer overlay.
  return createPortal(<div className="wallpaper-fx" aria-hidden="true" style={{ opacity: effects.opacity / 100, mixBlendMode: effects.blend, display: active ? undefined : 'none' }}><canvas ref={canvas} /></div>, document.body)
}
