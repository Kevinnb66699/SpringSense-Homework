import type { TableTools as Tools } from '../../hooks/useTableTools'
import { cx } from '../../ui/format'
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconColDelete,
  IconColLeft,
  IconColRight,
  IconRowAbove,
  IconRowBelow,
  IconRowDelete
} from './icons'
import styles from './MarkdownEditor.module.css'
import s from './TableTools.module.css'
import { alignOf, blockedReason, TABLE_ACTIONS, type TableAction, type TableCell } from './tableActions'

const ICONS: Record<TableAction, (p: { size?: number }) => React.JSX.Element> = {
  rowAbove: IconRowAbove,
  rowBelow: IconRowBelow,
  colLeft: IconColLeft,
  colRight: IconColRight,
  deleteRow: IconRowDelete,
  deleteCol: IconColDelete,
  alignLeft: IconAlignLeft,
  alignCenter: IconAlignCenter,
  alignRight: IconAlignRight
}
/** 分组：插入 | 删除 | 对齐 */
const GROUPS: TableAction[][] = [
  ['rowAbove', 'rowBelow', 'colLeft', 'colRight'],
  ['deleteRow', 'deleteCol'],
  ['alignLeft', 'alignCenter', 'alignRight']
]
const INFO = Object.fromEntries(TABLE_ACTIONS.map((a) => [a.action, a])) as Record<TableAction, (typeof TABLE_ACTIONS)[number]>

// 工具条的按钮不抢编辑区的焦点和光标
const keep = (e: React.MouseEvent): void => e.preventDefault()

/** 一项的状态：不能做的原因（灰掉，点了给提示）、是不是这一列现在的对齐（按下的样子） */
function stateOf(action: TableAction, at: TableCell | null): { why: string | null; on: boolean } {
  const align = alignOf(action)
  return { why: at ? blockedReason(action, at) : null, on: !!align && at?.align === align }
}

/** 悬停提示：名字（快捷键）；不能做时加上原因 */
const titleOf = (action: TableAction, why: string | null): string => `${INFO[action].label}（${INFO[action].keys}）${why ? `：${why}` : ''}`

/**
 * 表格的小工具条和右键菜单（只管样子；状态和做什么在 hooks/useTableTools.ts、tableActions.ts）。
 * 工具条：只有图标的按钮，悬停提示名字和快捷键，对齐按钮按下的是这一列现在的对齐；出现 / 收起淡入淡出（收起的动画放完才拿掉），换到另一张表格时滑过去。
 * 右键菜单：和格式工具条的下拉菜单一样的样子和出现 / 消失的动画，右边是快捷键
 */
export default function TableTools({ tools }: { tools: Tools }): React.JSX.Element {
  const { bar, menu } = tools
  return (
    <>
      {bar.motion.shown && (
        <div
          ref={bar.ref}
          role="toolbar"
          aria-label="表格"
          className={cx(s.bar, bar.smooth && s.barSmooth, !bar.open && s.barOut)}
          style={{ top: bar.top, left: bar.left }}
          inert={!bar.open}
          onTransitionEnd={(e) => e.propertyName === 'opacity' && bar.motion.onTransitionEnd(e)}
        >
          {GROUPS.map((group, i) => (
            <div key={i} className={s.group}>
              {i > 0 && <span className={s.sep} aria-hidden="true" />}
              {group.map((action) => {
                const { why, on } = stateOf(action, bar.at)
                const Icon = ICONS[action]
                return (
                  <button
                    key={action}
                    type="button"
                    className={s.btn}
                    aria-label={INFO[action].label}
                    aria-disabled={why ? true : undefined}
                    aria-pressed={alignOf(action) ? on : undefined}
                    title={titleOf(action, why)}
                    onMouseDown={keep}
                    onClick={() => tools.run(action)}
                  >
                    <Icon size={15} />
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}
      {menu.motion.shown && (
        <div
          ref={menu.ref}
          role="menu"
          aria-label="表格"
          className={cx(styles.menu, s.menu, !menu.open && s.menuOut)}
          style={{ top: menu.y, left: menu.x }}
          inert={!menu.open}
          onKeyDown={tools.onMenuKeyDown}
          onContextMenu={(e) => e.preventDefault()}
          onTransitionEnd={(e) => e.propertyName === 'opacity' && menu.motion.onTransitionEnd(e)}
        >
          {GROUPS.map((group, i) => (
            <div key={i} role="group" className={s.menuGroup}>
              {i > 0 && <div role="separator" className={s.menuSep} />}
              {group.map((action) => {
                const { why, on } = stateOf(action, menu.at)
                const Icon = ICONS[action]
                return (
                  <button
                    key={action}
                    type="button"
                    role={alignOf(action) ? 'menuitemcheckbox' : 'menuitem'}
                    className={cx(styles.menuItem, s.item, on && s.itemOn)}
                    aria-disabled={why ? true : undefined}
                    aria-checked={alignOf(action) ? on : undefined}
                    title={why ?? undefined}
                    onMouseDown={keep}
                    onClick={() => tools.run(action)}
                  >
                    <Icon size={15} />
                    {INFO[action].label}
                    <span className={styles.menuKey}>{INFO[action].keys}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
