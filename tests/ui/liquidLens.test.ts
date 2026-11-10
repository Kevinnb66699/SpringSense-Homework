// 液态玻璃（「常规」）：透镜位移图的算法、滤镜的内容，和液态用的底色、模糊
import { describe, expect, it } from 'vitest'
import { LENS, LENS_FRINGE, LENS_MAP_MAX, lensFilterMarkup, lensKey, lensMap, lensMapSize, lensSize, lensVector } from '../../src/renderer/src/components/wallpaper/liquidLens'
import { glassBackground, LIQUID_HOVER_DEEPEN, liquidBackground, liquidBlur } from '../../src/renderer/src/theme/glass'
import { defaultAppearance } from '../../src/shared/wallpaper'

const len = ([x, y]: [number, number]): number => Math.hypot(x, y)

describe('透镜：边上往里折，往里渐渐不弯，中间是平的', () => {
  const W = 400, H = 200, R = 14

  it('中间、离边超过一圈宽的地方不动', () => {
    expect(lensVector(W / 2, H / 2, W, H, R)).toEqual([0, 0])
    expect(len(lensVector(LENS.band + 1, H / 2, W, H, R))).toBe(0)
  })

  it('最边上挪得最多（接近 strength），方向朝里；往里越来越少', () => {
    const left = lensVector(0.5, H / 2, W, H, R)
    expect(left[0]).toBeGreaterThan(LENS.strength * 0.8)
    expect(left[1]).toBeCloseTo(0)
    const right = lensVector(W - 0.5, H / 2, W, H, R)
    expect(right[0]).toBeLessThan(-LENS.strength * 0.8)
    const top = lensVector(W / 2, 0.5, W, H, R)
    expect(top[1]).toBeGreaterThan(LENS.strength * 0.8)
    const bottom = lensVector(W / 2, H - 0.5, W, H, R)
    expect(bottom[1]).toBeLessThan(-LENS.strength * 0.8)
    let last = Infinity
    for (let x = 0.5; x < LENS.band; x += 2) {
      const m = len(lensVector(x, H / 2, W, H, R))
      expect(m).toBeLessThanOrEqual(last)
      last = m
    }
  })

  it('圆角那里沿着圆弧的法线往里（斜着）；圆角外面切掉的那一小块不动', () => {
    expect(lensVector(3, 3, W, H, R)).toEqual([0, 0])
    const [dx, dy] = lensVector(5, 5, W, H, R)
    expect(dx).toBeGreaterThan(0)
    expect(dy).toBeGreaterThan(0)
    expect(Math.abs(dx - dy)).toBeLessThan(0.01)
  })

  it('矮的玻璃（顶栏）：一圈的宽度按短边的 45% 算，中间还是平的', () => {
    const h = 40
    expect(len(lensVector(W / 2, h / 2, W, h, 14))).toBe(0)
    expect(len(lensVector(W / 2, 0.45 * h + 0.5, W, h, 14))).toBe(0)
    expect(lensVector(W / 2, 0.5, W, h, 14)[1]).toBeGreaterThan(0)
  })

  it('圆角很小（直角）时角上沿 45° 那条线两边方向不会突然转 90°（没有斜的接缝）', () => {
    for (const r of [0, 4]) {
      const a = lensVector(10, 10.4, W, H, r), b = lensVector(10.4, 10, W, H, r)
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1)
      // 离边一样近：直边上只朝一个方向
      const edge = lensVector(W / 2, 10, W, H, r)
      expect(edge[0]).toBeCloseTo(0)
      expect(edge[1]).toBeGreaterThan(0)
    }
  })

  it('位移图：小玻璃一像素对一像素，四个字节；中间 128 不动，边上往里（左边 R 大、上边 G 大）', () => {
    const w = 60, h = 40
    const { width, height, data: map } = lensMap(w, h, 8)
    expect([width, height]).toEqual([w, h])
    expect(map.length).toBe(w * h * 4)
    const at = (x: number, y: number): number[] => Array.from(map.slice((y * w + x) * 4, (y * w + x) * 4 + 4))
    expect(at(30, 20)).toEqual([128, 128, 128, 255])
    expect(at(0, 20)[0]).toBeGreaterThan(200)
    expect(at(30, 0)[1]).toBeGreaterThan(200)
    expect(at(w - 1, 20)[0]).toBeLessThan(55)
  })

  it('大玻璃的位移图按最长边 LENS_MAP_MAX 缩小（滤镜里拉伸回去），比例不变；中间照样是 128', () => {
    expect(lensMapSize(1280, 600)).toEqual([LENS_MAP_MAX, 300])
    expect(lensMapSize(72, 780)).toEqual([59, LENS_MAP_MAX])
    expect(lensMapSize(300, 56)).toEqual([300, 56])
    const big = lensMap(1280, 600, 14)
    expect([big.width, big.height]).toEqual([LENS_MAP_MAX, 300])
    const mid = ((150 * LENS_MAP_MAX + 320) * 4)
    expect([big.data[mid], big.data[mid + 1]]).toEqual([128, 128])
  })

  it('滤镜：同样的大小（半像素一档）和圆角共用一个 id；三层位移（红绿蓝力度略有不同）再合起来', () => {
    expect(lensKey(300.4, 56, 14)).toBe('ss-lens-300_5x56r14')
    expect(lensKey(300.1, 56, 14)).toBe('ss-lens-300x56r14')
    expect(lensKey(300.4, 56, 14)).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(lensSize(300.4, 55.9)).toEqual([300.5, 56])
    const markup = lensFilterMarkup('data:image/png;base64,AAAA', 300, 56)
    const scales = [...markup.matchAll(/feDisplacementMap[^>]*scale="([\d.]+)"/g)].map((m) => Number(m[1]))
    expect(scales).toEqual([2 * LENS.strength * (1 + LENS_FRINGE), 2 * LENS.strength, 2 * LENS.strength * (1 - LENS_FRINGE)].map((v) => Number(v.toFixed(2))))
    expect(markup).toContain('href="data:image/png;base64,AAAA"')
    expect(markup.match(/<feComposite/g)).toHaveLength(2)
  })
})

describe('液态的底色和模糊：比磨砂清透得多，滑块照样起作用', () => {
  const glass = defaultAppearance().glass.global

  it('默认（55% / 保真 100%）：浅色约 24%、深色约 40%，都比磨砂的淡', () => {
    const alpha = (rgba: string): number => Number(rgba.match(/, ([\d.]+)\)$/)![1])
    expect(alpha(liquidBackground(glass, false))).toBeCloseTo(0.241, 2)
    expect(alpha(liquidBackground(glass, true))).toBeCloseTo(0.396, 2)
    expect(alpha(liquidBackground(glass, false))).toBeLessThan(alpha(glassBackground(glass, false)))
    expect(alpha(liquidBackground(glass, true))).toBeLessThan(alpha(glassBackground(glass, true)))
    // 不透明度调高更不透明；保真、不透明度都是 0 时完全透明
    expect(alpha(liquidBackground({ ...glass, opacity: 100 }, false))).toBeGreaterThan(alpha(liquidBackground(glass, false)))
    expect(alpha(liquidBackground({ ...glass, opacity: 0, fidelity: 0 }, false))).toBe(0)
  })

  it('鼠标停在导航栏上时加深：默认浅色约 24% → 58%、深色约 40% → 67%；本来就不透明的不变', () => {
    const alpha = (rgba: string): number => Number(rgba.match(/, ([\d.]+)\)$/)![1])
    expect(alpha(liquidBackground(glass, false, LIQUID_HOVER_DEEPEN))).toBeCloseTo(0.241 + 0.45 * (1 - 0.241), 2)
    expect(alpha(liquidBackground(glass, true, LIQUID_HOVER_DEEPEN))).toBeCloseTo(0.396 + 0.45 * (1 - 0.396), 2)
    expect(liquidBackground(glass, false, LIQUID_HOVER_DEEPEN).replace(/[\d.]+\)$/, '')).toBe(liquidBackground(glass, false).replace(/[\d.]+\)$/, ''))
    expect(alpha(liquidBackground({ ...glass, opacity: 100, fidelity: 100, color: '#20232b' }, false, 1))).toBe(1)
  })

  it('模糊用「背景模糊」的 35%', () => {
    expect(liquidBlur(glass)).toBeCloseTo(2.1)
    expect(liquidBlur({ ...glass, blur: 0 })).toBe(0)
    expect(liquidBlur({ ...glass, blur: 12 })).toBeCloseTo(4.2)
  })
})
