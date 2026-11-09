// 液态玻璃（「常规」，仿 macOS 26 的 Liquid Glass）的透镜：每块玻璃按自己的大小和圆角算一张位移图——
// 边上弯得厉害、往里渐渐不弯、中间是平的（文字后面不变形），再由 SVG 滤镜按它去取玻璃后面的壁纸（见 hooks/useLiquidLens）。
// 这里只有纯计算，单元测试见 tests/ui/liquidLens.test.ts。

/** 透镜的参数：band = 边上弯的那一圈有多宽（px，太小的玻璃按短边的 45% 算），strength = 最边上取的位置往里挪多少（px） */
export interface LensOptions {
  band: number
  strength: number
}

/** 「常规」的透镜（试过样张，用户选的） */
export const LENS: LensOptions = { band: 26, strength: 22 }
/** 红绿蓝三层错开的比例（边上一点点色散） */
export const LENS_FRINGE = 0.07
/** 位移图最长的一边最多这么多像素（位移图很平滑，滤镜里拉伸到玻璃的大小；大卡片不用一像素一像素地算） */
export const LENS_MAP_MAX = 640

/** 圆角矩形里 (px, py)（相对中心）朝外的法线：在 radius 的圆角里沿圆弧，别处垂直于最近的边 */
function outward(px: number, py: number, w: number, h: number, radius: number): [number, number] {
  const qx = Math.abs(px) - (w / 2 - radius), qy = Math.abs(py) - (h / 2 - radius)
  if (qx > 0 && qy > 0) {
    const l = Math.hypot(qx, qy)
    return [(Math.sign(px) * qx) / l, (Math.sign(py) * qy) / l]
  }
  return qx > qy ? [Math.sign(px) || 1, 0] : [0, Math.sign(py) || 1]
}

/**
 * 玻璃里 (x, y) 这一点（左上角为原点，px）该去取哪里的壁纸：返回往里挪的位移 [dx, dy]（px）。
 * w、h 是玻璃的大小，r 是圆角半径。离边超过 band 的地方、圆角外面切掉的那一小块是 [0, 0]
 */
export function lensVector(x: number, y: number, w: number, h: number, r: number, o: LensOptions = LENS): [number, number] {
  const half = Math.min(w, h) / 2
  const radius = Math.max(0, Math.min(r, half))
  const band = Math.min(o.band, Math.min(w, h) * 0.45)
  if (band <= 0) return [0, 0]
  const px = x - w / 2, py = y - h / 2
  // 到真正的边（圆角是 radius）的距离
  const qx = Math.abs(px) - (w / 2 - radius), qy = Math.abs(py) - (h / 2 - radius)
  const d = qx > 0 && qy > 0 ? Math.hypot(qx, qy) - radius : Math.max(qx, qy) - radius
  const e = -d
  if (e < 0 || e >= band) return [0, 0]
  // 方向按圆角至少 band 的圆角矩形算：圆角很小（直角）时，角上沿 45° 那条线方向不会突然转 90°（不会有斜的接缝）
  const [nx, ny] = outward(px, py, w, h, Math.min(Math.max(radius, band), half))
  // 圆弧形的透镜：最边上挪 strength，往里很快变小
  const t = 1 - e / band
  const m = o.strength * (1 - Math.sqrt(1 - t * t))
  return [-nx * m, -ny * m]
}

/** 位移图的大小（像素）：玻璃的大小按 LENS_MAP_MAX 缩小，至少 1 像素 */
export function lensMapSize(w: number, h: number): [number, number] {
  const s = Math.min(1, LENS_MAP_MAX / Math.max(w, h, 1))
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]
}

/**
 * 整块玻璃的位移图（RGBA，大小见 lensMapSize）：R、G 是 x、y 方向的位移（128 = 不动，0 / 255 = 往负 / 正方向挪 strength），B 不用。
 * 交给 feDisplacementMap 时 scale = 2 × strength，feImage 拉伸到玻璃的大小
 */
export function lensMap(w: number, h: number, r: number, o: LensOptions = LENS): { width: number; height: number; data: Uint8ClampedArray } {
  const [mw, mh] = lensMapSize(w, h)
  const data = new Uint8ClampedArray(mw * mh * 4)
  const k = 127.5 / o.strength
  for (let y = 0; y < mh; y++)
    for (let x = 0; x < mw; x++) {
      // 位移图的这个像素对应玻璃上的哪一点（像素中心）
      const [dx, dy] = lensVector(((x + 0.5) * w) / mw, ((y + 0.5) * h) / mh, w, h, r, o)
      const i = (y * mw + x) * 4
      data[i] = Math.round(127.5 + dx * k)
      data[i + 1] = Math.round(127.5 + dy * k)
      data[i + 2] = 128
      data[i + 3] = 255
    }
  return { width: mw, height: mh, data }
}

/** 半像素一档（小数大小的卡片也对得上，不会多出一条没滤镜的边） */
const half = (v: number): number => Math.round(v * 2) / 2

/** 一种大小和圆角对应一个滤镜（id 里只有数字、字母、- 和 _，可以直接写进 url(#…)）；大小按半像素取整 */
export function lensKey(w: number, h: number, r: number): string {
  const n = (v: number): string => String(half(v)).replace('.', '_')
  return `ss-lens-${n(w)}x${n(h)}r${Math.round(r)}`
}

/** 滤镜区域用的大小（和 lensKey 一样按半像素取整） */
export function lensSize(w: number, h: number): [number, number] {
  return [half(w), half(h)]
}

/**
 * 透镜滤镜的内容（放在 <filter> 里，滤镜区域 = 玻璃本身，userSpaceOnUse）：按位移图去取后面的壁纸，红绿蓝三层用略有不同的力度
 * （边上一点色散），再合起来。模糊、饱和度、亮度在 CSS 的 backdrop-filter 里接在后面（先弯再模糊，弯的才看得见）
 */
export function lensFilterMarkup(mapUrl: string, w: number, h: number, o: LensOptions = LENS, fringe = LENS_FRINGE): string {
  const scale = (k: number): string => (2 * o.strength * k).toFixed(2)
  const channel = (c: 0 | 1 | 2): string => {
    const rows = [0, 1, 2].map((i) => (i === c ? [0, 1, 2].map((j) => (j === c ? 1 : 0)).concat(0, 0) : [0, 0, 0, 0, 0]).join(' '))
    return `${rows.join('  ')}  0 0 0 1 0`
  }
  return [
    `<feImage href="${mapUrl}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>`,
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale(1 + fringe)}" xChannelSelector="R" yChannelSelector="G" result="dr"/>`,
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale(1)}" xChannelSelector="R" yChannelSelector="G" result="dg"/>`,
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${scale(1 - fringe)}" xChannelSelector="R" yChannelSelector="G" result="db"/>`,
    `<feColorMatrix in="dr" type="matrix" values="${channel(0)}" result="r"/>`,
    `<feColorMatrix in="dg" type="matrix" values="${channel(1)}" result="g"/>`,
    `<feColorMatrix in="db" type="matrix" values="${channel(2)}" result="b"/>`,
    `<feComposite in="r" in2="g" operator="arithmetic" k2="1" k3="1" result="rg"/>`,
    `<feComposite in="rg" in2="b" operator="arithmetic" k2="1" k3="1"/>`
  ].join('')
}
