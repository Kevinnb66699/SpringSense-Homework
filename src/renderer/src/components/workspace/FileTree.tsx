import { useEffect, useRef, useState } from 'react'
import { Dropdown, type MenuProps } from 'antd'
import type { FileNode } from '@shared/types'
import { baseName, isUnder, parentDir } from '../../hooks/fileKind'
import { dragItemsOf, dropHintOf, historyKeyOf, isGoneNode, selectHowOf, topLevel, visibleSelection, type SelectHow, type TreeDragItem } from '../../hooks/treeMove'
import { useFileDrop, usePasteFiles } from '../../hooks/useFileDrop'
import { motionMs, useOpenMotion } from '../../hooks/useOpenMotion'
import { useTreeDrag } from '../../hooks/useTreeDrag'
import { useTreeHistoryKeys } from '../../hooks/useTreeHistoryKeys'
import FileTreeRow from '../../ui/FileTreeRow'
import { cx } from '../../ui/format'
import { IconChevronDown, IconExternal, IconEyeOff, IconFolder, IconFolderOpen, IconPencil, IconRefresh } from '../../ui/icons'
import { IconColumns, IconFilePlus, IconFolderPlus, IconHistory, IconPanelLeftClose, IconPanelLeftOpen, IconTrash } from './icons'
import HelpHint from '../guide/HelpHint'
import IconButton from './IconButton'
import styles from './FileTree.module.css'

interface Props {
  /** 作业文件夹名（树的根）；「笔记」页是 '' */
  dir: string
  /** 「笔记」页：笔记文件夹的名字（树的根显示它） */
  notes?: string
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
  /** 不传（笔记没有提交记录）就没有「查看版本历史」 */
  onHistory?(node: FileNode): void
  onReveal(node: FileNode): void
  onOpenExternal(node: FileNode): void
  /** 右键「添加到 .gitignore」；不传（笔记不提交）就没有这一项 */
  onIgnore?(node: FileNode): void
  /** 从 Finder 拖进来的文件：复制到 dir（文件夹行 = 这个文件夹，文件行 = 它所在的文件夹，空白处 = 作业文件夹） */
  onDropFiles(dir: string, files: File[]): void
  /** 焦点在文件栏里时粘贴（⌘V）剪贴板里的文件、截图：复制到 dir（和拖进来一样按焦点所在的行算，空白处 = 作业文件夹） */
  onPaste(dir: string, files: File[]): void
  /** 正在复制拖进来 / 粘贴的文件：底部显示「正在复制 N 项…」 */
  importing?: { dir: string; count: number } | null
  /** 多选着的行（⌘ 点、⇧ 点之后）；null = 没在多选，和以前一样高亮当前打开的文件、点过的文件夹 */
  multiSelected: string[] | null
  /** 点了一行：plain = 平常的点，toggle = ⌘ 点，range = ⇧ 点、⇧↑↓（见 treeMove.ts 的 selectRows） */
  onSelectRows(path: string, how: SelectHow, order: string[], shown: string[], start?: string | null): void
  /** Esc：不再多选 */
  onClearSelection(): void
  /** 在文件栏里拖着松手：把 items 移到 dir 文件夹（文件夹行 = 这个文件夹，文件行 = 它所在的文件夹，空白处 = 作业文件夹） */
  onMove(items: TreeDragItem[], dir: string): void
  /** 多选时右键「删除 N 项（移到废纸篓）」 */
  onDeleteMany(paths: string[]): void
  /**
   * 刚在文件栏里移动、删除、撤销、重做过（seq 每次加一）：paths = 到了新位置、回到文件栏里的，淡入、滚到看得见，焦点放到第一个上；
   * 一个都没有时焦点留在文件栏里（接着按 ⌘Z）
   */
  landing: { paths: string[]; seq: number }
  /** 要拿走的行（删除、撤销新建等）：先淡出 */
  leaving: string[]
  /** 焦点在文件栏里（行上、空白处）时按 ⌘Z / ⇧⌘Z：撤销 / 重做文件栏里的操作（编辑器、输入框、对话框里的照旧是它们自己的撤销） */
  onUndo(): void
  onRedo(): void
}

interface Row {
  node: FileNode
  depth: number
  changed: boolean
}

/** 右键菜单里新建的两项（文件夹行、作业文件夹那一行和空白处都有） */
const createItems = (newFile: string): NonNullable<MenuProps['items']> => [
  { key: 'newFile', label: newFile, icon: <IconFilePlus size={15} /> },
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
  const rootName = props.notes ?? props.dir
  const newFile = props.notes === undefined ? '新建文件' : '新建笔记'
  const [menuFor, setMenuFor] = useState<string | null>(null)
  /** 刚点开（或用右方向键展开）的文件夹：里面新出来的行淡入。放不放在点开时就定好，淡入的时长过了就清掉 */
  const [opened, setOpened] = useState<{ path: string; animate: boolean } | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const ghostRef = useRef<HTMLDivElement>(null)
  const drop = useFileDrop(props.dir, props.onDropFiles)
  usePasteFiles(paneRef, props.dir, props.onPaste)
  // 有焦点的那一行被撤销 / 重做拿走、焦点掉到 <body> 上时，⌘Z / ⇧⌘Z 照样算文件栏的
  useTreeHistoryKeys(paneRef, (key) => (key === 'undo' ? props.onUndo() : props.onRedo()))
  const expanded = new Set(props.expandedKeys)
  const rows = root ? visibleRows(root.children ?? [], expanded, 1, []) : []
  const order = rows.map((r) => r.node.path)
  const byPath = new Map(rows.map((r) => [r.node.path, r.node]))
  // 多选着的（看得见的）；没在多选时和以前一样：高亮当前打开的文件、点过的文件夹
  const multi = props.multiSelected && visibleSelection({ paths: props.multiSelected, anchor: null }, order)
  const multiSet = new Set(multi)
  const plainOn = (n: FileNode): boolean => (n.type === 'file' ? props.activePath === n.path : props.selectedPath === n.path)
  const isOn = (n: FileNode): boolean => (multi ? multiSet.has(n.path) : plainOn(n))
  const shown = rows.filter((r) => plainOn(r.node)).map((r) => r.node.path)
  const isGone = (path: string): boolean => {
    const n = byPath.get(path)
    return !!n && isGoneNode(n)
  }
  // 刚移过来、放回来的行（和它们里面展开着的）淡入；一下子太多时不动画。要拿走的行淡出
  const arrived = props.landing.paths
  const arrivedIn = (path: string): boolean => arrived.some((a) => isUnder(path, a))
  const animateArrived = arrived.length > 0 && order.filter(arrivedIn).length <= MAX_ANIMATED_ROWS
  const leavingIn = (path: string): boolean => props.leaving.some((a) => isUnder(path, a))
  // 已经显示着的行再加上淡入的 class 会重放一遍（整个文件夹闪一下）：所以放不放只在点开时定，之后行数怎么变都不改
  const rowIn = (n: FileNode): boolean => (!!opened?.animate && n.path.startsWith(`${opened.path}/`)) || (animateArrived && arrivedIn(n.path))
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

  // 拖动文件、文件夹移到别的文件夹里（见 useTreeDrag）：拖多选着的一行就拖所有选中的
  const treeDrag = useTreeDrag({
    rootDir: props.dir,
    canDrag: (path) => byPath.has(path) && !isGone(path),
    itemsFor: (path) => dragItemsOf(multi, path, (p) => byPath.get(p)?.type, (p) => !isGone(p)),
    isCollapsedDir: (path) => byPath.get(path)?.type === 'dir' && !expanded.has(path),
    onSpringOpen: (path) => {
      const n = byPath.get(path)
      if (n?.type === 'dir' && !expanded.has(path)) toggle(n)
    },
    onDrop: props.onMove,
    scroll: scrollRef,
    ghost: ghostRef
  })
  const target = treeDrag.target
  const dragged = (path: string): boolean => !!treeDrag.dragging?.some((it) => isUnder(path, it.path))
  // 底部的提示：从 Finder 拖进来是复制，在文件栏里拖是移动；出现时淡入，消失时淡出后再拿掉
  const hint = dropHintOf(target, drop.target, rootName)
  const hintMotion = useOpenMotion(hint !== null)
  const lastHint = useRef({ text: '', denied: false })
  if (hint) lastHint.current = hint

  // 刚移过来、放回来、改了名、新建的：滚到看得见。焦点没了（拿起来的那一行移走了、删掉了，点过的右键菜单、「撤销」的提示收起了，
  // 名字的弹窗关了、重名的弹窗正在收起）或者还在文件栏里：放到移过来的第一行上，没有的话留在文件栏的空白处，键盘（方向键、⌘Z）接着能用
  // （在编辑器、输入框里等别处时不抢）
  useEffect(() => {
    if (!props.landing.seq) return
    const first = props.landing.paths[0]
    const wrap = first ? scrollRef.current?.querySelector(`[data-tree-path="${CSS.escape(first)}"]`) : null
    wrap?.scrollIntoView({ block: 'nearest' })
    const now = document.activeElement
    const inPane = !!now && !!paneRef.current?.contains(now)
    if (now && now !== document.body && !inPane && !now.closest('.ant-dropdown, .ss-toast, .ant-modal.ant-zoom-leave')) return
    const row = wrap?.querySelector<HTMLElement>('[role="treeitem"]')
    if (row) row.focus({ preventScroll: true })
    else if (!inPane) scrollRef.current?.focus({ preventScroll: true })
  }, [props.landing.seq])

  const menuOf = (n: FileNode): MenuProps => {
    // 在多选着的一行上右键：只有能对几项一起做的
    if (multi && multi.length > 1 && multiSet.has(n.path)) {
      const paths = topLevel(multi.filter((p) => !isGone(p)))
      return {
        items: [{ key: 'deleteMany', label: `删除 ${paths.length} 项（移到废纸篓）`, icon: <IconTrash size={15} />, danger: true, disabled: !paths.length }],
        onClick: ({ domEvent }) => {
          domEvent.stopPropagation()
          setMenuFor(null)
          props.onDeleteMany(paths)
        }
      }
    }
    const gone = n.gitStatus === 'deleted'
    const file = n.type === 'file'
    const items: MenuProps['items'] = [
      ...(file
        ? [
            { key: 'openRight', label: '在右边打开', icon: <IconColumns size={15} />, disabled: gone || !props.canOpenRight(n.path) },
            { type: 'divider' as const }
          ]
        : [...createItems(newFile), { type: 'divider' as const }]),
      { key: 'rename', label: '重命名', icon: <IconPencil size={15} />, disabled: gone },
      { key: 'delete', label: '删除（移到废纸篓）', icon: <IconTrash size={15} />, disabled: gone, danger: true },
      ...(file && props.onHistory ? [{ type: 'divider' as const }, { key: 'history', label: '查看版本历史', icon: <IconHistory size={15} /> }] : []),
      { type: 'divider' },
      { key: 'reveal', label: '在 Finder 中显示', icon: <IconFolder size={15} />, disabled: gone },
      ...(file ? [{ key: 'open', label: '用系统程序打开', icon: <IconExternal size={15} />, disabled: gone }] : []),
      ...(props.onIgnore
        ? [
            { type: 'divider' as const },
            { key: 'ignore', label: '添加到 .gitignore', icon: <IconEyeOff size={15} />, disabled: gone || n.name === '.gitignore' }
          ]
        : [])
    ]
    const actions: Record<string, ((node: FileNode) => void) | undefined> = {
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

  // 方向键在行之间移动焦点（按着 ⇧ 时选中跟着扩大）；左右键收起/展开文件夹；Shift+F10 / 菜单键打开右键菜单（Esc 见文件栏的滚动区域）
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const el = e.target as HTMLElement
    if (el.getAttribute('role') !== 'treeitem') return
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    const i = items.indexOf(el)
    const row = rows[i]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const j = Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
      items[j]?.focus()
      if (e.shiftKey && row && rows[j]) props.onSelectRows(rows[j].node.path, 'range', order, shown, row.node.path)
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
      <div role="tree" aria-label={`${rootName} 的文件`} aria-multiselectable="true" className={styles.tree} onKeyDown={onKeyDown}>
        <div className={styles.rootRow}>
          <IconChevronDown size={14} className={styles.rootChevron} />
          <IconFolderOpen size={16} className={styles.rootFolder} />
          <span className={styles.rootName} title={props.notes}>
            {rootName}
          </span>
        </div>
        {rows.map(({ node: n, depth, changed }) => (
          <Dropdown
            key={n.path}
            trigger={['contextMenu']}
            menu={menuOf(n)}
            open={menuFor === n.path}
            onOpenChange={(open) => {
              // 在没选中的一行上右键：不再多选，只对这一行
              if (open && multi && !multiSet.has(n.path)) props.onClearSelection()
              setMenuFor(open ? n.path : null)
            }}
            autoFocus
            classNames={{ root: styles.menu }}
            // 菜单浮层在 React 里也算这一行的子孙：在里面右键同样不能冒泡到外面空白处的菜单
            popupRender={(menu) => <div onContextMenu={(e) => e.stopPropagation()}>{menu}</div>}
          >
            {/* 行的右键菜单不再冒泡到外面空白处的菜单（不然会同时打开两个） */}
            <div
              className={cx(styles.rowWrap, rowIn(n) && styles.rowIn, dragged(n.path) && styles.dragged, leavingIn(n.path) && styles.rowOut)}
              data-drop-dir={n.type === 'dir' ? n.path : parentDir(n.path) || props.dir}
              data-tree-path={n.path}
              onContextMenu={(e) => e.stopPropagation()}
              {...treeDrag.row(n.path)}
            >
              <FileTreeRow
                node={n}
                depth={depth}
                expanded={expanded.has(n.path)}
                selected={isOn(n)}
                active={menuFor === n.path || drop.target === n.path || (!!target?.ok && target.dir === n.path)}
                hasChangesInside={changed}
                className={
                  drop.target === n.path || (target?.ok && target.dir === n.path) ? styles.dropInto : target?.dir === n.path ? styles.dropDenied : undefined
                }
                onClick={(node, e) => {
                  // ⌘ 点、⇧ 点只选中（多选），不打开、不展开
                  const how = selectHowOf(e)
                  props.onSelectRows(node.path, how, order, shown)
                  if (how !== 'plain') return
                  if (node.type === 'dir') toggle(node)
                  props.onClick(node)
                }}
              />
            </div>
          </Dropdown>
        ))}
        {!rows.length && <p className={styles.empty}>{props.notes === undefined ? '文件夹是空的' : '还没有笔记'}</p>}
      </div>
    )
  }

  return (
    <div
      ref={paneRef}
      className={styles.pane}
      onKeyDown={(e) => {
        // 焦点在文件栏里哪里都行（行上、点过的空白处、上面的按钮和「?」）；右键菜单、说明等浮层里的不算（它们在 React 里也算这里面）
        if (!e.currentTarget.contains(e.target as Node)) return
        // ⌘Z / ⇧⌘Z：撤销 / 重做文件栏里的操作；不再交给菜单栏的「撤销」（它会撤销编辑器里的字）
        const history = historyKeyOf(e.nativeEvent)
        if (!history) return
        e.preventDefault()
        e.stopPropagation()
        // 按住不放时的自动重复不算（一步要等淡出、读文件树，重复的会排着队，松开之后还在一步一步撤销）
        if (e.repeat) return
        if (history === 'undo') props.onUndo()
        else props.onRedo()
      }}
    >
      <div className={styles.toolbar}>
        <span className={styles.title}>
          <span>文件</span>
          <HelpHint id="fileUndo" placement="bottomLeft" />
        </span>
        <IconButton label={newFile} onClick={props.onNewFile}>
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
      {/* 作业文件夹那一行和空白处的右键菜单：新建在作业文件夹里（用 dir 本身标记这个菜单，和行的路径不会撞上） */}
      <Dropdown
        trigger={['contextMenu']}
        menu={{
          items: createItems(newFile),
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
        {/* tabIndex：点空白处也让焦点留在文件栏里，好在这里粘贴。拖进来的：Finder 的文件（复制，useFileDrop）和文件树里的（移动，useTreeDrag）各管各的 */}
        <div
          ref={scrollRef}
          className={cx(styles.scroll, (drop.target === props.dir || (target?.ok && target.dir === props.dir)) && styles.dropRoot)}
          tabIndex={-1}
          onKeyDown={(e) => {
            // 行上、点过的空白处；右键菜单等浮层里的不算（它们在 React 里也算这里面）。⌘Z / ⇧⌘Z 在外面整个文件栏上
            if (!e.currentTarget.contains(e.target as Node)) return
            // Esc 不再多选
            if (e.key !== 'Escape' || !multi) return
            e.preventDefault()
            props.onClearSelection()
          }}
          onDragEnter={(e) => {
            drop.handlers.onDragEnter(e)
            treeDrag.handlers.onDragEnter(e)
          }}
          onDragOver={(e) => {
            drop.handlers.onDragOver(e)
            treeDrag.handlers.onDragOver(e)
          }}
          onDragLeave={(e) => {
            drop.handlers.onDragLeave(e)
            treeDrag.handlers.onDragLeave(e)
          }}
          onDrop={(e) => {
            drop.handlers.onDrop(e)
            treeDrag.handlers.onDrop(e)
          }}
        >
          {body}
        </div>
      </Dropdown>
      {props.importing ? (
        <div className={styles.dropHint} role="status">
          正在复制 {props.importing.count} 项到「{baseName(props.importing.dir) || rootName}」…
        </div>
      ) : (
        hintMotion.shown && (
          <div
            className={cx(styles.dropHint, lastHint.current.denied && styles.dropHintDenied, !hint && styles.dropHintOut)}
            aria-hidden="true"
            onTransitionEnd={hintMotion.onTransitionEnd}
          >
            {lastHint.current.text}
          </div>
        )
      )}
      {/* 一次拖几项时跟着鼠标的那一块（「3 项」，见 useTreeDrag），平时在窗口外面 */}
      <div ref={ghostRef} className={styles.ghost} aria-hidden="true" />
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
