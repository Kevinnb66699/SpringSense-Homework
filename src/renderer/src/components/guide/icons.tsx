// 使用指南用到、ui/icons 里没有的线性图标（同样 24×24 视框、描边继承 currentColor）
import type { IconProps } from '../../ui/icons'

function svg(paths: React.ReactNode, { size = 16, strokeWidth = 1.75, ...rest }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {paths}
    </svg>
  )
}

/** 圆圈里的问号：顶栏的「使用帮助」 */
export const IconHelpCircle = (p: IconProps): React.JSX.Element =>
  svg(
    <>
      <circle cx="12" cy="12" r="9.25" />
      <path d="M9.4 9.2a2.7 2.7 0 0 1 5.2 1c0 1.8-2.6 2.4-2.6 4" />
      <path d="M12 17.2h.01" />
    </>,
    p
  )

export const IconSearch = (p: IconProps): React.JSX.Element =>
  svg(
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>,
    p
  )

/** 指南针：「重新看一遍引导」 */
export const IconCompass = (p: IconProps): React.JSX.Element =>
  svg(
    <>
      <circle cx="12" cy="12" r="9.25" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </>,
    p
  )

/** 书：完整使用指南 */
export const IconBookOpen = (p: IconProps): React.JSX.Element =>
  svg(
    <>
      <path d="M3 5.5c2.8-1.2 5.8-1.2 9 .8v13c-3.2-2-6.2-2-9-.8z" />
      <path d="M21 5.5c-2.8-1.2-5.8-1.2-9 .8v13c3.2-2 6.2-2 9-.8z" />
    </>,
    p
  )
