/*
 * 液态玻璃的折射（wallpaper.css 里 backdrop-filter 的 url(#ss-liquid-glass)）：靠近玻璃边缘的一圈像透镜一样把后面的壁纸往外推，
 * 中间不变形（文字后面保持平静）。只有 Chromium 支持在 backdrop-filter 里用 SVG 滤镜。
 * 做法：在元素范围内铺满白色再模糊，边缘得到一圈渐变（和元素大小无关）；对它求梯度（Sobel）得到指向里面的位移，
 * 再用它位移玻璃后面的壁纸，最后轻轻抗锯齿。
 * 这里的参数是 SVG 属性，不能写成 CSS 变量；其它视觉参数（高光、阴影、饱和度）都在 wallpaper.css 的 --liquid-* 里。
 *   边缘那圈的宽度：feGaussianBlur 的 stdDeviation（px，约 3 倍是受影响的宽度）；折射的强度：feDisplacementMap 的 scale
 */
export default function LiquidGlassFilter(): React.JSX.Element {
  return (
    <svg className="liquid-glass-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <filter id="ss-liquid-glass" x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
        <feFlood floodColor="#fff" result="box" />
        <feGaussianBlur in="box" stdDeviation={8} result="ramp" />
        <feColorMatrix in="ramp" type="matrix" values="0 0 0 1 0  0 0 0 1 0  0 0 0 1 0  0 0 0 0 1" result="edge" />
        <feConvolveMatrix in="edge" order={3} kernelMatrix="-1 0 1 -2 0 2 -1 0 1" divisor={1} bias={0.5} preserveAlpha="true" result="dx" />
        <feConvolveMatrix in="edge" order={3} kernelMatrix="-1 -2 -1 0 0 0 1 2 1" divisor={1} bias={0.5} preserveAlpha="true" result="dy" />
        <feColorMatrix in="dx" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0 1" result="mapX" />
        <feColorMatrix in="dy" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1" result="mapY" />
        <feComposite in="mapX" in2="mapY" operator="arithmetic" k2={1} k3={1} result="map" />
        <feDisplacementMap in="SourceGraphic" in2="map" scale={90} xChannelSelector="R" yChannelSelector="G" result="bent" />
        <feGaussianBlur in="bent" stdDeviation={0.6} />
      </filter>
    </svg>
  )
}
