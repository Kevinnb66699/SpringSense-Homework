import { describe, expect, it, vi } from 'vitest'
import { palettes } from '../../src/shared/appearancePresets'
import { defaultAppearance } from '../../src/shared/wallpaper'
import { darkTheme, lightTheme } from '../../src/renderer/src/theme'
import { customTheme } from '../../src/renderer/src/theme/customTheme'
import { onAccent } from '../../src/renderer/src/theme/accent'
import { drawClicks, drawTrail, pointerSettings } from '../../src/renderer/src/components/wallpaper/pointerDrawing'

function drawing() {
  const commands = { beginPath: vi.fn(), arc: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), fill: vi.fn() }
  return { commands, g: commands as unknown as CanvasRenderingContext2D }
}
const click = { x: 120, y: 80, t0: 0, seed: 1, hue: 24 }

describe('强调色及成套主题', () => {
  it.each([false, true])('强调色覆盖全局、交互状态及组件固定颜色（深色：%s）', dark => {
    const original = JSON.stringify(dark ? darkTheme : lightTheme)
    const theme = customTheme(dark, '#ea76cb', 'default')
    expect(theme.token).toMatchObject({ colorPrimary: '#ea76cb', colorInfo: '#ea76cb', colorLink: '#ea76cb' })
    expect(theme.components?.Input?.activeBorderColor).toBe('#ea76cb')
    expect(theme.components?.Select?.activeBorderColor).toBe('#ea76cb')
    expect(theme.components?.Tabs?.inkBarColor).toBe('#ea76cb')
    expect(theme.components?.Menu?.itemSelectedColor).toBe('#ea76cb')
    expect(theme.components?.Input?.activeShadow).toContain('234, 118, 203')
    expect(theme.token?.colorPrimaryHover).not.toBe((dark ? darkTheme : lightTheme).token?.colorPrimaryHover)
    expect(theme.components?.Select?.optionSelectedBg).toBe(theme.token?.controlItemBgActive)
    expect(JSON.stringify(dark ? darkTheme : lightTheme)).toBe(original)
    if (dark) expect(theme.algorithm).toBe(darkTheme.algorithm)
  })
  it('主题底色及自定义正文颜色同时传入组件', () => {
    const c = palettes.mocha.colors
    const theme = customTheme(true, c.blue, 'mocha', '#fafafa', '#cccccc')
    expect(theme.token).toMatchObject({ colorBgContainer: c.base, colorText: '#fafafa', colorTextSecondary: '#cccccc' })
    expect(theme.components?.Button?.defaultColor).toBe('#fafafa')
    expect(theme.components?.Form?.labelColor).toBe('#cccccc')
    // 只有主色按钮上的字跟着强调色换；全局的 colorTextLightSolid 还用在危险按钮、标签等别的底色上，保持原样
    expect(theme.components?.Button?.primaryColor).toBe(onAccent(c.blue))
    expect(theme.components?.DatePicker?.colorTextLightSolid).toBe(onAccent(c.blue))
    expect(theme.token?.colorTextLightSolid).toBe(darkTheme.token?.colorTextLightSolid)
  })
  it('浅色及深色强调色自动选择可读的按钮文字', () => {
    expect(onAccent('#ffffff')).toBe('#111111')
    expect(onAccent('#000000')).toBe('#ffffff')
  })
})

describe('dsh 鼠标特效绘制', () => {
  it('轻柔涟漪始终只有单圈，无白闪或高斯模糊，520ms 后消失', () => {
    const st = pointerSettings({ ...defaultAppearance().effects, click: 'ripple' }, '#123456')
    const early = drawing(), middle = drawing(), expired = drawing()
    drawClicks(early.g, 90, st, [click]); drawClicks(middle.g, 270, st, [click]); drawClicks(expired.g, 520, st, [click])
    expect(early.commands.arc).toHaveBeenCalledTimes(1)
    expect(middle.commands.arc).toHaveBeenCalledTimes(1)
    expect(middle.commands.arc.mock.calls[0][2]).toBeGreaterThan(early.commands.arc.mock.calls[0][2])
    expect(middle.commands.fill).not.toHaveBeenCalled()
    expect(middle.g.shadowBlur).toBe(0)
    expect(expired.commands.stroke).not.toHaveBeenCalled()
  })
  it('12 道星火保留各自路径并合并描边，保留中心白闪及组合涟漪', () => {
    const st = pointerSettings({ ...defaultAppearance().effects, click: 'both' }, '#123456')
    const { g, commands } = drawing()
    drawClicks(g, 270, st, [click])
    expect(commands.lineTo).toHaveBeenCalledTimes(12)
    expect(commands.stroke).toHaveBeenCalledTimes(3)
    expect(commands.fill).toHaveBeenCalledTimes(1)
    expect(g.fillStyle).toBe('#ffffff')
    expect(new Set(commands.lineTo.mock.calls.map(call => JSON.stringify(call))).size).toBe(12)
  })
  it('长彗尾保留八档渐隐与全部采样线段', () => {
    const st = pointerSettings({ ...defaultAppearance().effects, trail: 'comet', trailLength: 800 }, '#123456')
    const points = Array.from({ length: 9 }, (_, i) => ({ x: i * 12, y: 80, t: 150 + i * 100, hue: i * 24 }))
    const { g, commands } = drawing()
    drawTrail(g, 1000, st, points)
    expect(commands.stroke).toHaveBeenCalledTimes(8)
    expect(commands.lineTo).toHaveBeenCalledTimes(8)
  })
  it('星尘按原始间距取样，过期点不再绘制', () => {
    const st = pointerSettings({ ...defaultAppearance().effects, trail: 'dust', trailLength: 800 }, '#123456')
    const { g, commands } = drawing()
    drawTrail(g, 1000, st, [
      { x: 0, y: 0, t: 100, hue: 0 }, { x: 12, y: 0, t: 100, hue: 24 },
      { x: 24, y: 0, t: 900, hue: 48 }, { x: 26, y: 0, t: 950, hue: 72 }
    ])
    expect(commands.arc).toHaveBeenCalledTimes(1)
    expect(commands.arc.mock.calls[0].slice(0, 2)).toEqual([24, 0])
  })
})
