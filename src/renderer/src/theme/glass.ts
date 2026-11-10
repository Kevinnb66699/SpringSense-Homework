// Adapted from dsh-wallpaper-engine effects.js (MIT; third-party/).
import type { GlassStyle } from '@shared/wallpaper'

/** Original dsh tint clamp, including its fidelity interpolation. */
export function glassTint(hex: string, dark: boolean, fidelity: number): string {
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  const linear = (v: number): number => { const c = v / 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 }
  const luminance = (c: number[]): number => .2126 * linear(c[0]) + .7152 * linear(c[1]) + .0722 * linear(c[2])
  const floor = dark ? .59 : .45, minAlpha = floor + .1 * (dark ? .4 : 1) * (1 - floor)
  const passes = (c: number[]): boolean => {
    const composite = c.map(v => v * minAlpha + (dark ? 255 : 0) * (1 - minAlpha))
    return (dark ? 1.05 / (luminance(composite) + .05) : (luminance(composite) + .05) / .05) >= 4.6
  }
  let clamped = rgb
  if (!passes(rgb)) {
    let lo = 0, hi = 1
    const target = dark ? 0 : 255
    for (let i = 0; i < 12; i++) {
      const t = (lo + hi) / 2
      if (passes(rgb.map(v => v * (1 - t) + target * t))) hi = t
      else lo = t
    }
    clamped = rgb.map(v => v * (1 - hi) + target * hi)
  }
  const f = Math.min(1, Math.max(0, fidelity / 100))
  return '#' + clamped.map((v, i) => Math.round(v * f + rgb[i] * (1 - f)).toString(16).padStart(2, '0')).join('')
}
export function glassBackground(glass: GlassStyle, dark: boolean): string {
  const fidelity = glass.fidelity ?? 100
  const tint = glassTint(glass.color, dark, fidelity)
  const floor = (dark ? .59 : .45) * fidelity / 100
  const frost = glass.opacity / 100 * (fidelity ? (dark ? .4 : 1) : 1)
  const alpha = Math.min(1, Math.max(0, floor + frost * (1 - floor)))
  return `rgba(${[1, 3, 5].map(i => parseInt(tint.slice(i, i + 2), 16)).join(', ')}, ${alpha.toFixed(4)})`
}

/**
 * 液态玻璃（「常规」，仿 macOS 26）的底色：同一个颜色，但清透得多——透过去看得见被透镜弯过的壁纸。
 * 「不透明度」「可读性保真」照样起作用，只是范围小（默认的 55% / 100% 时浅色约 24%、深色约 40%）。
 * deepen：再加深多少（0–1，把剩下的透明的部分盖掉这么多；鼠标停在导航栏上时用，见 LIQUID_HOVER_DEEPEN）
 */
export function liquidBackground(glass: GlassStyle, dark: boolean, deepen = 0): string {
  const fidelity = glass.fidelity ?? 100
  const tint = glassTint(glass.color, dark, fidelity)
  const floor = (dark ? .30 : .12) * fidelity / 100
  const frost = glass.opacity / 100 * .25
  const base = Math.min(1, Math.max(0, floor + frost * (1 - floor)))
  const alpha = Math.min(1, base + Math.min(1, Math.max(0, deepen)) * (1 - base))
  return `rgba(${[1, 3, 5].map(i => parseInt(tint.slice(i, i + 2), 16)).join(', ')}, ${alpha.toFixed(4)})`
}

/** 鼠标停在液态的导航栏上时底色加深多少（issue #43 的补充：默认时浅色约 24% → 58%、深色约 40% → 67%） */
export const LIQUID_HOVER_DEEPEN = .45

/** 液态玻璃的模糊：在透镜后面（先弯再模糊），只用「背景模糊」的 35%（默认 6px 时约 2px），弯过的壁纸才看得清 */
export function liquidBlur(glass: GlassStyle): number {
  return Math.round(glass.blur * .35 * 100) / 100
}

