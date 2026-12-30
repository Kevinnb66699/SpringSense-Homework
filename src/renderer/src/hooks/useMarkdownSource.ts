import { useEffect, useMemo, useRef, useState } from 'react'
import { syntaxTree } from '@codemirror/language'
import { Prec, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin } from '@codemirror/view'
import { blockLines, luteForLines, memoLute, syncScroll, type BlockLines, type ScrollSync } from '../components/workspace/markdownScrollSync'
import {
  boldEdit,
  breakEdit,
  eolOf,
  fromLf,
  headingEdit,
  imageMarkdown,
  linkEdit,
  listEdit,
  mathBlockOf,
  mathEdit,
  pastesImages,
  replaceEdit,
  tableEdit,
  tableRow,
  toLf,
  type BreakPlace,
  type ListKind,
  type SourceEdit,
  type SourceSel
} from '../components/workspace/markdownSource'
import { htmlMathSources, inInlineMath, mathConvert, OWN_COPY, ownCopy } from '../components/workspace/markdownPasteMath'
import { askPasteMath, pasteMathPref } from './usePasteMathPrompt'
import { useFeedback } from '../lib/feedback'
import { clampRatio, usePaneMarkdown } from './useMarkdownPrefs'

interface Options {
  /** 在编辑区哪一栏（0 = 左边，1 = 右边） */
  group: 0 | 1
  /** 打开时的内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 每次改动马上报告（换回文件原来的换行） */
  onChange(value: string): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
}

/** 停止打字这么久后预览才跟着画（每个字都画一遍太费） */
const PREVIEW_DELAY = 250
/** 编辑区窄于这么宽时预览放到原文下面（和 MarkdownSourceEditor.module.css 的容器查询一样） */
const STACK_WIDTH = 560
/** 拖动条用方向键调一次多少 */
const RATIO_STEP = 0.05

/** 这些地方的 ⇧↵ 是普通的换行（和即时渲染一样）：交给 CodeMirror */
const PLAIN_BREAK = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock'])
/** 粘贴在这些地方照原样（不换公式的写法） */
const RAW_PASTE = new Set([...PLAIN_BREAK, 'InlineCode'])
const HEADING = /^(?:ATXHeading|SetextHeading)\d$/
/** 「一段」：段落、标题（列表项、引用里的字也是段落） */
const LINE_BLOCK = /^(?:Paragraph|ATXHeading\d|SetextHeading\d)$/

const isImage = (f: File): boolean => f.type.startsWith('image/')
const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/** 把改动放进编辑器（记一步撤销），光标滚进来，焦点回到编辑器 */
function apply(view: EditorView, e: SourceEdit): void {
  view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.anchor, head: e.head }, scrollIntoView: true, userEvent: 'input' })
  view.focus()
}

/** ⇧↵ 碰到的地方（CodeMirror 的语法树看出来的，见 breakEdit） */
function breakPlace(state: EditorState): BreakPlace {
  const tree = syntaxTree(state)
  const { from, to, head } = state.selection.main
  const up = (pos: number, side: -1 | 1, test: (name: string) => boolean): { from: number } | null => {
    for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side); n; n = n.parent) if (test(n.name)) return n
    return null
  }
  const block = (pos: number, side: -1 | 1): number => up(pos, side, (n) => LINE_BLOCK.test(n))?.from ?? -1
  return {
    code: !!up(head, -1, (n) => PLAIN_BREAK.has(n)),
    heading: !!(up(head, -1, (n) => HEADING.test(n)) ?? up(head, 1, (n) => HEADING.test(n))),
    across: from !== to && block(from, 1) !== block(to, -1)
  }
}

/**
 * 粘贴的纯文字里 AI 回答的公式（\( \)、\[ \]）换成 $ $$ 的（markdownPasteMath.ts，同一次复制的 HTML 里有公式原文时用原文）：
 * 光标在代码里、粘贴的是编辑器自己复制的（OWN_COPY）时照原样；在表格的一行里时写成行内的；在公式里（$$ 公式块、$…$）时只放公式原文；
 * 公式块接着光标前后的字时另起几行。要不要换照设置（usePasteMathPrompt.ts）：每次询问时先拦下，弹窗问完把选区放回去再粘贴（取消时只放回选区）。
 * 这次粘贴由这里管（拦下）时返回 true，交给 CodeMirror 照原样粘贴时返回 false
 */
function pasteMath(view: EditorView, data: DataTransfer): boolean {
  if (ownCopy(data)) return false
  const { state } = view
  const { from, to } = state.selection.main
  const tree = syntaxTree(state)
  for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(from, -1); n; n = n.parent) if (RAW_PASTE.has(n.name)) return false
  const html = data.getData('text/html')
  const lines = state.doc.toString().split('\n')
  const line = state.doc.lineAt(from)
  const end = state.doc.lineAt(to)
  const before = state.doc.sliceString(line.from, from)
  const after = state.doc.sliceString(to, end.to)
  // 在 $$ 公式块里：选区两头都在开头的 $$ 后面、结尾的 $$ 前面（光标紧跟在结尾的 $$ 后面不算）
  const block = mathBlockOf(lines, line.number - 1)
  const inBlock =
    !!block &&
    end.number - 1 <= block.close &&
    (line.number - 1 > block.open || from - line.from >= block.start) &&
    (end.number - 1 < block.close || to - end.from <= block.end)
  const plain = data.getData('text/plain')
  const math = inBlock ? 'block' : inInlineMath(before, after) ? 'inline' : undefined
  const converted = mathConvert(plain, { sources: htmlMathSources(html), cell: !!tableRow(lines, line.number - 1), math, before, after })
  const pref = pasteMathPref()
  if (!converted || pref === 'keep') return false
  const insert = (text: string): void => view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' })
  if (pref === 'convert') {
    insert(converted.text)
    return true
  }
  const selection = state.selection
  void askPasteMath(converted.count, !!math).then((choice) => {
    if (!view.dom.isConnected) return
    view.focus()
    // 问的时候原文没变（弹窗挡着）：选区放回去；变了（外面改了文件）就粘贴在现在的地方
    if (view.state.doc.eq(state.doc)) view.dispatch({ selection })
    if (choice) insert(choice === 'convert' ? converted.text : toLf(plain))
  })
  return true
}

/** ⇧↵（见 breakEdit）：普通的换行交给 CodeMirror，不换的给个提示 */
function hardBreak(view: EditorView, tip: (text: string) => void): boolean {
  const { state } = view
  const r = breakEdit(state.doc.toString(), state.selection.main, breakPlace(state))
  if (!r) return false
  if ('tip' in r) tip(r.tip)
  else apply(view, r)
  return true
}

/**
 * 「源码 + 预览」的逻辑部分（MarkdownSourceEditor 显示它）：编辑器里的原文和换行、CodeMirror 的扩展（自动换行、⇧↵、⌘B、⌘K、⌥⌘1–6、粘贴 / 拖进来的图片）、
 * 工具条按钮往原文里插的记号、图片存到 assets/、停顿一下再画的预览、两边按块一起滚、拖动条调原文和预览的比例（记在本机，分栏时两栏各用各的）
 */
export function useMarkdownSource(opts: Options) {
  const latest = useRef(opts)
  latest.current = opts
  const feedback = useFeedback()
  const feedbackRef = useRef(feedback)
  feedbackRef.current = feedback
  const prefs = usePaneMarkdown(opts.group)
  // 文件原来用哪种换行：编辑器里都是 \n，报告出去时换回来（见 toLf / fromLf）
  const [eol] = useState(() => eolOf(opts.value))
  const doc = toLf(opts.value)
  const [view, setView] = useState<EditorView | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  // 预览画的内容：停顿一下再跟上
  const [shown, setShown] = useState(doc)
  const shownRef = useRef(shown)
  shownRef.current = shown
  useEffect(() => {
    const timer = setTimeout(() => setShown(doc), PREVIEW_DELAY)
    return () => clearTimeout(timer)
  }, [doc])

  // ---- 图片 ----
  // 图片存到了哪（on：显示着；收起时淡出，字留到放完）
  const [saved, setSaved] = useState<{ path: string; on: boolean } | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(savedTimer.current), [])
  /** 保存图片，插到光标那里（at：拖进来时松开的地方）；和即时渲染模式一样提示存到了哪 */
  const insertImages = async (files: File[], at?: number): Promise<void> => {
    const images = files.filter(isImage)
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

  // 拖着文件进来：显示「松开鼠标，插入图片」（拖进子元素时先收到子元素的 dragenter 再收到外层的 dragleave：计数到 0 才算拖出去了）
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const dropHandlers = {
    onDragEnter(e: React.DragEvent) {
      if (!hasFiles(e)) return
      dragDepth.current++
      setDragging(true)
    },
    onDragLeave(e: React.DragEvent) {
      if (!hasFiles(e)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (!dragDepth.current) setDragging(false)
    },
    onDragOver(e: React.DragEvent) {
      if (hasFiles(e)) e.preventDefault()
    },
    onDropCapture() {
      dragDepth.current = 0
      setDragging(false)
    },
    // 拖到预览、工具条上（不是原文里，原文里的由 CodeMirror 的 drop 处理）：插在光标那里
    onDrop(e: React.DragEvent) {
      if (!hasFiles(e) || e.defaultPrevented) return
      e.preventDefault()
      void insertImages(Array.from(e.dataTransfer.files))
    }
  }

  // ---- 工具条、按键 ----
  /** 加粗：选中的跨了几段、只选中了标点时不加，给个提示 */
  const bold = (v: EditorView): void => {
    const edit = boldEdit(v.state.doc.toString(), v.state.selection.main)
    if ('tip' in edit) feedbackRef.current.warning(edit.tip)
    else apply(v, edit)
  }
  const boldRef = useRef(bold)
  boldRef.current = bold
  /** ⌘K 链接（和即时渲染一样选中地址的占位）：选中的跨了几段时不加，给个提示 */
  const link = (v: EditorView): void => {
    const edit = linkEdit(v.state.doc.toString(), v.state.selection.main)
    if ('tip' in edit) feedbackRef.current.warning(edit.tip)
    else apply(v, edit)
  }
  const linkRef = useRef(link)
  linkRef.current = link
  /** 工具条按钮：拿编辑器里的原文和选区算出改动，放进去 */
  const edit = (make: (doc: string, sel: SourceSel) => SourceEdit): void => {
    const v = viewRef.current
    if (v) apply(v, make(v.state.doc.toString(), v.state.selection.main))
  }
  const toolbar = {
    onHeading: (level: number | null) => edit((d, sel) => headingEdit(d, sel, level)),
    onBold: () => viewRef.current && bold(viewRef.current),
    onList: (kind: ListKind) => edit((d, sel) => listEdit(d, sel, kind)),
    onMath: () => edit(mathEdit),
    onTable: () => edit(tableEdit)
  }

  // 只建一次（CodeEditor 要求扩展的引用不变）：里面用到的都从 ref 取最新的
  const extensions = useMemo<Extension[]>(
    () => [
      // 长段落（中文没有空格）自动换行，不横向滚动
      EditorView.lineWrapping,
      ViewPlugin.define((v) => {
        viewRef.current = v
        setView(v)
        // 复制、剪切：CodeMirror 在 contentDOM 上换好剪贴板里的字（先清空）之后，在外层加上 OWN_COPY 标记（粘贴时照原样，见 pasteMath）
        const mark = (e: ClipboardEvent): void => {
          if (e.defaultPrevented) e.clipboardData?.setData(OWN_COPY, '1')
        }
        v.dom.addEventListener('copy', mark)
        v.dom.addEventListener('cut', mark)
        return {
          destroy: () => {
            v.dom.removeEventListener('copy', mark)
            v.dom.removeEventListener('cut', mark)
            if (viewRef.current === v) viewRef.current = null
          }
        }
      }),
      // 粘贴、拖进来的图片存到 assets/（CodeMirror 自己会把拖进来的文件当文字读进来）；粘贴的是文字时（Word 等复制的文字还带着截图，见 pastesImages）照常粘贴文字，
      // 里面 AI 回答的公式换成 $ $$ 的写法（pasteMath）
      EditorView.domEventHandlers({
        paste(e, v) {
          const data = e.clipboardData
          const files = Array.from(data?.files ?? [])
          if (!pastesImages(files.map((f) => f.type), data?.getData('text/plain') ?? '', data?.getData('text/html') ?? '')) {
            if (!data || !pasteMath(v, data)) return false
            e.preventDefault()
            return true
          }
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
          { key: 'Shift-Enter', run: (v) => hardBreak(v, (text) => feedbackRef.current.warning(text)) },
          {
            key: 'Mod-b',
            run: (v) => {
              boldRef.current(v)
              return true
            }
          },
          {
            key: 'Mod-k',
            run: (v) => {
              linkRef.current(v)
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

  // ---- 预览、两边一起滚 ----
  const [previewEl, setPreviewEl] = useState<HTMLDivElement | null>(null)
  /** 预览里放顶层块的元素（画好之后才有） */
  const articleRef = useRef<HTMLElement | null>(null)
  /** 预览现在的内容每块是第几行（空闲时算） */
  const linesRef = useRef<{ text: string; lines: BlockLines | null } | null>(null)
  /** 一块一块画过的记着（memoLute）：下次只画变了的块 */
  const chunksRef = useRef<ReturnType<typeof memoLute> | null>(null)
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
        const chunks = (chunksRef.current ??= memoLute(lute))
        chunks.next()
        let lines: BlockLines | null = null
        try {
          lines = blockLines(lute, text, chunks)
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

  // ---- 拖动条 ----
  // 编辑区窄、上下排的时候是横着的（看编辑区多宽，和 CSS 的容器查询一样）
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
  const onDividerDown = (e: React.PointerEvent<HTMLElement>): void => {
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

  return {
    /** 放整个编辑器的元素（看它多宽决定拖动条横竖） */
    wrapRef,
    /** 编辑器里的原文（换行都是 \n） */
    doc,
    /** CodeEditor 的 onChange：换回文件原来的换行再报告 */
    onChange: (v: string) => latest.current.onChange(fromLf(v, eol)),
    extensions,
    /** 编辑器建好了（工具条按钮能点了） */
    ready: !!view,
    /** MarkdownToolbar 的按钮（图片除外：选文件的框在显示的那边） */
    toolbar,
    insertImages: (files: File[]) => void insertImages(files),
    /** 图片存到了哪（on：显示着，false 时淡出） */
    saved,
    /** 拖着文件在编辑器上 */
    dragging,
    dropHandlers,
    /** 预览：开着没有、开 / 关，画的内容，放预览的滚动区，画好之后 */
    preview: { open: prefs.preview, toggle: () => prefs.set({ preview: !prefs.preview }), markdown: shown, ref: setPreviewEl, onRendered },
    /** 原文和预览：放两边的元素、原文占多少、上下排着没有、正在拖没有，拖动条的按下、按键 */
    split: { ref: splitRef, ratio: prefs.ratio, stacked, resizing, onPointerDown: onDividerDown, onKeyDown: onDividerKey }
  }
}
