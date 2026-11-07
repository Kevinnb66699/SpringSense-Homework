import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dropdown, Spin, type MenuProps } from 'antd'
import type { AssignmentInfo, ReadingPosition } from '@shared/types'
import { toFileUrl } from '@shared/fileUrl'
import { baseName, extOf, formatSize, parentDir } from '../../hooks/fileKind'
import { isDirty, isTextTab, tabsOf, type EditorTab, type Group, type ValueGetter } from '../../hooks/useEditorTabs'
import { useMarkdownMode } from '../../hooks/useMarkdownMode'
import { motionEase, motionMs, useOpenMotion } from '../../hooks/useOpenMotion'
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
  /** 作业文件夹 */
  dir: string
  info: AssignmentInfo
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
  registerGetter(path: string, getter: ValueGetter | null): void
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
/** 按下后横着移动超过这么多像素才算拖动，不然是点击 */
const DRAG_START = 5
/** 拖到标签栏左右两头这么宽的地方时，标签栏往那边滚（标签多到要横向滚动时） */
const DRAG_EDGE = 32
/** 分成两栏时每栏至少这么宽（拖动两栏中间的拖动条时） */
const GROUP_MIN = 280
/** 两栏中间的拖动条按一下方向键挪多少（比例） */
const RATIO_STEP = 0.05

/**
 * 拖动标签时松开会放到哪：标签栏里那一栏的第 gap 个空隙；或者编辑区上的一块（zone）——
 * half = 不分栏时编辑区的右半边（在右边打开），0 / 1 = 分栏时另一栏（挪过去，放到最后面）
 */
type DropTarget = { group: Group; gap: number } | { zone: 'half' | Group }

/** 两栏的列宽（标签栏那一行和编辑区用同一个）：不分栏时右边一栏是 0（展开 / 收起时在这两个样子之间过渡）。记着的比例不对时各一半 */
function columnsOf(split: boolean, ratio: number): string {
  const r = Number.isFinite(ratio) ? Math.min(0.8, Math.max(0.2, ratio)) : 0.5
  return split ? `minmax(0, ${r * 100}fr) 1px minmax(0, ${(1 - r) * 100}fr)` : 'minmax(0, 100fr) 0px minmax(0, 0fr)'
}

/** 左边一栏的比例：两栏都至少 GROUP_MIN 宽（编辑区太窄时各一半） */
function clampRatio(ratio: number, width: number): number {
  const min = Math.min(0.5, Math.max(0.2, GROUP_MIN / Math.max(width, 1)))
  return Math.max(min, Math.min(1 - min, ratio))
}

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
  const columns = columnsOf(split, props.splitRatio)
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
  // 正在拖动的标签，和松开后会放到哪（null = 原来的位置，不显示竖线）
  const [drag, setDrag] = useState<{ path: string; target: DropTarget | null } | null>(null)
  const dragEnd = useRef<(() => void) | null>(null)
  useEffect(() => () => dragEnd.current?.(), [])
  const live = useRef({ props, split })
  live.current = { props, split }
  // 拖到编辑区上时那一块的提示（「在右边打开」「移到左边」）：出现时淡入，消失时淡出后再拿掉
  const zone = drag?.target && 'zone' in drag.target ? drag.target.zone : null
  const zoneMotion = useOpenMotion(zone !== null)
  const lastZone = useRef<'half' | Group>('half')
  if (zone !== null) lastZone.current = zone
  // 右键菜单开在哪个标签上
  const [menuFor, setMenuFor] = useState<string | null>(null)

  // 挪到另一栏的标签（标签栏上的、编辑区）淡入
  const sectionRef = useRef<HTMLElement>(null)
  const lastGroups = useRef(new Map<string, Group>())
  useLayoutEffect(() => {
    const moved = tabs.filter((t) => (lastGroups.current.get(t.path) ?? t.group) !== t.group)
    lastGroups.current = new Map(tabs.map((t) => [t.path, t.group]))
    const ms = motionMs('--ss-motion-fast')
    if (!ms || !moved.length) return
    for (const t of moved)
      sectionRef.current
        ?.querySelectorAll(`[data-tab-path="${CSS.escape(t.path)}"], [data-pane="${CSS.escape(t.path)}"]`)
        .forEach((el) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: motionEase() }))
  }, [tabs])

  // Markdown 的编辑模式（即时渲染 / 源码 + 预览）：所有 Markdown 标签一起换，记在本机（见 useMarkdownMode）
  const bodyRef = useRef<HTMLDivElement>(null)
  const barsRef = useRef<HTMLDivElement>(null)
  const md = useMarkdownMode(bodyRef, props.onFlush)
  const modeSwitch = <MarkdownModeSwitch mode={md.mode} onChange={md.switchMode} />

  /**
   * 在标签上按下：横着移动超过 DRAG_START 才开始拖动；拖动时竖线指示放到标签栏里哪儿，拖到编辑区的右半边（分栏时另一栏）上显示「在右边打开」（「移到左边」），
   * 松开时换位置 / 挪过去，按 Esc 取消。关闭按钮、中键照旧
   */
  const onTabPointerDown = (e: React.PointerEvent<HTMLElement>, path: string, from: Group): void => {
    if (e.button !== 0 || !barRefs.current[from] || (e.target as Element).closest('[data-tab-close]')) return
    const startX = e.clientX
    let x = startX
    let y = e.clientY
    let moving = false
    /** 按了 Esc：不换位置，松开前也不再跟着动 */
    let cancelled = false
    let target: DropTarget | null = null
    /** 指针在哪一栏的标签栏上（不在标签栏上时是拖出来的那一栏）：拖到两头时滚它 */
    let scrolling: Group = from
    let frame = 0
    const inside = (el: Element | null | undefined): boolean => {
      const r = el?.getBoundingClientRect()
      return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    }
    /** 指针在 group 那一栏标签栏的第几个空隙（按各标签的中线分，只看横着的位置）；在原来那一栏里放回原来的位置（它前后两个空隙）算 null */
    const gapIn = (group: Group): DropTarget | null => {
      const els = [...(barRefs.current[group]?.querySelectorAll<HTMLElement>('[data-tab-path]') ?? [])]
      let g = els.findIndex((el) => {
        const r = el.getBoundingClientRect()
        return x < r.left + r.width / 2
      })
      if (g < 0) g = els.length
      if (group !== from) return { group, gap: g }
      const at = els.findIndex((el) => el.dataset.tabPath === path)
      return at < 0 || g === at || g === at + 1 ? null : { group, gap: g }
    }
    const update = (): void => {
      const { split: two, props: p } = live.current
      // 能不能挪到另一栏：左边只剩这一个标签时不能挪到右边（左边不能空着）
      const canMove = from === 1 || p.canOpenRight(path)
      const other: Group = from ? 0 : 1
      let next: DropTarget | null
      const overBar = ([0, 1] as const).find((g) => (g === 0 || two) && inside(barRefs.current[g]?.parentElement))
      scrolling = overBar ?? from
      if (overBar !== undefined) next = overBar === from || canMove ? gapIn(overBar) : null
      else if (inside(bodyRef.current)) {
        const r = bodyRef.current!.getBoundingClientRect()
        // 指针在哪一栏上（分栏时按右边那栏的左边分；不分栏时按编辑区的中线分）
        const right = two ? x >= (barRefs.current[1]?.parentElement?.getBoundingClientRect().left ?? r.right) : x >= r.left + r.width / 2
        if (!two) next = right && canMove ? { zone: 'half' } : gapIn(from)
        else next = (right ? 1 : 0) === other && canMove ? { zone: other } : gapIn(from)
      } else next = gapIn(from)
      if (JSON.stringify(next) === JSON.stringify(target)) return
      target = next
      setDrag({ path, target })
    }
    // 拖到标签栏两头时一直往那边滚，边滚边更新竖线的位置
    const autoScroll = (): void => {
      const bar = barRefs.current[scrolling]
      const r = bar?.getBoundingClientRect()
      const step = !r || (target && 'zone' in target) ? 0 : x < r.left + DRAG_EDGE ? -8 : x > r.right - DRAG_EDGE ? 8 : 0
      if (bar && step) {
        bar.scrollLeft += step
        update()
      }
      frame = requestAnimationFrame(autoScroll)
    }
    const onMove = (ev: PointerEvent): void => {
      // 在窗口外面松开的（没收到 pointerup）：不换位置
      if (!(ev.buttons & 1)) return end()
      if (cancelled) return
      x = ev.clientX
      y = ev.clientY
      if (!moving) {
        if (Math.abs(x - startX) < DRAG_START) return
        moving = true
        document.body.style.cursor = 'grabbing'
        setDrag({ path, target: null })
        frame = requestAnimationFrame(autoScroll)
      }
      update()
    }
    /** 拖动的样子收起来（松开、Esc、取消） */
    const stop = (): void => {
      cancelAnimationFrame(frame)
      if (!moving) return
      document.body.style.cursor = ''
      setDrag(null)
    }
    const end = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', onKey, true)
      dragEnd.current = null
      stop()
    }
    const onUp = (): void => {
      if (moving) {
        // 拖过了：松开后的 click 不算点了标签（Esc 取消之后也是）
        const swallow = (ev: MouseEvent): void => {
          ev.stopPropagation()
          ev.preventDefault()
        }
        window.addEventListener('click', swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', swallow, true), 0)
        const p = live.current.props
        if (cancelled || !target) {
          // 没放到别处
        } else if ('zone' in target) p.onMoveToGroup(path, target.zone === 'half' ? 1 : target.zone)
        else if (target.group === from) p.onMove(path, target.gap)
        else p.onMoveToGroup(path, target.group, target.gap)
      }
      end()
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || !moving || cancelled) return
      ev.preventDefault()
      ev.stopPropagation()
      cancelled = true
      stop()
    }
    dragEnd.current?.()
    dragEnd.current = end
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', onKey, true)
  }

  /** 拖动两栏中间的拖动条：拖的时候直接改两行的列宽（不重新渲染），松开后记下来 */
  const onDividerDown = (e: React.PointerEvent<HTMLElement>): void => {
    const body = bodyRef.current
    const bars = barsRef.current
    if (e.button !== 0 || !body || !bars) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const r = body.getBoundingClientRect()
    let ratio = props.splitRatio
    const move = (ev: PointerEvent): void => {
      ratio = clampRatio((ev.clientX - r.left) / r.width, r.width)
      body.style.gridTemplateColumns = bars.style.gridTemplateColumns = columnsOf(true, ratio)
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      document.body.style.cursor = ''
      props.onSplitRatio(ratio)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    document.body.style.cursor = 'col-resize'
  }
  const onDividerKey = (e: React.KeyboardEvent): void => {
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!dir) return
    e.preventDefault()
    props.onSplitRatio(clampRatio(props.splitRatio + dir * RATIO_STEP, bodyRef.current?.clientWidth ?? 0))
  }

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
    t.kind === 'markdown' && parentDir(t.path) === dir && README_RE.test(baseName(t.path))
  const previewing = (t: EditorTab): boolean => isReadme(t) && !editing.has(t.path) && !isDirty(t)

  if (!tabs.length) {
    return (
      <section ref={sectionRef} className={styles.editor} aria-label="编辑区">
        <div className={styles.none}>
          <IconFileEmpty size={36} className={styles.noneIcon} />
          从左边选一个文件打开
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
        if (previewing(t))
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
        if (md.mode === 'source')
          return (
            <MarkdownSourceEditor
              key={`${t.revision}-source`}
              value={t.text}
              linkBase={linkBaseOf(courseId, t.path)}
              docPath={t.path}
              onOpenFile={props.onOpenFile}
              assetsDir={`${dir}/assets/`}
              onChange={(v) => props.onChange(t.path, v)}
              uploadImage={(file) => props.uploadImage(t.path, file)}
              toolbarEnd={modeSwitch}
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
            assetsDir={`${dir}/assets/`}
            onChange={(v) => props.onChange(t.path, v)}
            onEdited={() => props.onEdited(t.path)}
            uploadImage={(file) => props.uploadImage(t.path, file)}
            registerGetter={(g) => props.registerGetter(t.path, g)}
            toolbarEnd={modeSwitch}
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
            未保存（{SAVE_KEY} 保存）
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
                open={menuFor === t.path}
                onOpenChange={(open) => setMenuFor(open ? t.path : null)}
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
                    onClick={() => props.onActivate(t.path)}
                    onAuxClick={(e) => e.button === 1 && props.onClose(t.path)}
                    onKeyDown={(e) => {
                      // Shift+F10 / 菜单键打开右键菜单
                      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
                      e.preventDefault()
                      setMenuFor(t.path)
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

  const shownZone = zone ?? lastZone.current
  return (
    <section ref={sectionRef} className={cx(styles.editor, drag && styles.dragging)} aria-label="编辑区">
      <div ref={barsRef} className={cx(styles.bars, groups.moving && styles.groupsMoving)} style={{ gridTemplateColumns: columns }}>
        {bar(0)}
        <span className={styles.barGap} />
        {rightBar && bar(1)}
      </div>
      <div
        ref={bodyRef}
        className={cx(styles.body, groups.moving && styles.groupsMoving)}
        style={{ gridTemplateColumns: columns }}
        onTransitionEnd={groups.onTransitionEnd}
      >
        {/* 按路径排、和标签栏上的顺序无关：拖动换顺序、挪到另一栏时编辑区的节点不挪动（挪动会让 Markdown 滚回顶上、PDF 重新载入），只换它在哪一列 */}
        {[...tabs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((t) => (
          <div
            key={t.path}
            data-pane={t.path}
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
            onPointerDown={onDividerDown}
            onKeyDown={onDividerKey}
          >
            <span className={styles.groupHandleLine} />
          </div>
        )}
        {zoneMotion.shown && (
          <div
            className={cx(styles.dropZone, shownZone === 'half' ? styles.zoneHalf : shownZone ? styles.zoneRight : styles.zoneLeft, zone === null && styles.dropZoneOut)}
            aria-hidden="true"
            data-drop-zone={shownZone === 0 ? 'left' : 'right'}
            onTransitionEnd={zoneMotion.onTransitionEnd}
          >
            <IconColumns size={22} />
            <span>{shownZone === 0 ? '移到左边' : '在右边打开'}</span>
          </div>
        )}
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
