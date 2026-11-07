import { useEffect, useRef, useState } from 'react'
import { Spin } from 'antd'
import type { AssignmentInfo, ReadingPosition } from '@shared/types'
import { toFileUrl } from '@shared/fileUrl'
import { baseName, extOf, formatSize, parentDir } from '../../hooks/fileKind'
import { isDirty, isTextTab, type EditorTab, type ValueGetter } from '../../hooks/useEditorTabs'
import { useMarkdownPrefs, type MarkdownMode } from '../../hooks/useMarkdownPrefs'
import { motionEase, motionMs } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import { fileKindOf, type FileKind } from '../../ui/gitStatus'
import { IconAlertTriangle, IconCheck, IconFile, IconFileText, IconImage, IconPlaySquare, IconTable, IconX } from '../../ui/icons'
import CodeEditor, { type CursorInfo } from './CodeEditor'
import { languageName } from './codeLanguage'
import FilePreview, { type PreviewMeta } from './FilePreview'
import { IconCode, IconFileEmpty } from './icons'
import MarkdownEditor from './MarkdownEditor'
import MarkdownSourceEditor, { MarkdownModeSwitch } from './MarkdownSourceEditor'
import ReadmeView from './ReadmeView'
import styles from './EditorTabs.module.css'

interface Props {
  courseId: string
  /** 作业文件夹 */
  dir: string
  info: AssignmentInfo
  tabs: EditorTab[]
  active: string | null
  onActivate(path: string): void
  onClose(path: string): void
  /** 拖动标签换顺序：放到第 gap 个空隙（0 = 最前面，tabs.length = 最后面；按拖动前的位置数） */
  onMove(path: string, gap: number): void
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

const SAVE_KEY = navigator.userAgent.includes('Mac') ? '⌘S' : 'Ctrl+S'
const README_RE = /^readme\.(md|markdown)$/i
/** 按下后横着移动超过这么多像素才算拖动，不然是点击 */
const DRAG_START = 5
/** 拖到标签栏左右两头这么宽的地方时，标签栏往那边滚（标签多到要横向滚动时） */
const DRAG_EDGE = 32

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

/**
 * 换 Markdown 编辑模式时的交叉淡化：编辑区现在的样子复制一份（静态的 DOM：点不到、读屏读不到、没有编辑器在后面跑）盖在上面淡出，
 * 新的编辑器在下面换好。滚动区复制出来都在最上面，滚到和原来一样的地方。系统设置了「减少动态效果」时不做
 */
function fadeOutSnapshot(pane: HTMLElement): void {
  const ms = motionMs('--ss-motion-fast')
  if (!ms || !pane.parentElement) return
  const ghost = pane.cloneNode(true) as HTMLElement
  ghost.inert = true
  ghost.setAttribute('aria-hidden', 'true')
  ghost.dataset.fading = ''
  ghost.style.pointerEvents = 'none'
  ghost.style.zIndex = '1'
  pane.parentElement.appendChild(ghost)
  const from = pane.querySelectorAll('*')
  const to = ghost.querySelectorAll('*')
  from.forEach((el, i) => {
    if (!el.scrollTop && !el.scrollLeft) return
    to[i].scrollTop = el.scrollTop
    to[i].scrollLeft = el.scrollLeft
  })
  const done = (): void => ghost.remove()
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: motionEase(), fill: 'forwards' }).finished.then(done, done)
}

/** 01:05 / 1:02:03 */
function formatDuration(sec: number): string {
  const s = Math.round(sec)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}

/** 中栏：标签栏 + 编辑区 + 底部状态栏。未激活的标签保持挂载，切换时不丢失编辑状态 */
export default function EditorTabs(props: Props): React.JSX.Element {
  const { courseId, dir, info, tabs, active } = props
  // 作业 README 默认只读预览，点「编辑」后才进入编辑器
  const [editing, setEditing] = useState<Set<string>>(() => new Set())
  const [meta, setMeta] = useState<Record<string, TabMeta>>({})
  const patchMeta = (path: string, m: TabMeta): void => setMeta((all) => ({ ...all, [path]: { ...all[path], ...m } }))
  // 标签多到需要横向滚动时，把当前标签滚进可见范围
  const barRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    barRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length])
  // 窗口变窄、旁边的栏变宽了也是
  const hasBar = tabs.length > 0
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const ro = new ResizeObserver(() => bar.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    ro.observe(bar)
    return () => ro.disconnect()
  }, [hasBar])
  // 正在拖动的标签，和松开后会放到的空隙（null = 原来的位置，不显示竖线）
  const [drag, setDrag] = useState<{ path: string; gap: number | null } | null>(null)
  const dragEnd = useRef<(() => void) | null>(null)
  useEffect(() => () => dragEnd.current?.(), [])

  // Markdown 的编辑模式（即时渲染 / 源码 + 预览）：所有 Markdown 标签一起换，记在本机
  const md = useMarkdownPrefs()
  const bodyRef = useRef<HTMLDivElement>(null)
  /** 换模式时焦点在「即时渲染 | 源码 + 预览」上：换好后放回新工具条的这个按钮上（旧的工具条整个换掉了） */
  const modeFocus = useRef(false)
  const switchMode = (mode: MarkdownMode): void => {
    if (mode === md.mode) return
    // 换掉编辑器之前先把还没报告的内容记到标签上（即时渲染的有约 1 秒延迟）：新的编辑器打开的是最新的内容，未保存照旧（撤销记录不带过去）
    props.onFlush()
    // 光标在两种编辑器里的数法不一样（编辑区里的字 / 原文里的位置），不放回去；滚到哪按比例换算（readingPosition.ts）
    for (const t of tabs) if (t.kind === 'markdown' && props.positionOf(t.path)?.caret) props.onPosition(t.path, { caret: undefined })
    // 看得见的那个标签（不算上次换模式还没淡出完的那一层）
    const pane = Array.from(bodyRef.current?.children ?? []).find(
      (el): el is HTMLElement => el instanceof HTMLElement && el.style.display !== 'none' && !('fading' in el.dataset)
    )
    if (pane) fadeOutSnapshot(pane)
    modeFocus.current = !!(document.activeElement instanceof Element && document.activeElement.closest('[data-md-mode]'))
    md.set({ mode })
  }
  useEffect(() => {
    if (!modeFocus.current) return
    modeFocus.current = false
    Array.from(bodyRef.current?.querySelectorAll<HTMLElement>(`[data-md-mode="${md.mode}"]`) ?? [])
      .find((el) => el.checkVisibility())
      ?.focus({ preventScroll: true })
  }, [md.mode])
  const modeSwitch = <MarkdownModeSwitch mode={md.mode} onChange={switchMode} />

  /** 在标签上按下：横着移动超过 DRAG_START 才开始拖动；拖动时竖线指示放到哪，松开时换位置，按 Esc 取消。关闭按钮、中键照旧 */
  const onTabPointerDown = (e: React.PointerEvent<HTMLElement>, path: string): void => {
    const bar = barRef.current
    if (e.button !== 0 || !bar || (e.target as Element).closest('[data-tab-close]')) return
    const startX = e.clientX
    let x = startX
    let moving = false
    /** 按了 Esc：不换位置，松开前也不再跟着动 */
    let cancelled = false
    let gap: number | null = null
    let frame = 0
    /** 指针在第几个空隙（按各标签的中线分）；放回原来的位置（它前后两个空隙）算 null */
    const update = (): void => {
      const els = [...bar.querySelectorAll<HTMLElement>('[data-tab-path]')]
      const from = els.findIndex((el) => el.dataset.tabPath === path)
      let g = els.findIndex((el) => {
        const r = el.getBoundingClientRect()
        return x < r.left + r.width / 2
      })
      if (g < 0) g = els.length
      const next = from < 0 || g === from || g === from + 1 ? null : g
      if (next === gap) return
      gap = next
      setDrag({ path, gap })
    }
    // 拖到两头时一直往那边滚，边滚边更新竖线的位置
    const autoScroll = (): void => {
      const r = bar.getBoundingClientRect()
      const step = x < r.left + DRAG_EDGE ? -8 : x > r.right - DRAG_EDGE ? 8 : 0
      if (step) {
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
      if (!moving) {
        if (Math.abs(x - startX) < DRAG_START) return
        moving = true
        document.body.style.cursor = 'grabbing'
        setDrag({ path, gap: null })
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
        if (!cancelled && gap !== null) props.onMove(path, gap)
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

  const isReadme = (t: EditorTab): boolean =>
    t.kind === 'markdown' && parentDir(t.path) === dir && README_RE.test(baseName(t.path))
  const previewing = (t: EditorTab): boolean => isReadme(t) && !editing.has(t.path) && !isDirty(t)

  if (!tabs.length) {
    return (
      <section className={styles.editor} aria-label="编辑区">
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

  return (
    <section className={styles.editor} aria-label="编辑区">
      <div ref={barRef} role="tablist" aria-label="打开的文件" className={cx(styles.tabs, drag && styles.tabsDragging)}>
        {tabs.map((t, i) => {
          const on = t.path === active
          const dirty = isDirty(t)
          const name = baseName(t.path)
          const kind = fileKindOf(name)
          const Icon = TAB_ICON[kind]
          return (
            <div
              key={t.path}
              data-tab-path={t.path}
              className={cx(
                styles.tab,
                on && styles.tabOn,
                dirty && styles.tabDirty,
                drag?.path === t.path && styles.tabDragged,
                drag?.gap === i && styles.dropBefore,
                drag?.gap === tabs.length && i === tabs.length - 1 && styles.dropAfter
              )}
              onPointerDown={(e) => onTabPointerDown(e, t.path)}
            >
              <button
                type="button"
                role="tab"
                aria-selected={on}
                title={t.path}
                className={styles.tabBtn}
                onClick={() => props.onActivate(t.path)}
                onAuxClick={(e) => e.button === 1 && props.onClose(t.path)}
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
          )
        })}
      </div>
      <div ref={bodyRef} className={styles.body}>
        {/* 按路径排、和标签栏上的顺序无关：拖动换顺序时编辑区的节点不挪动（挪动会让 Markdown 滚回顶上、PDF 重新载入） */}
        {[...tabs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((t) => (
          <div key={t.path} className={styles.pane} style={{ display: t.path === active ? 'flex' : 'none' }}>
            {body(t)}
          </div>
        ))}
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
