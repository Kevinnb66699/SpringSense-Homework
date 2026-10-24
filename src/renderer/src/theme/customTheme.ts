import type { ThemeConfig } from 'antd'
import { palettes, type PaletteId } from '@shared/appearancePresets'
import { darkTheme, lightTheme } from '.'
import { mixColor, onAccent } from './accent'

/** Replace component-level fixed colors as well as global tokens. */
export function customTheme(dark: boolean, accent: string, palette: PaletteId | 'default', text = '', secondary = ''): ThemeConfig {
  const base = dark ? darkTheme : lightTheme
  const replacements = new Map<string, string>()
  const replace = (old: string | undefined, color: string): void => { if (old) replacements.set(old.toLowerCase(), color) }
  const c = palette === 'default' ? null : palettes[palette].colors
  const paletteTokens = c ? {
    colorBgBase: c.base, colorBgLayout: c.base, colorBgContainer: c.base, colorBgElevated: c.mantle,
    colorBgContainerDisabled: c.mantle, colorBgTextHover: c.surface0, colorBgTextActive: c.surface1,
    colorTextBase: c.text, colorText: c.text, colorTextHeading: c.text, colorTextSecondary: c.subtext1,
    colorTextTertiary: c.subtext0, colorTextDescription: c.subtext0, colorTextQuaternary: c.overlay1,
    colorTextPlaceholder: c.overlay1, colorTextDisabled: c.overlay0, colorBorder: c.surface1, colorBorderSecondary: c.surface0,
    colorSplit: c.surface0, colorFill: c.surface0, colorFillSecondary: c.surface0, colorFillTertiary: c.mantle,
    colorFillQuaternary: c.mantle, colorFillAlter: c.mantle, controlItemBgHover: c.surface0
  } : {}
  if (c) {
    for (const [key, value] of Object.entries(paletteTokens)) replace(base.token?.[key as keyof NonNullable<ThemeConfig['token']>] as string | undefined, value)
    for (const old of dark ? ['#161512','#1f1e1b','#211f1c','#2b2a26','#2a2925','#2c2b27','#2a2926'] : ['#efebe3','#fbfaf7','#faf8f3','#eeeae2','#f8f6f1']) replace(old, c.mantle)
    for (const old of dark ? ['#45423b','#5a564e','#2e2c28'] : ['#d8d0c2','#b9af9e','#e3ddd1']) replace(old, c.surface1)
  }
  const surface = c?.base ?? (dark ? '#1b1a17' : '#f7f5f0')
  const primaryTokens = accent ? {
    colorPrimary: accent, colorInfo: accent, colorLink: accent,
    colorPrimaryBg: mixColor(accent, surface, .82), colorInfoBg: mixColor(accent, surface, .82),
    colorPrimaryBgHover: mixColor(accent, surface, .72),
    colorPrimaryBorder: mixColor(accent, surface, .55), colorInfoBorder: mixColor(accent, surface, .55),
    colorPrimaryHover: mixColor(accent, '#ffffff', .14), colorLinkHover: mixColor(accent, '#ffffff', .14),
    colorPrimaryActive: mixColor(accent, '#000000', .16), colorLinkActive: mixColor(accent, '#000000', .16),
    colorPrimaryText: accent, colorInfoText: accent, colorPrimaryTextHover: mixColor(accent, dark ? '#ffffff' : '#000000', .15),
    controlItemBgActive: mixColor(accent, surface, .82), controlItemBgActiveHover: mixColor(accent, surface, .72)
  } : {}
  if (accent) {
    for (const old of ['#3355c8','#4a6ad8','#93a9f5','#26429f','#b3c3fa','#4b6bcf']) replace(old, accent)
    for (const old of ['#dee4f6','#e2e7f7','#26304f','#2a3455']) replace(old, mixColor(accent, c?.base ?? (dark ? '#1b1a17' : '#f7f5f0'), .82))
    for (const old of ['#eef2fc','#222a42']) replace(old, mixColor(accent, c?.base ?? (dark ? '#1b1a17' : '#f7f5f0'), .92))
  }
  for (const [key, value] of Object.entries(primaryTokens)) replace(base.token?.[key as keyof NonNullable<ThemeConfig['token']>] as string | undefined, value)
  if (text) replace(base.token?.colorText, text)
  if (secondary) { replace(base.token?.colorTextSecondary, secondary); replace(base.token?.colorTextTertiary, secondary) }
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      let colorValue = value
      if (accent) colorValue = value.replace(/rgba\((?:51,\s*85,\s*200|147,\s*169,\s*245|35,\s*52,\s*120),\s*([\d.]+)\)/g, (_match, alpha: string) => `rgba(${[1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16)).join(', ')}, ${alpha})`)
      return colorValue.replace(/#[\da-f]{6}/gi, hex => replacements.get(hex.toLowerCase()) ?? hex)
    }
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, walk(v)]))
    return value
  }
  const result = walk(base) as ThemeConfig
  result.token = { ...result.token, ...paletteTokens, ...primaryTokens,
    ...(text ? { colorText: text, colorTextBase: text, colorTextHeading: text } : {}), ...(secondary ? { colorTextSecondary: secondary, colorTextTertiary: secondary, colorTextDescription: secondary } : {}) }
  // 只有主色底上的字跟着强调色换（全局的 colorTextLightSolid 还用在危险按钮、标签等别的底色上）：主按钮、日期选择器里选中的日期
  if (accent) {
    const on = onAccent(accent)
    result.components = {
      ...result.components,
      Button: { ...result.components?.Button, primaryColor: on },
      DatePicker: { ...result.components?.DatePicker, colorTextLightSolid: on }
    }
  }
  return result
}
