// 液态玻璃自动变色（issue #43）：量玻璃后面有多亮，决定这块玻璃用浅色还是深色的样子（像 macOS 26：后面暗了玻璃变暗、字变白）。
// 主进程截一张窗口的图（缩小过），这里按玻璃的位置算亮度；渲染进程按它和玻璃自己的底色估出后面的壁纸有多亮，再带一点「死区」决定深浅。
// 纯计算，单元测试见 tests/backdrop.test.ts。

/** 一块玻璃在窗口里的位置（CSS 像素） */
export interface BackdropRect {
  x: number
  y: number
  width: number
  height: number
}

/** 缩小过的窗口截图：width × height 个像素，BGRA（Electron 的 NativeImage.toBitmap） */
export interface BackdropBitmap {
  width: number
  height: number
  data: Uint8Array
}

/** 只量玻璃边上往里 3–10 像素的那一圈：一般是留白，没有字和输入框，量到的是玻璃 + 后面的壁纸 */
export const RING_INNER = 3
export const RING_OUTER = 10

/**
 * 这块玻璃边上那一圈的亮度（0–1，sRGB 的亮度，取中位数，零星的字和图标不影响）。
 * scale = 截图像素 / CSS 像素。玻璃太小、不在图里时返回 null
 */
export function ringLuma(bitmap: BackdropBitmap, scale: number, rect: BackdropRect): number | null {
  const values: number[] = []
  const x0 = Math.max(0, Math.floor(rect.x * scale)), y0 = Math.max(0, Math.floor(rect.y * scale))
  const x1 = Math.min(bitmap.width, Math.ceil((rect.x + rect.width) * scale)), y1 = Math.min(bitmap.height, Math.ceil((rect.y + rect.height) * scale))
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      // 这个像素中心离玻璃最近的边多远（CSS 像素）
      const cx = (x + 0.5) / scale, cy = (y + 0.5) / scale
      const d = Math.min(cx - rect.x, rect.x + rect.width - cx, cy - rect.y, rect.y + rect.height - cy)
      if (d < RING_INNER || d > RING_OUTER) continue
      const i = (y * bitmap.width + x) * 4
      const b = bitmap.data[i], g = bitmap.data[i + 1], r = bitmap.data[i + 2]
      values.push((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255)
    }
  if (values.length < 4) return null
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length / 2)]
}

/**
 * 量到的是「玻璃底色 + 后面的壁纸」混在一起的亮度：按底色（亮度 tintLuma、不透明度 alpha）倒推后面的壁纸有多亮（0–1）。
 * 底色差不多不透明时就当作量到的
 */
export function backdropLuma(measured: number, tintLuma: number, alpha: number): number {
  if (alpha >= 0.95) return measured
  return Math.min(1, Math.max(0, (measured - alpha * tintLuma) / (1 - alpha)))
}

/** 后面暗于这个就变深色、亮于那个就变浅色；中间不变（不会来回闪） */
export const TONE_DARK_BELOW = 0.4
export const TONE_LIGHT_ABOVE = 0.52

export type GlassTone = 'light' | 'dark'

/** 按后面壁纸的亮度定深浅；在死区里保持现在的 */
export function nextTone(backdrop: number, current: GlassTone): GlassTone {
  if (backdrop < TONE_DARK_BELOW) return 'dark'
  if (backdrop > TONE_LIGHT_ABOVE) return 'light'
  return current
}

/** CSS 的颜色（rgb() / rgba()，逗号或空格分隔）→ [亮度 0–1, 不透明度 0–1]；认不出返回 null */
export function cssColorLuma(color: string): [number, number] | null {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(color.trim())
  if (!m) return null
  const [r, g, b] = [m[1], m[2], m[3]].map(Number)
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
  return [(0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, a]
}
