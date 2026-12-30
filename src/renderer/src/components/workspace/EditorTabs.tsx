import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dropdown, Spin, type MenuProps } from 'antd'
import type { AssignmentInfo, ReadingPosition } from '@shared/types'
import { toFileUrl, topDirOf } from '@shared/fileUrl'
import { baseName, extOf, formatSize, parentDir } from '../../hooks/fileKind'
import { isDirty, isTextTab, tabsOf, type EditorTab, type Group, type TextApplier, type ValueGetter } from '../../hooks/useEditorTabs'
import { leftShare, useGroupDivider } from '../../hooks/useGroupDivider'
import { useMarkdownMode } from '../../hooks/useMarkdownMode'
import { motionEase, motionMs, useOpenMotion } from '../../hooks/useOpenMotion'
import { useTabDrag } from '../../hooks/useTabDrag'
import type { OpenZone, TreeDragItem } from '../../hooks/treeMove'
import { useTreeFileDrop } from '../../hooks/useTreeFileDrop'
import { cx } from '../../ui/format'
import { fileKindOf, type FileKind } from '../../ui/gitStatus'
import { IconAlertTriangle, IconCheck, IconFile, IconFileText, IconImage, IconPlaySquare, IconTable, IconX } from '../../ui/icons'
import CodeEditor, { type CursorInfo } from './CodeEditor'
import { languageName } from './codeLanguage'
import FilePreview, { type PreviewMeta } from './FilePreview'
import IconButton from './IconButton'
import { IconCode, IconColumns, IconFileEmpty } from './icons'
import MarkdownEditor from './MarkdownEditor'
import MarkdownSourceEditor from './MarkdownSourceEditor'
import { MarkdownModeSwitch } from './MarkdownToolbar'
import ReadmeView from './ReadmeView'
import styles from './EditorTabs.module.css'

interface Props {
  courseId: string
  /** 作业文件夹；「笔记」页是 '' */
  dir: string
  /** 作业（README 默认只读预览，显示截止时间）；「笔记」页没有 */
  info?: AssignmentInfo
  /** 停笔后自动保存（笔记）：状态栏里这么说 */
  autosave?: boolean
  /** 一个标签都没有时显示的；不传是「从左边选一个文件打开」 */
  empty?: React.ReactNode
  tabs: EditorTab[]
  /** 焦点那一栏的当前标签（状态栏显示它） */
  active: string | null
  /** 两栏各自的当前标签（不分栏时右边是 null） */
  actives: [string | null, string | null]
  /** 焦点在哪一栏 */
  focused: Group
  /** 点了、焦点进了这一栏 */
  onFocusGroup(group: Group): void
  onActivate(path: string): void
  onClose(path: string): void
  /** 标签右键「关闭其他」：关闭这一栏里别的标签 */
  onCloseOthers(path: string): void
  /** 拖动标签换顺序：放到它那一栏的第 gap 个空隙（0 = 最前面，那一栏的标签数 = 最后面；按拖动前的位置数） */
  onMove(path: string, gap: number): void
  /** 把标签放到另一栏（「在右边打开」「移到左边」、拖到另一栏上）：gap = 放到那一栏的第几个空隙，不传放到最后面 */
  onMoveToGroup(path: string, group: Group, gap?: number): void
  /** 能不能在右边打开这个标签（左边不能空着） */
  canOpenRight(path: string): boolean
  /** 左边一栏占编辑区多宽（0–1）；拖动两栏中间的拖动条后改 */
  splitRatio: number
  onSplitRatio(ratio: number): void
  onChange(path: string, value: string): void
  /** Markdown 编辑器里刚有输入（内容稍后由 onChange 报告） */
  onEdited(path: string): void
  onSave(): void
  onOpenExternal(path: string): void
  onReveal(path: string): void
  /** 点了 Markdown 里指向仓库里文件的链接（仓库内路径） */
  onOpenFile(path: string): void
  /** 文件树里的文件拖到编辑区上松手：在 group 那一栏打开（文件夹不打开） */
  onOpenDropped(items: TreeDragItem[], group: Group): void
  registerGetter(path: string, getter: ValueGetter | null): void
  /** 编辑器注册改字函数（AI 订正「应用」时改到编辑器里） */
  registerApplier?(path: string, applier: TextApplier | null): void
  /** 编辑器里还没报告的内容马上记到标签上（换 Markdown 编辑模式之前） */
  onFlush(): void
  uploadImage(mdPath: string, file: File): Promise<string | null>
  /** 文件大小（来自文件树），状态栏用 */
  sizeOf(path: string): number | undefined
  /** 这个文件上次读到哪（这次运行期间记着的）：打开时滚回去 */
  positionOf(path: string): ReadingPosition | null
  /** 滚动、移动光标、缩放图片、播放视频之后报告读到哪 */
  onPosition(path: string, p: ReadingPosition): void
}

type TabMeta = PreviewMeta & { cursor?: CursorInfo }

const MAC = navigator.userAgent.includes('Mac')
const SAVE_KEY = MAC ? '⌘S' : 'Ctrl+S'
const SPLIT_KEY = MAC ? '⌘\\' : 'Ctrl+\\'
const README_RE = /^readme\.(md|markdown)$/i

const TAB_ICON: Record<FileKind, (p: { size?: number; className?: string }) => React.JSX.Element> = {
  markdown: IconFileText,
  table: IconTable,
  image: IconImage,
  code: IconCode,
  pdf: IconFileText,
  media: IconPlaySquare,
  other: IconFile
}

/** md 所在目录的 hwfile URL（以 / 结尾），让 md 里的相对路径图片能显示 */
function linkBaseOf(courseId: string, mdPath: string): string {
  const url = toFileUrl(courseId, parentDir(mdPath))
  return url.endsWith('/') ? url : url + '/'
}

/** 粘贴、拖进来的图片存到哪（主进程的 saveImage）：最外层那个文件夹的 assets/ */
function assetsDirOf(mdPath: string): string {
  return mdPath.includes('/') ? `${topDirOf(mdPath)}/assets/` : 'assets/'
}

/** 01:05 / 1:02:03 */
function formatDuration(sec: number): string {
  const s = Math.round(sec)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}

/**
 * 中栏：标签栏 + 编辑区 + 底部状态栏。未激活的标签保持挂载，切换时不丢失编辑状态。
 * 可以分成左右两栏，各有各的标签栏；所有标签的编辑区都放在同一个元素里、按路径排，用 CSS grid 放到左边或右边那一列：
 * 标签挪到另一栏时编辑器不重建（撤销记录、滚到哪、PDF 都还在）。状态栏显示焦点那一栏的当前标签
 */
export default function EditorTabs(props: Props): React.JSX.Element {
  const { courseId, dir, info, tabs, active, actives, focused } = props
  const split = tabs.some((t) => t.group === 1)
  // 作业 README 默认只读预览，点「编辑」后才进入编辑器
  const [editing, setEditing] = useState<Set<string>>(() => new Set())
  const [meta, setMeta] = useState<Record<string, TabMeta>>({})
  const patchMeta = (path: string, m: TabMeta): void => setMeta((all) => ({ ...all, [path]: { ...all[path], ...m } }))
  // 两栏的展开 / 收起：右边一栏从 0 宽长出来、收回去（收起的动画放完才拿掉右边的标签栏）。
  // 进来时恢复的分栏（之前一个标签都没有）不动：编辑器一打开就是最后的宽度，滚回读到的地方
  const hadTabs = useRef(false)
  const groups = useOpenMotion(split, !hadTabs.current)
  useEffect(() => {
    hadTabs.current = tabs.length > 0
  })
  // 标签多到需要横向滚动时，把当前标签滚进可见范围
  const barRefs = useRef<[HTMLDivElement | null, HTMLDivElement | null]>([null, null])
  useEffect(() => {
    for (const bar of barRefs.current) bar?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [actives[0], actives[1], tabs.length])
  // 窗口变窄、旁边的栏变宽了、分栏了也是
  const hasBar = tabs.length > 0
  const rightBar = groups.shown
  useEffect(() => {
    const bars = barRefs.current.filter((b): b is HTMLDivElement => !!b)
    const ro = new ResizeObserver((entries) =>
      entries.forEach((e) => e.target.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    )
    bars.forEach((b) => ro.observe(b))
    return () => ro.disconnect()
  }, [hasBar, rightBar])
  // 右键菜单开在哪个标签上（哪一栏的：挪到另一栏后不在那边再开出来）；back = 打开时焦点在这个标签上（Shift+F10、菜单键），关上后放回去
  const [menuFor, setMenuFor] = useState<{ path: string; group: Group; back: boolean } | null>(null)
  /** 焦点在 path 的标签上（标签按钮、关闭按钮） */
  const focusOn = (path: string): boolean => document.activeElement?.closest('[data-tab-path]')?.getAttribute('data-tab-path') === path

  // 键盘用户的焦点不丢：焦点在标签上时它挪到了另一栏（⌘\、拖过去）或者关掉了、用键盘打开的右键菜单关上了，换好后把焦点放回这个标签
  //（挪过去的是那一栏里的它，关掉了的是它那一栏的当前标签）。这期间焦点已经到了别处（不在菜单里、不是 body）就不动
  const refocus = useRef<{ path: string; group: Group } | null>(null)

  // 挪到另一栏的标签（标签栏上的、编辑区）淡入
  const sectionRef = useRef<HTMLElement>(null)
  const lastGroups = useRef(new Map<string, Group>())
  useLayoutEffect(() => {
    const moved = tabs.filter((t) => (lastGroups.current.get(t.path) ?? t.group) !== t.group)
    lastGroups.current = new Map(tabs.map((t) => [t.path, t.group]))
    if (!moved.length) return
    // 右键菜单开着时它挪到了另一栏（⌘\）：菜单不跟过去；是用键盘打开的话焦点跟过去
    if (menuFor && moved.some((t) => t.path === menuFor.path)) {
      if (menuFor.back) refocus.current = { path: menuFor.path, group: menuFor.group }
      setMenuFor(null)
    }
    const ms = motionMs('--ss-motion-fast')
    if (!ms) return
    for (const t of moved)
      sectionRef.current
        ?.querySelectorAll(`[data-tab-path="${CSS.escape(t.path)}"], [data-pane="${CSS.escape(t.path)}"]`)
        .forEach((el) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: motionEase() }))
  }, [tabs])
  // 焦点放回标签（见 refocus）
  useLayoutEffect(() => {
    const want = refocus.current
    if (!want) return
    refocus.current = null
    const now = document.activeElement
    if (now && now !== document.body && !now.closest('.ant-dropdown')) return
    const selected = (g: Group): HTMLElement | null | undefined => barRefs.current[g]?.querySelector<HTMLElement>('[aria-selected="true"]')
    const el = sectionRef.current?.querySelector<HTMLElement>(`[data-tab-path="${CSS.escape(want.path)}"] [role="tab"]`) ?? selected(want.group) ?? selected(0)
    // 不滚：标签栏正在展开时一滚整条标签栏就歪了（当前标签另外会滚进可见范围）
    el?.focus({ preventScroll: true })
  })

  // Markdown 的编辑模式（即时渲染 / 源码 + 预览）：两栏各换各的，同一栏里的标签一起换，记在本机（见 useMarkdownMode）
  const bodyRef = useRef<HTMLDivElement>(null)
  const barsRef = useRef<HTMLDivElement>(null)
  const md = useMarkdownMode(bodyRef, props.onFlush)
  const modeSwitch = (g: Group): React.ReactNode => <MarkdownModeSwitch group={g} mode={md.modes[g]} onChange={(mode) => md.switchMode(g, mode)} />

  // 拖动标签换顺序、挪到另一栏（见 useTabDrag），两栏的列宽和中间的拖动条（见 useGroupDivider）
  const { drag, onTabPointerDown } = useTabDrag({
    bars: barRefs,
    body: bodyRef,
    split,
    canOpenRight: props.canOpenRight,
    onMove: props.onMove,
    onMoveToGroup: props.onMoveToGroup
  })
  const divider = useGroupDivider({ body: bodyRef, bars: barsRef, split, ratio: props.splitRatio, onRatio: props.onSplitRatio })
  // 文件树里的文件拖到编辑区上：放在哪一栏就开在哪一栏（见 useTreeFileDrop）
  const fileDrop = useTreeFileDrop({
    body: bodyRef,
    rightBar: () => barRefs.current[1]?.parentElement ?? null,
    split,
    empty: !tabs.length,
    onOpen: props.onOpenDropped
  })
  // 拖到编辑区上时那一块的提示（拖标签：「在右边打开」「移到左边」；拖文件树里的文件：「在这里打开」「在左边 / 右边打开」，都是文件夹时「不能在这里打开」）：
  // 出现时淡入，消失时淡出后再拿掉；换到另一块时框滑过去、字淡入
  const tabZone = drag?.target && 'zone' in drag.target ? drag.target.zone : null
  const zone: OpenZone | null = tabZone ?? fileDrop.zone
  const zoneMotion = useOpenMotion(zone !== null)
  const lastZone = useRef<{ zone: OpenZone; tree: boolean; denied: boolean }>({ zone: 'half', tree: false, denied: false })
  if (zone !== null) lastZone.current = { zone, tree: tabZone === null, denied: tabZone === null && fileDrop.denied }
  const { zone: shownZone, tree: treeZone, denied: zoneDenied } = lastZone.current
  const zoneLabel = zoneDenied ? '文件夹不能在这里打开' : shownZone === 'main' ? '在这里打开' : shownZone === 0 ? (treeZone ? '在左边打开' : '移到左边') : '在右边打开'
  const zoneOverlay = (whole: boolean): React.ReactNode =>
    zoneMotion.shown && (
      <div
        className={cx(
          styles.dropZone,
          !whole && (shownZone === 'half' ? styles.zoneHalf : shownZone === 'main' ? styles.zoneMain : shownZone ? styles.zoneRight : styles.zoneLeft),
          zoneDenied && styles.dropZoneDenied,
          zone === null && styles.dropZoneOut
        )}
        // 分栏时左右两块的位置按两栏的列宽算（换一块时框滑过去）
        style={{ '--zone-split': leftShare(props.splitRatio) } as React.CSSProperties}
        aria-hidden="true"
        data-drop-zone={shownZone === 0 ? 'left' : shownZone === 'main' ? 'main' : 'right'}
        // 只看淡出放完了没有（换一块时框滑动的过渡不算）
        onTransitionEnd={(e) => {
          if (e.propertyName === 'opacity') zoneMotion.onTransitionEnd(e)
        }}
      >
        <IconColumns size={22} />
        <span key={zoneLabel} className={styles.zoneLabel}>
          {zoneLabel}
        </span>
      </div>
    )

  /** 标签的右键菜单：在右边打开 / 移到左边、关闭、关闭其他（这一栏里的） */
  const menuOf = (t: EditorTab): MenuProps => ({
    items: [
      t.group === 0
        ? { key: 'right', label: '在右边打开', icon: <IconColumns size={15} />, disabled: !props.canOpenRight(t.path) }
        : { key: 'left', label: '移到左边', icon: <IconColumns size={15} /> },
      { type: 'divider' },
      { key: 'close', label: '关闭', icon: <IconX size={15} /> },
      { key: 'others', label: '关闭其他', disabled: tabsOf(tabs, t.group).length < 2 }
    ],
    onClick: ({ key, domEvent }) => {
      domEvent.stopPropagation()
      setMenuFor(null)
      if (key === 'right') props.onMoveToGroup(t.path, 1)
      else if (key === 'left') props.onMoveToGroup(t.path, 0)
      else if (key === 'close') props.onClose(t.path)
      else if (key === 'others') props.onCloseOthers(t.path)
    }
  })

  const isReadme = (t: EditorTab): boolean =>
    !!info && t.kind === 'markdown' && parentDir(t.path) === dir && README_RE.test(baseName(t.path))
  const previewing = (t: EditorTab): boolean => isReadme(t) && !editing.has(t.path) && !isDirty(t)

  if (!tabs.length) {
    return (
      <section ref={sectionRef} className={styles.editor} aria-label="编辑区" {...fileDrop.handlers}>
        <div className={styles.none}>
          {props.empty ?? (
            <>
              <IconFileEmpty size={36} className={styles.noneIcon} />
              从左边选一个文件打开
            </>
          )}
          {zoneOverlay(true)}
        </div>
      </section>
    )
  }

  const current = tabs.find((t) => t.path === active)

  const body = (t: EditorTab): React.ReactNode => {
    const reading = { position: props.positionOf(t.path), onPosition: (p: ReadingPosition) => props.onPosition(t.path, p) }
    if (t.error)
      return (
        <div className={styles.center}>
          <IconAlertTriangle size={28} className={styles.errorIcon} />
          <span className={styles.centerTitle}>无法打开这个文件</span>
          <span className={styles.centerText}>{t.error}</span>
        </div>
      )
    if (!t.kind)
      return (
        <div className={styles.center}>
          <Spin />
        </div>
      )
    switch (t.kind) {
      case 'markdown':
        if (info && previewing(t))
          return (
            <ReadmeView
              markdown={t.text}
              linkBase={linkBaseOf(courseId, t.path)}
              docPath={t.path}
              onOpenFile={props.onOpenFile}
              publishedAt={info.publishedAt}
              deadline={info.deadline}
              deadlineText={info.deadlineText}
              recognized={info.deadlineSource === 'ai' || info.deadlineSource === 'regex'}
              onEdit={() => setEditing((s) => new Set(s).add(t.path))}
              {...reading}
            />
          )
        if (md.modes[t.group] === 'source')
          return (
            <MarkdownSourceEditor
              key={`${t.revision}-source`}
              group={t.group}
              value={t.text}
              linkBase={linkBaseOf(courseId, t.path)}
              docPath={t.path}
              onOpenFile={props.onOpenFile}
              assetsDir={assetsDirOf(t.path)}
              onChange={(v) => props.onChange(t.path, v)}
              uploadImage={(file) => props.uploadImage(t.path, file)}
              toolbarEnd={modeSwitch(t.group)}
              registerApplier={(a) => props.registerApplier?.(t.path, a)}
              {...reading}
            />
          )
        return (
          <MarkdownEditor
            key={t.revision}
            value={t.text}
            linkBase={linkBaseOf(courseId, t.path)}
            docPath={t.path}
            onOpenFile={props.onOpenFile}
            assetsDir={assetsDirOf(t.path)}
            onChange={(v) => props.onChange(t.path, v)}
            onEdited={() => props.onEdited(t.path)}
            uploadImage={(file) => props.uploadImage(t.path, file)}
            registerGetter={(g) => props.registerGetter(t.path, g)}
            registerApplier={(a) => props.registerApplier?.(t.path, a)}
            toolbarEnd={modeSwitch(t.group)}
            {...reading}
          />
        )
      case 'text':
        return (
          <CodeEditor
            key={t.revision}
            path={t.path}
            value={t.text}
            onChange={(v) => props.onChange(t.path, v)}
            onCursor={(cursor) => patchMeta(t.path, { cursor })}
            registerApplier={(a) => props.registerApplier?.(t.path, a)}
            {...reading}
          />
        )
      default:
        return (
          <FilePreview
            kind={t.kind}
            url={toFileUrl(courseId, t.path)}
            name={baseName(t.path)}
            size={t.size ?? props.sizeOf(t.path)}
            note={t.notUtf8 ? '这个文件不是 UTF-8 编码，在这里会显示成乱码，保存后原来的内容就没了，所以不能在这里编辑。可以用别的程序另存成 UTF-8 再打开' : undefined}
            onOpenExternal={() => props.onOpenExternal(t.path)}
            onReveal={() => props.onReveal(t.path)}
            onMeta={(m) => patchMeta(t.path, m)}
            {...reading}
          />
        )
    }
  }

  /** 状态栏左边：保存状态；预览类文件显示文件信息 */
  const statusLeft = (t: EditorTab): React.ReactNode => {
    if (t.error || !t.kind) return null
    if (previewing(t)) return <span>预览中 · 点「编辑」可以修改</span>
    if (isTextTab(t)) {
      if (t.saving) return <span>正在保存…</span>
      if (isDirty(t))
        return (
          <button type="button" className={styles.unsaved} onClick={props.onSave} title="点击保存">
            <span className={styles.unsavedDot} aria-hidden="true" />
            {t.failed ? '没存上，点这里再试' : props.autosave ? '未保存，停下来会自动保存' : `未保存（${SAVE_KEY} 保存）`}
          </button>
        )
      return (
        <span className={styles.saved}>
          <IconCheck size={13} className={styles.savedIcon} />
          已保存
        </span>
      )
    }
    const m = meta[t.path] ?? {}
    const size = t.size ?? props.sizeOf(t.path)
    const parts = [
      extOf(t.path).toUpperCase() || '文件',
      m.width && m.height ? `${m.width} × ${m.height}` : null,
      m.duration && Number.isFinite(m.duration) ? formatDuration(m.duration) : null,
      size !== undefined ? formatSize(size) : null
    ].filter(Boolean)
    return <span>{parts.join(' · ')}</span>
  }

  const statusRight = (t: EditorTab): React.ReactNode => {
    if (t.error || !t.kind) return null
    if (t.kind === 'markdown')
      return (
        <>
          <span>{t.text.replace(/\s/g, '').length} 字</span>
          <span>Markdown</span>
        </>
      )
    if (t.kind === 'text') {
      const c = meta[t.path]?.cursor
      const table = fileKindOf(t.path) === 'table'
      return (
        <>
          {c && (
            <span>
              第 {c.line} 行，第 {c.col} 列
            </span>
          )}
          {table && <span>共 {c?.lines ?? t.text.split('\n').length} 行</span>}
          <span>{languageName(t.path)} · UTF-8</span>
        </>
      )
    }
    return null
  }

  /** 一栏的标签栏：标签（拖动换顺序、右键菜单），左边那栏最后有「向右拆分」 */
  const bar = (g: Group): React.ReactNode => {
    const list = tabsOf(tabs, g)
    const gap = drag?.target && 'gap' in drag.target && drag.target.group === g ? drag.target.gap : null
    return (
      <div
        className={cx(styles.bar, split && focused !== g && styles.barIdle)}
        style={{ gridColumn: g ? 3 : 1 }}
        onPointerDownCapture={() => props.onFocusGroup(g)}
        onFocusCapture={() => props.onFocusGroup(g)}
      >
        <div
          ref={(el) => {
            barRefs.current[g] = el
          }}
          role="tablist"
          aria-label={g ? '右边打开的文件' : '打开的文件'}
          className={cx(styles.tabs, drag && styles.tabsDragging)}
        >
          {list.map((t, i) => {
            const on = t.path === actives[g]
            const dirty = isDirty(t)
            const name = baseName(t.path)
            const kind = fileKindOf(name)
            const Icon = TAB_ICON[kind]
            return (
              <Dropdown
                key={t.path}
                trigger={['contextMenu']}
                menu={menuOf(t)}
                open={menuFor?.path === t.path && menuFor.group === g}
                onOpenChange={(open) => {
                  if (open) return setMenuFor({ path: t.path, group: g, back: focusOn(t.path) })
                  if (menuFor?.path === t.path && menuFor.back) refocus.current = { path: t.path, group: g }
                  setMenuFor((m) => (m?.path === t.path ? null : m))
                }}
                autoFocus
                classNames={{ root: styles.menu }}
              >
                <div
                  data-tab-path={t.path}
                  className={cx(
                    styles.tab,
                    on && styles.tabOn,
                    dirty && styles.tabDirty,
                    drag?.path === t.path && styles.tabDragged,
                    gap === i && styles.dropBefore,
                    gap === list.length && i === list.length - 1 && styles.dropAfter
                  )}
                  onPointerDown={(e) => onTabPointerDown(e, t.path, g)}
                  // 右键不把焦点放到标签上：标签被标签栏挡住一半时，聚焦会让标签栏滚一下，跟着鼠标位置出来的菜单一滚就收起来了
                  onMouseDown={(e) => e.button === 2 && e.preventDefault()}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    title={t.path}
                    className={styles.tabBtn}
                    // 有焦点时被拿掉了（挪到另一栏、关掉了）：换好后把焦点放回这个标签（见 refocus）
                    ref={(el) => () => {
                      if (el && el === document.activeElement) refocus.current = { path: t.path, group: g }
                    }}
                    onClick={() => props.onActivate(t.path)}
                    onAuxClick={(e) => e.button === 1 && props.onClose(t.path)}
                    onKeyDown={(e) => {
                      // Shift+F10 / 菜单键打开右键菜单，开在标签下面：在标签的左下角假装右键一下（右键菜单开在点的地方；
                      // 直接打开的话开在这个标签上次右键点的地方，标签挪过位置之后就对不上了）
                      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
                      e.preventDefault()
                      const tab = e.currentTarget.parentElement!
                      const r = tab.getBoundingClientRect()
                      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom }))
                    }}
                  >
                    <Icon size={15} className={cx(styles.tabIcon, styles[`kind_${kind}`])} />
                    <span className={styles.tabName}>{name}</span>
                  </button>
                  {dirty && <span role="img" aria-label="未保存" title={`未保存（${SAVE_KEY} 保存）`} className={styles.dot} />}
                  <button
                    type="button"
                    data-tab-close
                    className={styles.close}
                    aria-label={`关闭 ${name}`}
                    title="关闭"
                    onClick={() => props.onClose(t.path)}
                  >
                    <IconX size={13} />
                  </button>
                </div>
              </Dropdown>
            )
          })}
        </div>
        {g === 0 && (
          <IconButton
            label={`向右拆分（${SPLIT_KEY}）`}
            size={28}
            className={styles.splitBtn}
            disabled={!actives[0] || !props.canOpenRight(actives[0])}
            onClick={() => actives[0] && props.onMoveToGroup(actives[0], 1)}
          >
            <IconColumns size={16} />
          </IconButton>
        )}
      </div>
    )
  }

  return (
    <section ref={sectionRef} className={cx(styles.editor, drag && styles.dragging)} aria-label="编辑区" {...fileDrop.handlers}>
      <div ref={barsRef} className={cx(styles.bars, groups.moving && styles.groupsMoving)} style={{ gridTemplateColumns: divider.columns }}>
        {bar(0)}
        <span className={styles.barGap} />
        {rightBar && bar(1)}
      </div>
      <div
        ref={bodyRef}
        className={cx(styles.body, groups.moving && styles.groupsMoving)}
        style={{ gridTemplateColumns: divider.columns }}
        onTransitionEnd={groups.onTransitionEnd}
      >
        {/* 按路径排、和标签栏上的顺序无关：拖动换顺序、挪到另一栏时编辑区的节点不挪动（挪动会让 Markdown 滚回顶上、PDF 重新载入），只换它在哪一列 */}
        {[...tabs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((t) => (
          <div
            key={t.path}
            data-pane={t.path}
            data-group={t.group}
            // 另一栏（焦点不在的那栏）的编辑器：焦点不在编辑器里时按 ⌘F 不归它管（findReplace.ts 的 ownsFindKey）
            data-group-idle={split && t.group !== focused ? '' : undefined}
            className={styles.pane}
            style={{ display: t.path === actives[t.group] ? 'flex' : 'none', gridColumn: t.group ? '3 / 4' : '1 / 2' }}
            onPointerDownCapture={() => props.onFocusGroup(t.group)}
            onFocusCapture={() => props.onFocusGroup(t.group)}
          >
            {body(t)}
          </div>
        ))}
        {rightBar && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整两栏的宽度"
            aria-valuenow={Math.round(props.splitRatio * 100)}
            aria-valuemin={20}
            aria-valuemax={80}
            tabIndex={split ? 0 : -1}
            className={styles.groupHandle}
            onPointerDown={divider.onDividerDown}
            onKeyDown={divider.onDividerKey}
          >
            <span className={styles.groupHandleLine} />
          </div>
        )}
        {zoneOverlay(false)}
      </div>
      {current && (
        <div className={styles.status}>
          {statusLeft(current)}
          <span className={styles.grow} />
          {statusRight(current)}
        </div>
      )}
    </section>
  )
}
