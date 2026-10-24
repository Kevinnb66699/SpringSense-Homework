import { describe, expect, it } from 'vitest'
import { EffectClock } from '../../src/renderer/src/components/wallpaper/pointerTiming'
import { clickLifetime, pointerBounds, pointerSettings } from '../../src/renderer/src/components/wallpaper/pointerDrawing'
import { defaultAppearance, normalizeAppearance } from '../../src/shared/wallpaper'

describe('60 Hz pointer animation clock', () => {
  it.each([60, 120, 144, 165, 240])('targets 60 paints per second on a %s Hz display', hz => {
    const clock = new EffectClock()
    const frames = Array.from({ length: hz * 10 }, (_, i) => i * 1000 / hz).filter(now => clock.ready(now))
    expect(frames.length).toBeGreaterThanOrEqual(599)
    expect(frames.length).toBeLessThanOrEqual(601)
  })
  it('does not accumulate catch-up frames after stalls, and restarts immediately after idle', () => {
    const clock = new EffectClock()
    expect(clock.ready(0)).toBe(true)
    expect(clock.ready(5000)).toBe(true)
    expect(clock.ready(5001)).toBe(false)
    clock.reset()
    expect(clock.ready(5002)).toBe(true)
  })
})

describe('bounded full-resolution paint', () => {
  const st = pointerSettings({ ...defaultAppearance().effects, click: 'both', trail: 'comet' }, '#123456')
  it('includes all click radii, glow and trail points without invalid idle bounds', () => {
    expect(pointerBounds(st, [], [])).toBeNull()
    const bounds = pointerBounds(st, [{ x: 50, y: 60, t: 0, hue: 0 }, { x: 200, y: 90, t: 1, hue: 0 }], [{ x: 300, y: 250, t0: 0, seed: 1, hue: 0 }])!
    expect(bounds.x).toBeLessThan(50 - st.trailGlow)
    expect(bounds.y).toBeLessThan(60)
    expect(bounds.x + bounds.width).toBeGreaterThan(300 + st.size + st.clickGlow)
    expect(bounds.y + bounds.height).toBeGreaterThan(250 + st.size + st.clickGlow)
  })
  it('uses a short quiet ripple and preserves the full spark lifetime', () => {
    expect(clickLifetime({ ...st, clickStyle: 'ripple' })).toBe(520)
    expect(clickLifetime(st)).toBe(900)
    expect(clickLifetime({ ...st, clickStyle: 'spark' })).toBe(900)
  })
  it('defaults to disabled, unselected wallpaper and 60 fps without overriding explicit preferences', () => {
    expect(defaultAppearance()).toMatchObject({ enabled: false, activeId: null, playback: { fps: 60 } })
    expect(normalizeAppearance({})).toMatchObject({ enabled: false, activeId: null, playback: { fps: 60 } })
    expect(normalizeAppearance({ enabled: true, playback: { fps: 15 }, effects: { clickSize: 140, clickGlow: 60 } })).toMatchObject({ enabled: true, playback: { fps: 15 }, effects: { clickSize: 140, clickGlow: 60 } })
  })
})
