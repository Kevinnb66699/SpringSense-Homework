import type { AppearanceSettings, GlassRegion, GlassStyle } from './wallpaper'

export type GlassTarget = 'global' | GlassRegion

export function resolveGlassStyle(glass: AppearanceSettings['glass'], target: GlassTarget): GlassStyle {
  return target === 'global' || !glass.regions[target].custom ? glass.global : glass.regions[target]
}

/** Start independent editing from the currently visible style, not stale saved values. */
export function setGlassRegionCustom(glass: AppearanceSettings['glass'], target: GlassRegion, custom: boolean): void {
  if (custom && !glass.regions[target].custom) {
    glass.regions[target] = { ...glass.global, custom: true }
  } else {
    glass.regions[target].custom = custom
  }
}

/** A global edit synchronizes only that property, preserving other regional choices. */
export function updateGlassStyle<K extends keyof GlassStyle>(glass: AppearanceSettings['glass'], target: GlassTarget, key: K, value: GlassStyle[K]): void {
  if (target === 'global') {
    glass.global[key] = value
    for (const region of Object.values(glass.regions)) {
      const style: GlassStyle = region
      style[key] = value
    }
  } else {
    setGlassRegionCustom(glass, target, true)
    const style: GlassStyle = glass.regions[target]
    style[key] = value
  }
}
