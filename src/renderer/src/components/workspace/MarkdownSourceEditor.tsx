import { useEffect, useMemo, useRef, useState } from 'react'
import { syntaxTree } from '@codemirror/language'
import { Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin } from '@codemirror/view'
import type { ReadingPosition } from '@shared/types'
import { clampRatio, useMarkdownPrefs, type MarkdownMode } from '../../hooks/useMarkdownPrefs'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { useFeedback } from '../../lib/feedback'
import { cx } from '../../ui/format'
import { IconCheckCircle, IconChevronDown, IconEye, IconPencil, IconTable } from '../../ui/icons'
import CodeEditor from './CodeEditor'
import { IconBold, IconCode, IconHeading, IconImagePlus, IconList, IconSigma } from './icons'
import MarkdownPreview from './MarkdownPreview'
import { blockLines, luteForLines, syncScroll, type BlockLines, type ScrollSync } from './markdownScrollSync'
import {
  BOLD_ACROSS_TIP,
  boldEdit,
  eolOf,
  fromLf,
  HARD_BREAK,
  headingEdit,
  imageMarkdown,
  listEdit,
  mathEdit,
  replaceEdit,
  tableEdit,
  toLf,
  type ListKind,
  type SourceEdit
} from './markdownSource'
import styles from './MarkdownEditor.module.css'
import s from './MarkdownSourceEditor.module.css'

interface Props {
  /** 初始内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  /** 这个 md 在仓库里的路径：链接里的相对路径相对它所在的文件夹 */
  docPath: string
  /** 点了预览里指向仓库里文件的链接（仓库内路径） */
  onOpenFile(path: string): void
  /** 图片保存的位置，如 assignment-03/assets/（拖入图片时的提示） */
  assetsDir: string
  /** 每次改动马上报告（没有即时渲染模式那样的延迟，不用注册取值函数） */
  onChange(value: string): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
  /** 上次读到哪：打开时滚回去（见 CodeEditor） */
  position?: ReadingPosition | null
  onPosition?(p: ReadingPosition): void
  /** 工具条最右边放的东西（「即时渲染 | 源码 + 预览」） */
  toolbarEnd?: React.ReactNode
}

/** 停止打字这么久后预览才跟着画（每个字都画一遍太费） */
const PREVIEW_DELAY = 250
/** 编辑区窄于这么宽时预览放到原文下面（和 MarkdownSourceEditor.module.css 的容器查询一样） */
const STACK_WIDTH = 560
/** 拖动条用方向键调一次多少 */
const RATIO_STEP = 0.05

const HEADINGS = [
  { level: 1, label: '一级标题' },
  { level: 2, label: '二级标题' },
  { level: 3, label: '三级标题' }
]
const LISTS: { type: ListKind; label: string }[] = [
  { type: 'list', label: '无序列表' },
  { type: 'ordered-list', label: '有序列表' },
  { type: 'check', label: '任务列表' }
]
/** 这些地方的 ⇧↵ 是普通的换行（和即时渲染一样）：交给 CodeMirror */
const PLAIN_BREAK = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock'])

const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/** 把改动放进编辑器（记一步撤销），光标滚进来，焦点回到编辑器 */
function apply(view: EditorView, e: SourceEdit): void {
  view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.anchor, head: e.head }, scrollIntoView: true, userEvent: 'input' })
  view.focus()
}

/** ⇧↵：行末两个空格再换行（不分段）；代码块、HTML 块里不管 */
function hardBreak(view: EditorView): boolean {
  const { state } = view
  const at = syntaxTree(state).resolveInner(state.selection.main.head, -1)
  for (let n: typeof at | null = at; n; n = n.parent) if (PLAIN_BREAK.has(n.name)) return false
  view.dispatch(state.update(state.replaceSelection(HARD_BREAK), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

const MODES: { mode: MarkdownMode; label: string; title: string; Icon: typeof IconPencil }[] = [
  { mode: 'ir', label: '即时渲染', title: '即时渲染：边写边显示排好的样子', Icon: IconPencil },
  { mode: 'source', label: '源码 + 预览', title: '源码 + 预览：左边写 Markdown 原文，右边看效果', Icon: IconCode }
]

/** 「即时渲染 | 源码 + 预览」：放在两种编辑器工具条的最右边，所有 Markdown 标签一起换 */
export function MarkdownModeSwitch({ mode, onChange }: { mode: MarkdownMode; onChange(mode: MarkdownMode): void }): React.JSX.Element {
  return (
    <div role="group" aria-label="编辑模式" className={s.modes}>
      {MODES.map((m) => (
        <button
          key={m.mode}
          type="button"
          data-md-mode={m.mode}
          className={cx(s.mode, m.mode === mode && s.modeOn)}
          aria-pressed={m.mode === mode}
          aria-label={m.label}
          title={m.title}
          onClick={() => onChange(m.mode)}
        >
          <m.Icon size={14} />
          <span className={s.modeLabel}>{m.label}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * 源码 + 预览：左边是 Markdown 原文（CodeMirror：语法高亮、自动换行、中文的查找面板），右边是实时预览（停顿一下再画，只换变了的块），两边按块一起滚。
 * 保存的就是原文里的字，一个字节都不改（\r\n 的文件照样是 \r\n）。工具条和即时渲染模式的一样，按钮往原文里插 Markdown 记号；⇧↵ 是行末两个空格再换行。
 * 图片（选文件、粘贴、拖进来）和即时渲染一样存到 assets/。编辑区窄时预览放到原文下面；「预览」按钮收起 / 展开预览，中间的拖动条调宽度（记在本机）
 */
export default function MarkdownSourceEditor(props: Props): React.JSX.Element {
  const latest = useRef(props)
  latest.current = props
  const feedback = useFeedback()
  const feedbackRef = useRef(feedback)
  feedbackRef.current = feedback
  const prefs = useMarkdownPrefs()
  // 文件原来用哪种换行：编辑器里都是 \n，报告出去时换回来（见 toLf / fromLf）
  const [eol] = useState(() => eolOf(props.value))
  const doc = toLf(props.value)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [view, setView] = useState<EditorView | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const [menu, setMenu] = useState<'heading' | 'list' | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  // 图片存到了哪（on：显示着；收起时淡出，字留到放完）
  const [saved, setSaved] = useState<{ path: string; on: boolean } | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(savedTimer.current), [])
  // 菜单、拖入图片的提示、图片存好的提示：出现时淡入，消失时淡出后再拿掉
  const headingMenu = useOpenMotion(menu === 'heading')
  const listMenu = useOpenMotion(menu === 'list')
  const dropHint = useOpenMotion(dragging)
  const savedHint = useOpenMotion(!!saved?.on)

  // 预览画的内容：停顿一下再跟上
  const [shown, setShown] = useState(doc)
  const shownRef = useRef(shown)
  shownRef.current = shown
  useEffect(() => {
    const timer = setTimeout(() => setShown(doc), PREVIEW_DELAY)
    return () => clearTimeout(timer)
  }, [doc])

  /** 保存图片，插到光标那里（at：拖进来时松开的地方）；和即时渲染模式一样提示存到了哪 */
  const insertImages = async (files: File[], at?: number): Promise<void> => {
    const images = files.filter((f) => f.type.startsWith('image/'))
    if (!images.length) {
      feedbackRef.current.warning('只能插入图片')
      return
    }
    let pos = at
    for (const file of images) {
      const rel = await latest.current.uploadImage(file)
      const v = viewRef.current
      if (!rel || !v) continue
      const sel = pos === undefined ? v.state.selection.main : { anchor: Math.min(pos, v.state.doc.length), head: Math.min(pos, v.state.doc.length) }
      apply(v, replaceEdit(sel, imageMarkdown(rel)))
      // 下一张接在这一张后面（光标那里）
      pos = undefined
      clearTimeout(savedTimer.current)
      setSaved({ path: decodeURI(rel), on: true })
      savedTimer.current = setTimeout(() => setSaved((x) => x && { ...x, on: false }), 3000)
    }
  }
  const insertRef = useRef(insertImages)
  insertRef.current = insertImages

  /** 加粗：选中的跨了几段时不加，给个提示 */
  const bold = (v: EditorView): void => {
    const edit = boldEdit(v.state.doc.toString(), v.state.selection.main)
    if (edit) apply(v, edit)
    else feedbackRef.current.warning(BOLD_ACROSS_TIP)
  }
  const boldRef = useRef(bold)
  boldRef.current = bold

  // 只建一次（CodeEditor 要求扩展的引用不变）：里面用到的都从 ref 取最新的
  const extensions = useMemo<Extension[]>(
    () => [
      // 长段落（中文没有空格）自动换行，不横向滚动
      EditorView.lineWrapping,
      ViewPlugin.define((v) => {
        viewRef.current = v
        setView(v)
        return {
          destroy: () => {
            if (viewRef.current === v) viewRef.current = null
          }
        }
      }),
      // 粘贴、拖进来的图片存到 assets/（CodeMirror 自己会把拖进来的文件当文字读进来）；粘贴的不是图片、但有文字时照常粘贴文字
      EditorView.domEventHandlers({
        paste(e) {
          const files = Array.from(e.clipboardData?.files ?? [])
          if (!files.length || (!files.some((f) => f.type.startsWith('image/')) && e.clipboardData?.getData('text/plain'))) return false
          e.preventDefault()
          void insertRef.current(files)
          return true
        },
        drop(e, v) {
          const files = Array.from(e.dataTransfer?.files ?? [])
          if (!files.length) return false
          e.preventDefault()
          void insertRef.current(files, v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? undefined)
          return true
        }
      }),
      Prec.high(
        keymap.of([
          { key: 'Shift-Enter', run: hardBreak },
          {
            key: 'Mod-b',
            run: (v) => {
              boldRef.current(v)
              return true
            }
          },
          // 和即时渲染一样 ⌥⌘1–6 是标题
          ...[1, 2, 3, 4, 5, 6].map((level) => ({
            key: `Mod-Alt-${level}`,
            run: (v: EditorView) => {
              apply(v, headingEdit(v.state.doc.toString(), v.state.selection.main, level))
              return true
            }
          }))
        ])
      )
    ],
    []
  )

  // 点菜单外面或按 Esc 关闭格式菜单
  useEffect(() => {
    if (!menu) return
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && e.target instanceof Element && e.target.closest(`.${styles.menuWrap}`)) return
      setMenu(null)
    }
    document.addEventListener('mousedown', close, true)
    document.addEventListener('keydown', close, true)
    return () => {
      document.removeEventListener('mousedown', close, true)
      document.removeEventListener('keydown', close, true)
    }
  }, [menu])

  /** 工具条按钮：拿编辑器里的原文和选区算出改动，放进去 */
  const edit = (make: (doc: string, v: EditorView) => SourceEdit): void => {
    const v = viewRef.current
    setMenu(null)
    if (v) apply(v, make(v.state.doc.toString(), v))
  }
  // 工具条按钮不抢编辑器的焦点和选区
  const keep = (e: React.MouseEvent): void => e.preventDefault()

  // ---- 预览、两边一起滚 ----
  const motion = useOpenMotion(prefs.preview)
  const [previewEl, setPreviewEl] = useState<HTMLDivElement | null>(null)
  /** 预览里放顶层块的元素（画好之后才有） */
  const articleRef = useRef<HTMLElement | null>(null)
  /** 预览现在的内容每块是第几行（空闲时算） */
  const linesRef = useRef<{ text: string; lines: BlockLines | null } | null>(null)
  const syncRef = useRef<ScrollSync | null>(null)
  const idle = useRef(0)
  useEffect(() => () => cancelIdleCallback(idle.current), [])
  useEffect(() => {
    if (!view || !previewEl) return
    const sync = syncScroll({ view, preview: previewEl, blocks: () => articleRef.current, lines: () => linesRef.current?.lines ?? null })
    syncRef.current = sync
    return () => {
      sync.stop()
      if (syncRef.current === sync) syncRef.current = null
      articleRef.current = null
    }
  }, [view, previewEl])

  /** 预览画好了：先按现在知道的对一次；这次的内容还没算每块在哪几行的话，空闲时算好再对一次 */
  const onRendered = (el: HTMLElement): void => {
    articleRef.current = el
    syncRef.current?.resync()
    const text = shownRef.current
    if (linesRef.current?.text === text) return
    cancelIdleCallback(idle.current)
    idle.current = requestIdleCallback(
      () => {
        const lute = luteForLines()
        if (!lute) return
        let lines: BlockLines | null = null
        try {
          lines = blockLines(lute, text)
        } catch (err) {
          // 找不到就按比例
          console.error('[markdown] blockLines', err)
        }
        linesRef.current = { text, lines }
        syncRef.current?.resync()
      },
      { timeout: 1000 }
    )
  }

  // 拖动条：编辑区窄、上下排的时候是横着的（看编辑区多宽，和 CSS 的容器查询一样）
  const [stacked, setStacked] = useState(false)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setStacked(entry.contentRect.width <= STACK_WIDTH))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const splitRef = useRef<HTMLDivElement>(null)
  const [resizing, setResizing] = useState(false)
  /** 拖的时候直接改 CSS 变量（不重新渲染），松开后记下来 */
  const onDividerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const split = splitRef.current
    if (e.button !== 0 || !split) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const r = split.getBoundingClientRect()
    const column = getComputedStyle(split).flexDirection === 'column'
    let ratio = prefs.ratio
    const move = (ev: PointerEvent): void => {
      ratio = clampRatio(column ? (ev.clientY - r.top) / r.height : (ev.clientX - r.left) / r.width)
      split.style.setProperty('--ss-md-ratio', String(ratio))
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      document.body.style.cursor = ''
      setResizing(false)
      prefs.set({ ratio })
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    document.body.style.cursor = column ? 'row-resize' : 'col-resize'
    setResizing(true)
  }
  const onDividerKey = (e: React.KeyboardEvent): void => {
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0
    if (!dir) return
    e.preventDefault()
    prefs.set({ ratio: clampRatio(prefs.ratio + dir * RATIO_STEP) })
  }

  return (
    <div
      ref={wrapRef}
      className={styles.wrap}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current++
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(false)
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault()
      }}
      onDropCapture={() => {
        dragDepth.current = 0
        setDragging(false)
      }}
      // 拖到预览、工具条上（不是原文里）：插在光标那里
      onDrop={(e) => {
        if (!hasFiles(e) || e.defaultPrevented) return
        e.preventDefault()
        void insertImages(Array.from(e.dataTransfer.files))
      }}
    >
      <div role="toolbar" aria-label="格式" className={styles.toolbar}>
        <div className={styles.menuWrap}>
          <button
            type="button"
            className={styles.tool}
            aria-haspopup="menu"
            aria-expanded={menu === 'heading'}
            disabled={!view}
            onMouseDown={keep}
            onClick={() => setMenu(menu === 'heading' ? null : 'heading')}
            aria-label="标题"
            title="标题"
          >
            <IconHeading size={15} />
            <span className={styles.label}>标题</span>
            <IconChevronDown size={12} className={styles.caret} />
          </button>
          {headingMenu.shown && (
            <div
              role="menu"
              aria-label="标题"
              className={cx(styles.menu, s.pop, menu !== 'heading' && s.popOut)}
              inert={menu !== 'heading'}
              onTransitionEnd={headingMenu.onTransitionEnd}
            >
              {HEADINGS.map((h) => (
                <button
                  key={h.level}
                  type="button"
                  role="menuitem"
                  className={cx(styles.menuItem, styles[`h${h.level}`])}
                  onMouseDown={keep}
                  onClick={() => edit((d, v) => headingEdit(d, v.state.selection.main, h.level))}
                >
                  {h.label}
                  <span className={styles.menuKey}>⌥⌘{h.level}</span>
                </button>
              ))}
              <button type="button" role="menuitem" className={styles.menuItem} onMouseDown={keep} onClick={() => edit((d, v) => headingEdit(d, v.state.selection.main, null))}>
                正文
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className={styles.tool}
          disabled={!view}
          onMouseDown={keep}
          onClick={() => viewRef.current && bold(viewRef.current)}
          aria-label="加粗"
          title="加粗（⌘B）"
        >
          <IconBold size={14} />
          <span className={styles.label}>加粗</span>
        </button>
        <div className={styles.menuWrap}>
          <button
            type="button"
            className={styles.tool}
            aria-haspopup="menu"
            aria-expanded={menu === 'list'}
            disabled={!view}
            onMouseDown={keep}
            onClick={() => setMenu(menu === 'list' ? null : 'list')}
            aria-label="列表"
            title="列表"
          >
            <IconList size={15} />
            <span className={styles.label}>列表</span>
            <IconChevronDown size={12} className={styles.caret} />
          </button>
          {listMenu.shown && (
            <div
              role="menu"
              aria-label="列表"
              className={cx(styles.menu, s.pop, menu !== 'list' && s.popOut)}
              inert={menu !== 'list'}
              onTransitionEnd={listMenu.onTransitionEnd}
            >
              {LISTS.map((l) => (
                <button
                  key={l.type}
                  type="button"
                  role="menuitem"
                  className={styles.menuItem}
                  onMouseDown={keep}
                  onClick={() => edit((d, v) => listEdit(d, v.state.selection.main, l.type))}
                >
                  {l.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <span className={styles.divider} aria-hidden="true" />
        <button
          type="button"
          className={styles.tool}
          disabled={!view}
          onMouseDown={keep}
          onClick={() => edit((d, v) => mathEdit(d, v.state.selection.main))}
          aria-label="公式"
          title="公式"
        >
          <IconSigma size={14} />
          <span className={styles.label}>公式</span>
        </button>
        <button
          type="button"
          className={styles.tool}
          disabled={!view}
          onMouseDown={keep}
          onClick={() => edit((d, v) => tableEdit(d, v.state.selection.main))}
          aria-label="表格"
          title="表格"
        >
          <IconTable size={15} />
          <span className={styles.label}>表格</span>
        </button>
        <button type="button" className={styles.tool} disabled={!view} onMouseDown={keep} onClick={() => fileRef.current?.click()} aria-label="图片" title="插入图片">
          <IconImagePlus size={15} />
          <span className={styles.label}>图片</span>
        </button>
        <span className={styles.grow} />
        <span className={styles.hint}>粘贴或拖入的图片会存到 assets/</span>
        <button
          type="button"
          className={cx(styles.tool, s.toggle, prefs.preview && s.toolOn)}
          onMouseDown={keep}
          onClick={() => prefs.set({ preview: !prefs.preview })}
          aria-pressed={prefs.preview}
          aria-label="预览"
          title={prefs.preview ? '收起预览' : '显示预览'}
        >
          <IconEye size={15} />
          <span className={styles.label}>预览</span>
        </button>
        {props.toolbarEnd}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length) void insertImages(files)
        }}
      />

      <div
        ref={splitRef}
        className={cx(s.split, !prefs.preview && s.previewOff, resizing && s.resizing)}
        style={{ '--ss-md-ratio': prefs.ratio } as React.CSSProperties}
      >
        <div className={s.source} onTransitionEnd={motion.onTransitionEnd}>
          <CodeEditor
            path={props.docPath}
            value={doc}
            onChange={(v) => latest.current.onChange(fromLf(v, eol))}
            extensions={extensions}
            position={props.position}
            onPosition={props.onPosition}
          />
        </div>
        {motion.shown && (
          <>
            <div
              role="separator"
              aria-orientation={stacked ? 'horizontal' : 'vertical'}
              aria-label="拖动调整原文和预览的大小"
              aria-valuenow={Math.round(prefs.ratio * 100)}
              aria-valuemin={20}
              aria-valuemax={80}
              tabIndex={prefs.preview ? 0 : -1}
              className={s.divider}
              onPointerDown={onDividerDown}
              onKeyDown={onDividerKey}
            >
              <span className={s.dividerLine} />
            </div>
            <div
              ref={setPreviewEl}
              role="region"
              aria-label="预览"
              className={cx(s.preview, motion.moving && prefs.preview && s.previewIn)}
              inert={!prefs.preview}
            >
              <MarkdownPreview incremental markdown={shown} linkBase={props.linkBase} docPath={props.docPath} onOpenFile={props.onOpenFile} onRendered={onRendered} />
            </div>
          </>
        )}
      </div>

      {dropHint.shown && (
        <div className={cx(styles.drop, s.fade, !dragging && s.fadeOut)} aria-hidden="true" onTransitionEnd={dropHint.onTransitionEnd}>
          <span className={styles.dropIcon}>
            <IconImagePlus size={24} />
          </span>
          <span className={styles.dropTitle}>松开鼠标，插入图片</span>
          <span className={styles.dropText}>会保存到 {props.assetsDir}，并插入到光标位置</span>
        </div>
      )}
      {savedHint.shown && saved && (
        <div className={cx(styles.saved, s.fade, !saved.on && s.fadeOut)} role="status" onTransitionEnd={savedHint.onTransitionEnd}>
          <IconCheckCircle size={14} className={styles.savedIcon} />
          图片已保存到 <code className={styles.savedPath}>{saved.path}</code>
        </div>
      )}
    </div>
  )
}
