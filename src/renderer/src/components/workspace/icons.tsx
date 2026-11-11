// 工作区专用的线性图标（Lucide 风格，与 ui/icons 同一画法）
import type { IconProps } from '../../ui/icons'

function make(paths: React.ReactNode, defaultStroke = 1.75) {
  return function Icon({ size = 16, strokeWidth = defaultStroke, ...rest }: IconProps): React.JSX.Element {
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
}

export const IconChevronLeft = make(<path d="m15 18-6-6 6-6" />, 2)

export const IconFilePlus = make(
  <>
    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
    <path d="M9 15h6" />
    <path d="M12 18v-6" />
  </>
)

export const IconFolderPlus = make(
  <>
    <path d="M12 10v6" />
    <path d="M9 13h6" />
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
  </>
)

export const IconPanelLeftClose = make(
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M9 3v18" />
    <path d="m16 15-3-3 3-3" />
  </>
)

export const IconPanelLeftOpen = make(
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M9 3v18" />
    <path d="m14 9 3 3-3 3" />
  </>
)

export const IconPanelRightClose = make(
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M15 3v18" />
    <path d="m8 9 3 3-3 3" />
  </>
)

export const IconPanelRightOpen = make(
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M15 3v18" />
    <path d="m10 15-3-3 3-3" />
  </>
)

/** 编辑区分成左右两栏 */
export const IconColumns = make(
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M12 3v18" />
  </>
)

export const IconHeading = make(
  <>
    <path d="M6 12h12" />
    <path d="M6 20V4" />
    <path d="M18 20V4" />
  </>
)

export const IconBold = make(<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" />, 2)

export const IconList = make(
  <>
    <path d="M3 12h.01" />
    <path d="M3 18h.01" />
    <path d="M3 6h.01" />
    <path d="M8 12h13" />
    <path d="M8 18h13" />
    <path d="M8 6h13" />
  </>
)

export const IconSigma = make(
  <path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2" />
)

export const IconImagePlus = make(
  <>
    <path d="M16 5h6" />
    <path d="M19 2v6" />
    <path d="M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5" />
    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    <circle cx="9" cy="9" r="2" />
  </>
)

export const IconHistory = make(
  <>
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l4 2" />
  </>
)

export const IconTrash = make(
  <>
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
  </>
)

export const IconMinus = make(<path d="M5 12h14" />, 2)

export const IconPlus = make(
  <>
    <path d="M5 12h14" />
    <path d="M12 5v14" />
  </>,
  2
)

export const IconBookOpen = make(
  <>
    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
  </>
)

export const IconInfo = make(
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4" />
    <path d="M12 8h.01" />
  </>
)

export const IconCode = make(
  <>
    <path d="m16 18 6-6-6-6" />
    <path d="m8 6-6 6 6 6" />
  </>
)

export const IconFileEmpty = make(
  <>
    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
  </>,
  1.5
)

/** 终端（Lucide terminal-square） */
export const IconTerminal = make(
  <>
    <path d="m7 11 2-2-2-2" />
    <path d="M11 13h4" />
    <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
  </>
)

/** 结束（方块） */
export const IconStopSquare = make(<rect width="12" height="12" x="6" y="6" rx="1.5" />)

/** 上一个、下一个（Lucide arrow-up / arrow-down），查找栏用 */
export const IconArrowUp = make(
  <>
    <path d="m5 12 7-7 7 7" />
    <path d="M12 19V5" />
  </>,
  2
)
export const IconArrowDown = make(
  <>
    <path d="M12 5v14" />
    <path d="m19 12-7 7-7-7" />
  </>,
  2
)

/** 表格的行和列（表格工具条、右键菜单）：上方 / 下方插入行、左侧 / 右侧插入列（一行 / 一列格子旁边一个加号） */
export const IconRowAbove = make(
  <>
    <rect width="18" height="9" x="3" y="12" rx="2" />
    <path d="M12 12v9" />
    <path d="M12 2v6" />
    <path d="M9 5h6" />
  </>
)
export const IconRowBelow = make(
  <>
    <rect width="18" height="9" x="3" y="3" rx="2" />
    <path d="M12 3v9" />
    <path d="M12 16v6" />
    <path d="M9 19h6" />
  </>
)
export const IconColLeft = make(
  <>
    <rect width="9" height="18" x="12" y="3" rx="2" />
    <path d="M12 12h9" />
    <path d="M2 12h6" />
    <path d="M5 9v6" />
  </>
)
export const IconColRight = make(
  <>
    <rect width="9" height="18" x="3" y="3" rx="2" />
    <path d="M3 12h9" />
    <path d="M16 12h6" />
    <path d="M19 9v6" />
  </>
)
/** 删除行 / 列（一行 / 一列格子旁边一个叉） */
export const IconRowDelete = make(
  <>
    <rect width="18" height="9" x="3" y="3" rx="2" />
    <path d="M12 3v9" />
    <path d="m9 16 6 6" />
    <path d="m15 16-6 6" />
  </>
)
export const IconColDelete = make(
  <>
    <rect width="9" height="18" x="3" y="3" rx="2" />
    <path d="M3 12h9" />
    <path d="m16 9 6 6" />
    <path d="m22 9-6 6" />
  </>
)
/** 这一列左对齐 / 居中 / 右对齐（Lucide align-left / align-center / align-right） */
export const IconAlignLeft = make(
  <>
    <path d="M21 6H3" />
    <path d="M15 12H3" />
    <path d="M17 18H3" />
  </>
)
export const IconAlignCenter = make(
  <>
    <path d="M21 6H3" />
    <path d="M17 12H7" />
    <path d="M19 18H5" />
  </>
)
export const IconAlignRight = make(
  <>
    <path d="M21 6H3" />
    <path d="M21 12H9" />
    <path d="M21 18H7" />
  </>
)
