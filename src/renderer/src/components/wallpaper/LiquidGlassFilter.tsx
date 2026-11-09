import { useRef } from 'react'
import { useLiquidLens } from '../../hooks/useLiquidLens'

/*
 * 液态玻璃（「常规」，仿 macOS 26）的透镜滤镜放在这里：每块选了液态的玻璃按自己的大小和圆角一个滤镜（hooks/useLiquidLens 做，
 * 位移图的算法在 liquidLens.ts），wallpaper.css 的 backdrop-filter 通过元素上的 --liquid-lens 引用。
 * 只有 Chromium 支持在 backdrop-filter 里用 SVG 滤镜。高光、底色、模糊、饱和度在 wallpaper.css 的 --liquid-* 和 --glass-*-liquid-* 里
 */
export default function LiquidGlassFilter(): React.JSX.Element {
  const defs = useRef<SVGSVGElement>(null)
  useLiquidLens(defs)
  return <svg ref={defs} className="liquid-glass-defs" width="0" height="0" aria-hidden="true" focusable="false" />
}
