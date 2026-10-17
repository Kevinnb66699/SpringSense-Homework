// 看板用到、ui/icons 里没有的线性图标（同样 24×24 视框、描边继承 currentColor）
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

export const IconFilter = (p: IconProps): React.JSX.Element => svg(<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />, p)

export const IconPlus = (p: IconProps): React.JSX.Element =>
  svg(
    <>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </>,
    p
  )

export const IconInbox = (p: IconProps): React.JSX.Element =>
  svg(
    <>
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </>,
    p
  )
