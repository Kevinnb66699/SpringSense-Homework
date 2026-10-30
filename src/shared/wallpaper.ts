/** The library stores metadata and references original local assets. */
export const BUILTIN_BUTTERFLY_ID = '8ab8519f-fb70-4f59-81a5-77e5632c9a01'
export const WALLPAPER_SCHEME = 'sswallpaper'
export const WALLPAPER_PLAYER_PATH = '__springsense_player__'
export type WallpaperKind = 'image' | 'video' | 'web' | 'scene'
export type AuthorValue = boolean | number | string
export interface AuthorProperty {
  key: string; label: string; type: 'slider' | 'bool' | 'color' | 'textinput' | 'label' | 'combo'
  value: AuthorValue; editable?: boolean; min?: number; max?: number; step?: number
  options?: { label: string; value: AuthorValue }[]
}
export interface WallpaperItem {
  id: string; name: string; kind: WallpaperKind; entry: string; preview?: string
  /** Absolute original file or project directory; absent only for legacy copied items. */
  sourcePath?: string
  /** App-owned read-only assets; paths are rebound to the installed resource directory on startup. */
  builtin?: 'shorekeeper-butterfly'
  project?: boolean
  dependencyPaths?: string[]
  addedAt: string; hidden: boolean; favorite: boolean; properties: AuthorProperty[]
  values: Record<string, AuthorValue>
}
export type GlassRegion = 'rail' | 'header' | 'content' | 'cards' | 'editor'
/** frost 磨砂；liquid 液态（折射 + 高光，只用于导航栏、顶栏和卡片） */
export type GlassMaterial = 'frost' | 'liquid'
/** material 不写 = 磨砂：存档里只记 liquid，磨砂时和 0.2.15 及以前的存档一样（旧版本读到 liquid 会忽略它，按磨砂显示） */
export interface GlassStyle { color: string; opacity: number; blur: number; border: number; radius: number; fidelity?: number; material?: GlassMaterial }
export interface AppearanceSettings {
  enabled: boolean; activeId: string | null; palette: 'default' | 'latte' | 'frappe' | 'macchiato' | 'mocha'; theme: 'system' | 'light' | 'dark'; accent: string
  picture: { fit: 'cover' | 'contain' | 'stretch' | 'center'; x: number; y: number; zoom: number; flipX: boolean; flipY: boolean; blur: number; brightness: number; contrast: number; saturation: number; opacity: number; scrim: number }
  playback: { paused: boolean; muted: boolean; volume: number; rate: number; fps: number; quality: number; pauseHidden: boolean; pauseBattery: boolean; rotation: boolean; interval: number; order: 'sequential' | 'random'; waitForEnd: boolean; playlist: string[]; transition: 'cut' | 'fade' | 'push' | 'wipe' | 'iris' | 'zoom' | 'bands'; direction: 'left' | 'right' | 'up' | 'down'; duration: number }
  glass: { global: GlassStyle; regions: Record<GlassRegion, GlassStyle & { custom: boolean }> }
  typography: { enabled: boolean; family: string; size: number; weight: number; lineHeight: number; text: string; secondary: string; codeFamily: string; codeSize: number; caret: string }
  effects: { enabled: boolean; click: 'none' | 'ripple' | 'spark' | 'both'; clickSize: number; clickGlow: number; trail: 'none' | 'comet' | 'dust'; trailLength: number; trailWidth: number; trailGlow: number; opacity: number; blend: 'screen' | 'normal' | 'overlay' | 'multiply' | 'lighten'; colorMode: 'accent' | 'rainbow' | 'custom'; color: string; parallax: number; mascotId: string | null; mascotSize: number; mascotX: number; mascotY: number; mascotOpacity: number }
}
export interface WallpaperState { version: 1; items: WallpaperItem[]; appearance: AppearanceSettings }
export interface WallpaperImportResult { state: WallpaperState; imported: number; errors: string[] }
export interface WallpaperRuntime { visible: boolean; onBattery: boolean; suspended: boolean }
export function defaultAppearance(): AppearanceSettings {
  // fidelity 100：可读性保真全开，浅色主题下深色玻璃也会按对比度收住（否则深字落在变暗的底上）
  const glass: GlassStyle = { color: '#20232b', opacity: 55, blur: 6, border: 20, radius: 14, fidelity: 100 }
  const region = (): GlassStyle & { custom: boolean } => ({ ...glass, custom: false })
  return {
    enabled: false, activeId: null, palette: 'default', theme: 'system', accent: '',
    picture: { fit: 'cover', x: 50, y: 50, zoom: 100, flipX: false, flipY: false, blur: 0, brightness: 100, contrast: 100, saturation: 100, opacity: 100, scrim: 25 },
    playback: { paused: false, muted: true, volume: 30, rate: 1, fps: 60, quality: 75, pauseHidden: true, pauseBattery: false, rotation: false, interval: 1800, order: 'sequential', waitForEnd: false, playlist: [], transition: 'fade', direction: 'left', duration: 800 },
    glass: { global: glass, regions: { rail: region(), header: region(), content: { ...region(), custom: true, opacity: 18, blur: 0 }, cards: region(), editor: region() } },
    typography: { enabled: false, family: '', size: 14, weight: 400, lineHeight: 1.6, text: '', secondary: '', codeFamily: '', codeSize: 13, caret: '#93a9f5' },
    effects: { enabled: true, click: 'none', clickSize: 90, clickGlow: 20, trail: 'none', trailLength: 420, trailWidth: 3, trailGlow: 60, opacity: 85, blend: 'screen', colorMode: 'accent', color: '#93a9f5', parallax: 0, mascotId: null, mascotSize: 180, mascotX: 90, mascotY: 90, mascotOpacity: 100 }
  }
}
const number = (v: unknown, d: number, lo: number, hi: number): number => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d
const bool = (v: unknown, d: boolean): boolean => typeof v === 'boolean' ? v : d
const text = (v: unknown, d = ''): string => typeof v === 'string' ? v.slice(0, 150) : d
const color = (v: unknown, d: string): string => typeof v === 'string' && (/^#[0-9a-f]{6}$/i.test(v) || v === '') ? v : d
const enumValue = <T extends string>(v: unknown, d: T, choices: readonly T[]): T => choices.includes(v as T) ? v as T : d
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
export const validWallpaperId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
/** Migrate old slider values to the nearest supported scene frame rate. */
export function sceneFps(value: unknown): 15 | 30 | 60 {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 60
  return [15, 30, 60].reduce((best, fps) => Math.abs(value - fps) < Math.abs(value - best) ? fps : best, 30) as 15 | 30 | 60
}
export function normalizeAppearance(input: unknown): AppearanceSettings {
  const v = obj(input), d = defaultAppearance(), p = obj(v.picture), b = obj(v.playback), g = obj(v.glass), t = obj(v.typography), e = obj(v.effects)
  // 缺的值用这个区域自己的默认值（页面底板默认就和全局不同）
  const glass = (value: unknown, z: GlassStyle = d.glass.global): GlassStyle => {
    const x = obj(value)
    return { color: color(x.color, z.color) || z.color, opacity: number(x.opacity, z.opacity, 0, 100), blur: number(x.blur, z.blur, 0, 60), border: number(x.border, z.border, 0, 100), radius: number(x.radius, z.radius, 0, 40), fidelity: number(x.fidelity, z.fidelity ?? 100, 0, 100), ...(x.material === 'liquid' ? { material: 'liquid' as const } : {}) }
  }
  return {
    enabled: bool(v.enabled, d.enabled), activeId: validWallpaperId(v.activeId) ? v.activeId : null,
    palette: enumValue(v.palette, 'default', ['default', 'latte', 'frappe', 'macchiato', 'mocha']),
    theme: enumValue(v.theme, d.theme, ['system', 'light', 'dark']), accent: color(v.accent, ''),
    picture: { fit: enumValue(p.fit, d.picture.fit, ['cover', 'contain', 'stretch', 'center']), x: number(p.x, 50, 0, 100), y: number(p.y, 50, 0, 100), zoom: number(p.zoom, 100, 50, 250), flipX: bool(p.flipX, false), flipY: bool(p.flipY, false), blur: number(p.blur, 0, 0, 50), brightness: number(p.brightness, 100, 0, 200), contrast: number(p.contrast, 100, 0, 200), saturation: number(p.saturation, 100, 0, 300), opacity: number(p.opacity, 100, 0, 100), scrim: number(p.scrim, 25, 0, 100) },
    playback: { paused: bool(b.paused, false), muted: bool(b.muted, true), volume: number(b.volume, 30, 0, 100), rate: number(b.rate, 1, .25, 3), fps: sceneFps(b.fps), quality: number(b.quality, 75, 25, 100), pauseHidden: bool(b.pauseHidden, true), pauseBattery: bool(b.pauseBattery, false), rotation: bool(b.rotation, false), interval: number(b.interval, 1800, 15, 86400), order: enumValue(b.order, 'sequential', ['sequential', 'random']), waitForEnd: bool(b.waitForEnd, false), playlist: Array.isArray(b.playlist) ? [...new Set(b.playlist.filter(validWallpaperId))].slice(0, 1000) : [], transition: enumValue(b.transition, 'fade', ['cut', 'fade', 'push', 'wipe', 'iris', 'zoom', 'bands']), direction: enumValue(b.direction, 'left', ['left', 'right', 'up', 'down']), duration: number(b.duration, 800, 150, 3000) },
    glass: { global: glass(g.global), regions: Object.fromEntries((Object.keys(d.glass.regions) as GlassRegion[]).map(key => { const r = obj(obj(g.regions)[key]), def = d.glass.regions[key]; return [key, { ...glass(r, def), custom: bool(r.custom, def.custom) }] })) as AppearanceSettings['glass']['regions'] },
    typography: { enabled: bool(t.enabled, false), family: text(t.family), size: number(t.size, 14, 11, 22), weight: number(t.weight, 400, 300, 700), lineHeight: number(t.lineHeight, 1.6, 1.2, 2.4), text: color(t.text, ''), secondary: color(t.secondary, ''), codeFamily: text(t.codeFamily), codeSize: number(t.codeSize, 13, 10, 24), caret: color(t.caret, '#93a9f5') },
    effects: { enabled: bool(e.enabled, true), click: enumValue(e.click, 'none', ['none', 'ripple', 'spark', 'both']), clickSize: number(e.clickSize, d.effects.clickSize, 40, 400), clickGlow: number(e.clickGlow, d.effects.clickGlow, 0, 100), trail: enumValue(e.trail === 'dots' ? 'comet' : e.trail === 'stars' ? 'dust' : e.trail, 'none', ['none', 'comet', 'dust']), trailLength: number(e.trailLength, 420, 80, 2000), trailWidth: number(e.trailWidth, 3, 1, 12), trailGlow: number(e.trailGlow, 60, 0, 100), opacity: number(e.opacity, 85, 10, 100), blend: enumValue(e.blend, 'screen', ['screen', 'normal', 'overlay', 'multiply', 'lighten']), colorMode: enumValue(e.colorMode, e.color ? 'custom' : 'accent', ['accent', 'rainbow', 'custom']), color: color(e.color, '#93a9f5') || '#93a9f5', parallax: number(e.parallax, 0, 0, 30), mascotId: validWallpaperId(e.mascotId) ? e.mascotId : null, mascotSize: number(e.mascotSize, 180, 40, 500), mascotX: number(e.mascotX, 90, 0, 100), mascotY: number(e.mascotY, 90, 0, 100), mascotOpacity: number(e.mascotOpacity, 100, 0, 100) }
  }
}
export function wallpaperUrl(item: WallpaperItem, path = item.entry): string {
  return `${WALLPAPER_SCHEME}://${item.id}/${path.split('/').map(encodeURIComponent).join('/')}`
}
export function nextWallpaper(state: WallpaperState, random = Math.random): string | null {
  const { playback: p, activeId } = state.appearance
  const available = state.items.filter(i => !i.hidden && (!p.playlist.length || p.playlist.includes(i.id)))
  if (!available.length) return null
  if (p.order === 'random' && available.length > 1) { const rest = available.filter(i => i.id !== activeId); return rest[Math.floor(random() * rest.length)].id }
  return available[(available.findIndex(i => i.id === activeId) + 1) % available.length].id
}
