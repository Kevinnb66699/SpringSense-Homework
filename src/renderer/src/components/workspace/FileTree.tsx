import { useEffect, useRef, useState } from 'react'
import { Dropdown, type MenuProps } from 'antd'
import type { FileNode } from '@shared/types'
import { baseName, parentDir } from '../../hooks/fileKind'
import { useFileDrop, usePasteFiles } from '../../hooks/useFileDrop'
import { motionMs } from '../../hooks/useOpenMotion'
import FileTreeRow from '../../ui/FileTreeRow'
import { cx } from '../../ui/format'
import { IconChevronDown, IconExternal, IconEyeOff, IconFolder, IconFolderOpen, IconPencil, IconRefresh } from '../../ui/icons'
import { IconColumns, IconFilePlus, IconFolderPlus, IconHistory, IconPanelLeftClose, IconPanelLeftOpen, IconTrash } from './icons'
import IconButton from './IconButton'
import styles from './FileTree.module.css'

interface Props {
  /** 作业文件夹名（树的根） */
  dir: string
  root: FileNode | null
  loading: boolean
  error: string | null
  selectedPath: string | null
  /** 当前编辑区打开的文件，在树里高亮 */
  activePath: string | null
  expandedKeys: string[]
  onExpand(keys: string[]): void
  /** 点击节点（文件则打开） */
  onClick(node: FileNode): void
  /** 文件的右键「在右边打开」：开在编辑区右边一栏 */
  onOpenRight(node: FileNode): void
  /** 能不能在右边打开（这个文件是左边唯一的标签时不能：左边不能空着） */
  canOpenRight(path: string): boolean
  onNewFile(): void
  onNewFolder(): void
  /** 右键菜单里的「新建文件 / 新建文件夹」：建在 dir 里（文件夹行 = 这个文件夹，作业文件夹那一行和空白处 = 作业文件夹） */
  onCreateIn(dir: string, type: 'file' | 'dir'): void
  onRefresh(): void
  /** 正在手动刷新：刷新按钮转圈、不能再点（焦点留在按钮上） */
  refreshing?: boolean
  onCollapse(): void
  onRename(node: FileNode): void
  onDelete(node: FileNode): void
  onHistory(node: FileNode): void
  onReveal(node: FileNode): void
  onOpenExternal(node: FileNode): void
  /** 右键「添加到 .gitignore」 */
  onIgnore(node: FileNode): void
  /** 从 Finder 拖进来的文件：复制到 dir（文件夹行 = 这个文件夹，文件行 = 它所在的文件夹，空白处 = 作业文件夹） */
  onDropFiles(dir: string, files: File[]): void
  /** 焦点在文件栏里时粘贴（⌘V）剪贴板里的文件、截图：复制到 dir（和拖进来一样按焦点所在的行算，空白处 = 作业文件夹） */
  onPaste(dir: string, files: File[]): void
  /** 正在复制拖进来 / 粘贴的文件：底部显示「正在复制 N 项…」 */
  importing?: { dir: string; count: number } | null
}

interface Row {
  node: FileNode
  depth: number
  changed: boolean
}

/** 右键菜单里新建的两项（文件夹行、作业文件夹那一行和空白处都有） */
const CREATE_ITEMS: NonNullable<MenuProps['items']> = [
  { key: 'newFile', label: '新建文件', icon: <IconFilePlus size={15} /> },
  { key: 'newDir', label: '新建文件夹', icon: <IconFolderPlus size={15} /> }
]

/** 展开文件夹时里面的行淡入；一下子出来的行比这个多时不动画（大文件夹照样快） */
const MAX_ANIMATED_ROWS = 100

/** 子孙里有没有改动（文件夹名后面的橙点） */
function hasChanges(n: FileNode): boolean {
  return !!n.children?.some((c) => !!c.gitStatus || hasChanges(c))
}

/** 按展开状态把树摊平成可见的行 */
function visibleRows(nodes: FileNode[], expanded: Set<string>, depth: number, out: Row[]): Row[] {
  for (const n of nodes) {
    out.push({ node: n, depth, changed: n.type === 'dir' && hasChanges(n) })
    if (n.type === 'dir' && expanded.has(n.path) && n.children) visibleRows(n.children, expanded, depth + 1, out)
  }
  return out
}

/** 左栏：作业文件夹的文件树，带改动标记、工具条和右键菜单 */
export default function FileTree(props: Props): React.JSX.Element {
  const { root, loading, error } = props
  const [menuFor, setMenuFor] = useState<string | null>(null)
  /** 刚点开（或用右方向键展开）的文件夹：里面新出来的行淡入。放不放在点开时就定好，淡入的时长过了就清掉 */
  const [opened, setOpened] = useState<{ path: string; animate: boolean } | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const drop = useFileDrop(props.dir, props.onDropFiles)
  usePasteFiles(paneRef, props.dir, props.onPaste)
  const expanded = new Set(props.expandedKeys)
  const rows = root ? visibleRows(root.children ?? [], expanded, 1, []) : []
  // 已经显示着的行再加上淡入的 class 会重放一遍（整个文件夹闪一下）：所以放不放只在点开时定，之后行数怎么变都不改
  const rowIn = (n: FileNode): boolean => !!opened?.animate && n.path.startsWith(`${opened.path}/`)
  useEffect(() => {
    if (!opened) return
    const timer = setTimeout(() => setOpened(null), motionMs())
    return () => clearTimeout(timer)
  }, [opened])

  const toggle = (n: FileNode): void => {
    const open = !expanded.has(n.path)
    const next = open ? [...props.expandedKeys, n.path] : props.expandedKeys.filter((k) => k !== n.path)
    if (open) setOpened({ path: n.path, animate: visibleRows(n.children ?? [], new Set(next), 0, []).length <= MAX_ANIMATED_ROWS })
    props.onExpand(next)
  }

  const menuOf = (n: FileNode): MenuProps => {
    const gone = n.gitStatus === 'deleted'
    const file = n.type === 'file'
    const items: MenuProps['items'] = [
      ...(file
        ? [
            { key: 'openRight', label: '在右边打开', icon: <IconColumns size={15} />, disabled: gone || !props.canOpenRight(n.path) },
            { type: 'divider' as const }
          ]
        : [...CREATE_ITEMS, { type: 'divider' as const }]),
      { key: 'rename', label: '重命名', icon: <IconPencil size={15} />, disabled: gone },
      { key: 'delete', label: '删除（移到废纸篓）', icon: <IconTrash size={15} />, disabled: gone, danger: true },
      ...(file ? [{ type: 'divider' as const }, { key: 'history', label: '查看版本历史', icon: <IconHistory size={15} /> }] : []),
      { type: 'divider' },
      { key: 'reveal', label: '在 Finder 中显示', icon: <IconFolder size={15} />, disabled: gone },
      ...(file ? [{ key: 'open', label: '用系统程序打开', icon: <IconExternal size={15} />, disabled: gone }] : []),
      { type: 'divider' },
      { key: 'ignore', label: '添加到 .gitignore', icon: <IconEyeOff size={15} />, disabled: gone || n.name === '.gitignore' }
    ]
    const actions: Record<string, (node: FileNode) => void> = {
      newFile: (node) => props.onCreateIn(node.path, 'file'),
      newDir: (node) => props.onCreateIn(node.path, 'dir'),
      openRight: props.onOpenRight,
      rename: props.onRename,
      delete: props.onDelete,
      history: props.onHistory,
      reveal: props.onReveal,
      open: props.onOpenExternal,
      ignore: props.onIgnore
    }
    return {
      items,
      onClick: ({ key, domEvent }) => {
        domEvent.stopPropagation()
        setMenuFor(null)
        actions[key]?.(n)
      }
    }
  }

  // 方向键在行之间移动焦点；左右键收起/展开文件夹；Shift+F10 / 菜单键打开右键菜单
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const el = e.target as HTMLElement
    if (el.getAttribute('role') !== 'treeitem') return
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    const i = items.indexOf(el)
    const row = rows[i]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
    } else if (row?.node.type === 'dir' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault()
      if (expanded.has(row.node.path) !== (e.key === 'ArrowRight')) toggle(row.node)
    } else if (row && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault()
      setMenuFor(row.node.path)
    }
  }

  let body: React.ReactNode
  if (loading && !root) {
    body = (
      <div className={styles.skeleton} aria-busy="true">
        {[60, 72, 48, 80, 56].map((w, i) => (
          <span key={i} className={styles.sk} style={{ width: `${w}%`, marginLeft: i ? 24 : 4 }} />
        ))}
      </div>
    )
  } else if (error && !root) {
    body = (
      <p className={styles.error} role="alert">
        读不出文件列表：{error}
      </p>
    )
  } else {
    body = (
      <div role="tree" aria-label={`${props.dir} 的文件`} className={styles.tree} onKeyDown={onKeyDown}>
        <div className={styles.rootRow}>
          <IconChevronDown size={14} className={styles.rootChevron} />
          <IconFolderOpen size={16} className={styles.rootFolder} />
          <span className={styles.rootName}>{props.dir}</span>
        </div>
        {rows.map(({ node: n, depth, changed }) => (
          <Dropdown
            key={n.path}
            trigger={['contextMenu']}
            menu={menuOf(n)}
            open={menuFor === n.path}
            onOpenChange={(open) => setMenuFor(open ? n.path : null)}
            autoFocus
            classNames={{ root: styles.menu }}
            // 菜单浮层在 React 里也算这一行的子孙：在里面右键同样不能冒泡到外面空白处的菜单
            popupRender={(menu) => <div onContextMenu={(e) => e.stopPropagation()}>{menu}</div>}
          >
            {/* 行的右键菜单不再冒泡到外面空白处的菜单（不然会同时打开两个） */}
            <div
              className={cx(styles.rowWrap, rowIn(n) && styles.rowIn)}
              data-drop-dir={n.type === 'dir' ? n.path : parentDir(n.path) || props.dir}
              onContextMenu={(e) => e.stopPropagation()}
            >
              <FileTreeRow
                node={n}
                depth={depth}
                expanded={expanded.has(n.path)}
                selected={n.type === 'file' ? props.activePath === n.path : props.selectedPath === n.path}
                active={menuFor === n.path || drop.target === n.path}
                hasChangesInside={changed}
                className={drop.target === n.path ? styles.dropInto : undefined}
                onClick={(node) => {
                  if (node.type === 'dir') toggle(node)
                  props.onClick(node)
                }}
              />
            </div>
          </Dropdown>
        ))}
        {!rows.length && <p className={styles.empty}>文件夹是空的</p>}
      </div>
    )
  }

  return (
    <div ref={paneRef} className={styles.pane}>
      <div className={styles.toolbar}>
        <span className={styles.title}>文件</span>
        <IconButton label="新建文件" onClick={props.onNewFile}>
          <IconFilePlus size={16} />
        </IconButton>
        <IconButton label="新建文件夹" onClick={props.onNewFolder}>
          <IconFolderPlus size={16} />
        </IconButton>
        <IconButton label="刷新文件列表" busy={props.refreshing} onClick={props.onRefresh}>
          <IconRefresh size={15} className={props.refreshing ? styles.spinning : undefined} />
        </IconButton>
        <IconButton label="收起文件栏" onClick={props.onCollapse}>
          <IconPanelLeftClose size={16} />
        </IconButton>
      </div>
      {/* 作业文件夹那一行和空白处的右键菜单：新建在作业文件夹里（行的路径都是 dir/…，用 dir 本身标记这个菜单不会撞上） */}
      <Dropdown
        trigger={['contextMenu']}
        menu={{
          items: CREATE_ITEMS,
          onClick: ({ key, domEvent }) => {
            domEvent.stopPropagation()
            setMenuFor(null)
            props.onCreateIn(props.dir, key === 'newDir' ? 'dir' : 'file')
          }
        }}
        open={menuFor === props.dir}
        onOpenChange={(open) => setMenuFor(open ? props.dir : null)}
        autoFocus
        classNames={{ root: styles.menu }}
      >
        {/* tabIndex：点空白处也让焦点留在文件栏里，好在这里粘贴 */}
        <div className={cx(styles.scroll, drop.target === props.dir && styles.dropRoot)} tabIndex={-1} {...drop.handlers}>
          {body}
        </div>
      </Dropdown>
      {props.importing ? (
        <div className={styles.dropHint} role="status">
          正在复制 {props.importing.count} 项到「{baseName(props.importing.dir)}」…
        </div>
      ) : (
        drop.target !== null && (
          <div className={styles.dropHint} aria-hidden="true">
            松开鼠标，复制到「{baseName(drop.target)}」文件夹
          </div>
        )
      )}
    </div>
  )
}

/** 收起后的窄条 */
export function CollapsedFiles({ onOpen }: { onOpen(): void }): React.JSX.Element {
  return (
    <div className={styles.strip}>
      <IconButton label="展开文件栏" onClick={onOpen}>
        <IconPanelLeftOpen size={16} />
      </IconButton>
      <span className={styles.stripLabel}>文件</span>
    </div>
  )
}
