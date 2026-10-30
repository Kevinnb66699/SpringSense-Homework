import { useEffect, useMemo, useState } from 'react'
import { App as AntApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { useWallpaper } from '../store/wallpaper'
import { palettes } from '@shared/appearancePresets'
import { AccentContext, mixColor, onAccent } from './accent'
import { customTheme } from './customTheme'
import { glassBackground } from './glass'
import { resolveGlassStyle } from '@shared/glass'
import type { GlassRegion, GlassStyle } from '@shared/wallpaper'

const DARK_QUERY = '(prefers-color-scheme: dark)'
/** 液态玻璃只用于这几个区域：页面底板、编辑器面积大，叠在视频 / 场景壁纸上折射太耗 GPU，选了液态也按磨砂显示 */
const LIQUID_REGIONS: GlassRegion[] = ['rail', 'header', 'cards']

/** 跟随系统外观切换浅色/深色：antd 用 ThemeConfig，自定义组件用 <html data-theme> 下的 CSS 变量 */
export default function ThemeRoot({ children }: { children: React.ReactNode }): React.JSX.Element {
  const appearance = useWallpaper((s) => s.state.appearance)
  // 和 WallpaperLayer 一样的条件：正在用的壁纸被隐藏了就不算有壁纸（否则界面变成玻璃，后面却什么都没有）
  const wallpaperShown = useWallpaper((s) => s.state.appearance.enabled && s.state.items.some((i) => i.id === s.state.appearance.activeId && !i.hidden))
  const loadAppearance = useWallpaper((s) => s.load)
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(DARK_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(DARK_QUERY)
    const onChange = (): void => setSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  useEffect(() => { void loadAppearance() }, [loadAppearance])
  const dark = appearance.theme === 'system' ? systemDark : appearance.theme === 'dark'
  const palette = appearance.palette === 'default' ? null : palettes[appearance.palette]
  const customAccent = appearance.accent || palette?.colors.blue || ''
  const accent = customAccent || (dark ? '#93a9f5' : '#3355c8')
  const typography = appearance.typography
  const theme = useMemo(() => customTheme(dark, customAccent, appearance.palette,
    typography.enabled ? typography.text : '', typography.enabled ? typography.secondary : ''),
    [dark, customAccent, appearance.palette, typography.enabled, typography.text, typography.secondary])
  useEffect(() => {
    const root = document.documentElement
    const style = root.style
    const alpha = (value: number): string => Math.max(0, Math.min(1, value / 100)).toFixed(3)
    const setGlass = (prefix: string, glass: GlassStyle): void => {
      style.setProperty(`--${prefix}-bg`, glassBackground(glass, dark))
      style.setProperty(`--${prefix}-blur`, `${glass.blur}px`)
      style.setProperty(`--${prefix}-border`, `rgba(255, 255, 255, ${alpha(glass.border)})`)
      style.setProperty(`--${prefix}-radius`, `${glass.radius}px`)
    }
    const global = appearance.glass.global
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.wallpaper = wallpaperShown ? 'true' : 'false'
    root.dataset.customFont = appearance.typography.enabled ? 'true' : 'false'
    setGlass('glass', global)
    setGlass('glass-rail', resolveGlassStyle(appearance.glass, 'rail'))
    setGlass('glass-header', resolveGlassStyle(appearance.glass, 'header'))
    setGlass('glass-content', resolveGlassStyle(appearance.glass, 'content'))
    // 页面底板不模糊时不设 backdrop-filter：blur(0) 也会让它成为里面卡片、编辑器的模糊底，它们就模糊不到壁纸了
    const contentBlur = resolveGlassStyle(appearance.glass, 'content').blur
    style.setProperty('--glass-content-filter', contentBlur > 0 ? `blur(${contentBlur}px)` : 'none')
    setGlass('glass-cards', resolveGlassStyle(appearance.glass, 'cards'))
    setGlass('glass-editor', resolveGlassStyle(appearance.glass, 'editor'))
    // 选了液态材质的区域（wallpaper.css 按它加折射和高光），如 "rail header cards"
    root.dataset.liquid = LIQUID_REGIONS.filter((r) => resolveGlassStyle(appearance.glass, r).material === 'liquid').join(' ')
    style.setProperty('--cards-bg', 'var(--glass-cards-bg)')
    style.setProperty('--cards-blur', 'var(--glass-cards-blur)')
    style.setProperty('--cards-border', 'var(--glass-cards-border)')
    style.setProperty('--cards-radius', 'var(--glass-cards-radius)')
    style.setProperty('--editor-bg', 'var(--glass-editor-bg)')
    style.setProperty('--custom-font', appearance.typography.family.trim() || 'var(--ss-font)')
    style.setProperty('--custom-size', `${appearance.typography.size}px`)
    style.setProperty('--custom-weight', `${appearance.typography.weight}`)
    style.setProperty('--custom-line', `${appearance.typography.lineHeight}`)
    style.setProperty('--custom-text', appearance.typography.text || 'var(--ss-text)')
    style.setProperty('--custom-secondary', appearance.typography.secondary || 'var(--ss-text-2)')
    style.setProperty('--custom-code-font', appearance.typography.codeFamily.trim() || 'var(--ss-font-mono)')
    style.setProperty('--custom-code-size', `${appearance.typography.codeSize}px`)
    style.setProperty('--custom-caret', appearance.typography.caret)
    const variables: Record<string, string> = { '--ss-accent': accent }
    const c = palette?.colors
    if (c) Object.assign(variables, {
      '--ss-paper': c.base, '--ss-rail': c.mantle, '--ss-rail-border': c.surface0,
      '--ss-surface': c.base, '--ss-surface-sunken': c.mantle, '--ss-surface-muted': c.mantle, '--ss-segment-track': c.crust,
      '--ss-border': c.surface0, '--ss-border-strong': c.surface1, '--ss-border-hover': c.surface2, '--ss-border-dashed': c.surface1,
      '--ss-divider': c.surface0, '--ss-divider-soft': c.mantle,
      '--ss-text': c.text, '--ss-text-2': c.subtext1, '--ss-text-3': c.subtext0, '--ss-text-4': c.overlay1, '--ss-text-disabled': c.overlay0,
      '--ss-hover': c.surface0, '--ss-hover-soft': c.mantle, '--ss-tree-hover': c.surface0,
      '--ss-skeleton-from': c.mantle, '--ss-skeleton-to': c.surface0,
      '--ss-neutral': c.subtext0, '--ss-neutral-tint': c.surface0, '--ss-neutral-dot': c.overlay1
    })
    if (customAccent) {
      const base = c?.base || (dark ? '#1b1a17' : '#f7f5f0')
      Object.assign(variables, {
        '--ss-primary': accent, '--ss-primary-text': accent, '--ss-primary-strong': mixColor(accent, dark ? '#ffffff' : '#000000', .15),
        '--ss-primary-tint': mixColor(accent, base, .82), '--ss-primary-soft': mixColor(accent, base, .92),
        '--ss-selected': mixColor(accent, base, .82), '--ss-focus-ring': `0 0 0 2px ${accent}`, '--ss-focus-halo': `0 0 0 3px ${accent}38`,
        '--ss-on-primary': onAccent(accent), '--ss-file-md': accent
      })
    }
    if (typography.enabled && typography.text) variables['--ss-text'] = typography.text
    if (typography.enabled && typography.secondary) {
      variables['--ss-text-2'] = typography.secondary; variables['--ss-text-3'] = typography.secondary
    }
    for (const [name, value] of Object.entries(variables)) if (style.getPropertyValue(name) !== value) style.setProperty(name, value)
    return () => { for (const name of Object.keys(variables)) style.removeProperty(name) }
  }, [appearance.glass, wallpaperShown, typography, dark, accent, customAccent, palette])

  return (
    <AccentContext.Provider value={accent}><ConfigProvider theme={theme} locale={zhCN} button={{ autoInsertSpace: false }}>
      {/* 轻提示在顶栏下方 12px，最多 3 条 */}
      <AntApp message={{ top: 68, maxCount: 3 }}>{children}</AntApp>
    </ConfigProvider></AccentContext.Provider>
  )
}
