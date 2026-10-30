import { describe, expect, it } from 'vitest'
import { applyGlassPreset, applyPalette, colorSwatches, glassPresets, palettes, type PaletteId } from '../src/shared/appearancePresets'
import { resolveGlassStyle, setGlassRegionCustom, updateGlassStyle } from '../src/shared/glass'
import { defaultAppearance, normalizeAppearance, sceneFps, type GlassRegion } from '../src/shared/wallpaper'

const id = '123e4567-e89b-12d3-a456-426614174000'
describe('外观设置迁移', () => {
  it.each([[15, 15], [30, 30], [60, 60], [24, 30], [120, 60], [0, 15], [undefined, 60], [NaN, 60]])('将帧率 %s 迁移到 %s', (value, expected) => {
    expect(sceneFps(value)).toBe(expected)
    expect(normalizeAppearance({ playback: { fps: value } }).playback.fps).toBe(expected)
  })
  it('保留老版本特效颜色和设置，迁移轨迹样式', () => {
    expect(normalizeAppearance({ effects: { trail: 'dots', color: '#123456' } }).effects).toMatchObject({ trail: 'comet', colorMode: 'custom', color: '#123456' })
    expect(normalizeAppearance({ effects: { trail: 'stars' } }).effects.trail).toBe('dust')
    expect(normalizeAppearance({}).effects.colorMode).toBe('accent')
  })
})

describe('完整外观预设', () => {
  it('七套玻璃预设能保存并重新导入，保留壁纸、播放和鼠标效果', () => {
    expect(glassPresets).toHaveLength(7)
    expect(new Set(glassPresets.map(p => p.id)).size).toBe(7)
    for (const preset of glassPresets) {
      const settings = defaultAppearance()
      settings.activeId = id; settings.playback.fps = 60; settings.playback.playlist = [id]; settings.effects.click = 'both'
      const before = structuredClone(settings)
      applyGlassPreset(settings, preset)
      expect(settings.glass).toEqual({ global: preset.global, regions: preset.regions })
      expect(settings.picture.scrim).toBe(preset.scrim)
      expect(settings.activeId).toBe(id)
      expect(settings.playback).toEqual(before.playback)
      expect(settings.effects).toEqual(before.effects)
      expect(normalizeAppearance(JSON.parse(JSON.stringify(settings)))).toEqual(settings)
      settings.glass.global.color = '#123456'
      expect(preset.global.color).not.toBe('#123456')
    }
  })

  it.each(Object.keys(palettes) as PaletteId[])('%s 色卡统一强调色、玻璃及特效颜色且保留播放配置', id => {
    const settings = defaultAppearance(), playback = structuredClone(settings.playback)
    settings.typography.text = '#ffffff'
    applyPalette(settings, id)
    expect(settings.accent).toBe(palettes[id].colors.blue)
    expect(settings.glass.global.color).toBe(palettes[id].colors.base)
    expect(settings.effects.color).toBe(palettes[id].colors.mauve)
    expect(settings.typography.text).toBe('')
    expect(settings.theme).toBe(palettes[id].dark ? 'dark' : 'light')
    expect(settings.playback).toEqual(playback)
    expect(normalizeAppearance(settings)).toEqual(settings)
    expect(colorSwatches(id, palettes[id].dark).length).toBeGreaterThan(10)
    expect(colorSwatches(id, palettes[id].dark).every(s => /^#[a-f0-9]{6}$/.test(s.color))).toBe(true)
  })
})


describe('全局与分区玻璃设置', () => {
  const regions: GlassRegion[] = ['rail', 'header', 'content', 'cards', 'editor']

  it.each(glassPresets)('$name：全局修改同步所有分区，保留其他独立参数', preset => {
    const settings = defaultAppearance()
    applyGlassPreset(settings, preset)
    const before = structuredClone(settings.glass)
    updateGlassStyle(settings.glass, 'global', 'blur', 5)
    for (const region of regions) {
      expect(resolveGlassStyle(settings.glass, region).blur).toBe(5)
      expect(settings.glass.regions[region]).toEqual({ ...before.regions[region], blur: 5 })
    }
    expect(settings.glass.global).toEqual({ ...before.global, blur: 5 })
    expect(normalizeAppearance(settings).glass).toEqual(settings.glass)
  })

  it('继承区域显示全局值，首次调整顶栏以当前显示值为基础', () => {
    const settings = defaultAppearance(), glass = settings.glass
    glass.global = { color: '#123456', blur: 9, opacity: 23, border: 11, radius: 7, fidelity: 20 }
    const before = structuredClone(glass)
    expect(resolveGlassStyle(glass, 'header')).toEqual(glass.global)
    updateGlassStyle(glass, 'header', 'opacity', 40)
    expect(glass.regions.header).toEqual({ ...before.global, opacity: 40, custom: true })
    expect(glass.global).toEqual(before.global)
    for (const region of regions.filter(region => region !== 'header')) {
      expect(glass.regions[region]).toEqual(before.regions[region])
    }
  })

  it('关闭独立样式后跟随全局，再启用时保留当前视觉效果', () => {
    const glass = defaultAppearance().glass
    updateGlassStyle(glass, 'header', 'blur', 30)
    setGlassRegionCustom(glass, 'header', false)
    expect(resolveGlassStyle(glass, 'header').blur).toBe(glass.global.blur)
    updateGlassStyle(glass, 'global', 'color', '#654321')
    setGlassRegionCustom(glass, 'header', true)
    expect(glass.regions.header).toEqual({ ...glass.global, custom: true })
    const before = structuredClone(glass.regions.header)
    setGlassRegionCustom(glass, 'header', true)
    expect(glass.regions.header).toEqual(before)
  })

  it('全局颜色、透明度、保真度、边框及圆角也能同步独立区域', () => {
    const glass = defaultAppearance().glass
    updateGlassStyle(glass, 'global', 'color', '#abcdef')
    updateGlassStyle(glass, 'global', 'opacity', 25)
    updateGlassStyle(glass, 'global', 'fidelity', 35)
    updateGlassStyle(glass, 'global', 'border', 15)
    updateGlassStyle(glass, 'global', 'radius', 10)
    for (const region of regions) {
      expect(resolveGlassStyle(glass, region)).toMatchObject({
        color: '#abcdef', opacity: 25, fidelity: 35, border: 15, radius: 10
      })
    }
  })
})

describe('玻璃材质（磨砂 / 液态）', () => {
  const regions: GlassRegion[] = ['rail', 'header', 'content', 'cards', 'editor']

  it('不写或认不出来的材质都是磨砂，存档里不写 material（和 0.2.15 的存档一样）', () => {
    const fresh = normalizeAppearance(undefined)
    expect(fresh.glass.global).not.toHaveProperty('material')
    for (const region of regions) expect(fresh.glass.regions[region]).not.toHaveProperty('material')
    for (const material of ['frost', 'glass', 1, null]) {
      const v = normalizeAppearance({ glass: { global: { material }, regions: { rail: { material } } } })
      expect(v.glass.global).not.toHaveProperty('material')
      expect(v.glass.regions.rail).not.toHaveProperty('material')
    }
  })

  it('液态保存下来，按区域分别记', () => {
    const settings = defaultAppearance()
    updateGlassStyle(settings.glass, 'global', 'material', 'liquid')
    updateGlassStyle(settings.glass, 'header', 'material', undefined)
    const v = normalizeAppearance(JSON.parse(JSON.stringify(settings)))
    expect(v.glass.global.material).toBe('liquid')
    expect(resolveGlassStyle(v.glass, 'rail').material).toBe('liquid')
    expect(resolveGlassStyle(v.glass, 'header').material).toBeUndefined()
    expect(v.glass.regions.header.custom).toBe(true)
  })

  it('换玻璃预设时保留各区域选的材质；磨砂时和预设完全一样', () => {
    const preset = glassPresets[0]
    const settings = defaultAppearance()
    updateGlassStyle(settings.glass, 'global', 'material', 'liquid')
    applyGlassPreset(settings, preset)
    expect(settings.glass.global).toEqual({ ...preset.global, material: 'liquid' })
    for (const region of regions) expect(settings.glass.regions[region]).toEqual({ ...preset.regions[region], material: 'liquid' })
    const frost = defaultAppearance()
    applyGlassPreset(frost, preset)
    expect(frost.glass).toEqual({ global: preset.global, regions: preset.regions })
  })

  it('换玻璃预设时按区域现在看到的材质保留（跟随全局的区域不看它存着的旧材质）', () => {
    const heavy = glassPresets.find(p => p.name === '重磨砂')!
    // 全局液态；导航栏开独立样式选磨砂，再关掉独立样式：导航栏跟随全局，看到的是液态
    const liquid = defaultAppearance()
    updateGlassStyle(liquid.glass, 'global', 'material', 'liquid')
    updateGlassStyle(liquid.glass, 'rail', 'material', undefined)
    setGlassRegionCustom(liquid.glass, 'rail', false)
    expect(resolveGlassStyle(liquid.glass, 'rail').material).toBe('liquid')
    applyGlassPreset(liquid, heavy)
    expect(resolveGlassStyle(liquid.glass, 'rail').material).toBe('liquid')
    // 反过来：全局磨砂，导航栏选过液态又关掉独立样式，换预设后仍是磨砂
    const frost = defaultAppearance()
    updateGlassStyle(frost.glass, 'rail', 'material', 'liquid')
    setGlassRegionCustom(frost.glass, 'rail', false)
    applyGlassPreset(frost, heavy)
    expect(resolveGlassStyle(frost.glass, 'rail').material).toBeUndefined()
  })
})
