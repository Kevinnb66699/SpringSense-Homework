// 液态玻璃自动变色（issue #43）：量玻璃边上那一圈的亮度、倒推后面的壁纸、带死区定深浅
import { describe, expect, it } from 'vitest'
import { backdropLuma, cssColorLuma, nextTone, RING_OUTER, ringLuma, TONE_DARK_BELOW, TONE_LIGHT_ABOVE } from '../src/shared/backdrop'

/** w × h 的截图（BGRA），每个像素的灰度由 f 给 */
function bitmap(w: number, h: number, f: (x: number, y: number) => number): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = f(x, y)
      data.set([v, v, v, 255], (y * w + x) * 4)
    }
  return { width: w, height: h, data }
}

describe('量亮度：只量玻璃边上往里 3–10 像素那一圈，取中位数', () => {
  it('整块一样亮时就是那个亮度；中间的字（很暗）不影响', () => {
    // 100 × 60 的玻璃在 (20, 20)；中间 30 像素见方是黑的「字」
    const bmp = bitmap(200, 120, (x, y) => (x > 50 && x < 90 && y > 30 && y < 70 ? 0 : 204))
    expect(ringLuma(bmp, 1, { x: 20, y: 20, width: 100, height: 60 })).toBeCloseTo(0.8, 2)
  })

  it('截图缩小过：按 scale 换算位置；玻璃外面的不算', () => {
    // 截图是 CSS 的一半大小；玻璃里面 102、外面 255
    const bmp = bitmap(100, 60, (x, y) => (x >= 10 && x < 60 && y >= 10 && y < 40 ? 102 : 255))
    expect(ringLuma(bmp, 0.5, { x: 20, y: 20, width: 100, height: 60 })).toBeCloseTo(0.4, 2)
  })

  it('太小、不在截图里：null', () => {
    const bmp = bitmap(50, 50, () => 128)
    expect(ringLuma(bmp, 1, { x: 0, y: 0, width: 4, height: 4 })).toBeNull()
    expect(ringLuma(bmp, 1, { x: 200, y: 200, width: 100, height: 100 })).toBeNull()
    expect(RING_OUTER).toBeGreaterThan(3)
  })

  it('BGRA：按 R、G、B 的权重算（不是把 B 当 R）', () => {
    const data = new Uint8Array(40 * 40 * 4)
    for (let i = 0; i < data.length; i += 4) data.set([255, 0, 0, 255], i) // 纯蓝
    expect(ringLuma({ width: 40, height: 40, data }, 1, { x: 0, y: 0, width: 40, height: 40 })).toBeCloseTo(0.0722, 3)
  })
})

describe('倒推后面的壁纸、带死区定深浅', () => {
  it('按玻璃底色倒推：24% 的浅色底色下量到 0.3 → 后面其实约 0.08', () => {
    expect(backdropLuma(0.3, 0.91, 0.24)).toBeCloseTo((0.3 - 0.24 * 0.91) / 0.76, 5)
    expect(backdropLuma(0.5, 0.2, 0.97)).toBe(0.5)
    expect(backdropLuma(0.05, 0.9, 0.5)).toBe(0)
  })

  it('暗于下限变深、亮于上限变浅，中间保持现在的（不来回闪）', () => {
    expect(nextTone(TONE_DARK_BELOW - 0.01, 'light')).toBe('dark')
    expect(nextTone(TONE_LIGHT_ABOVE + 0.01, 'dark')).toBe('light')
    const mid = (TONE_DARK_BELOW + TONE_LIGHT_ABOVE) / 2
    expect(nextTone(mid, 'light')).toBe('light')
    expect(nextTone(mid, 'dark')).toBe('dark')
  })

  it('CSS 颜色：rgb / rgba / 空格写法 / 百分比透明度；认不出 null', () => {
    const white = cssColorLuma('rgb(255, 255, 255)')!
    expect(white[0]).toBeCloseTo(1, 6)
    expect(white[1]).toBe(1)
    expect(cssColorLuma('rgba(0, 0, 0, 0.24)')).toEqual([0, 0.24])
    expect(cssColorLuma('rgb(0 0 0 / 40%)')).toEqual([0, 0.4])
    expect(cssColorLuma('transparent')).toBeNull()
  })
})
