import { useCustomCssStyle } from '../../hooks/useCustomCssStyle'

/** 把自定义 CSS 放到页面上（外观壁纸 → 自定义 CSS）；自己不显示什么 */
export default function CustomCssHost(): null {
  useCustomCssStyle()
  return null
}
