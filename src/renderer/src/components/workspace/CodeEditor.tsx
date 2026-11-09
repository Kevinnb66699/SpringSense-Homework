import { useEffect, useMemo, useRef } from 'react'
import CodeMirror, { type ViewUpdate } from '@uiw/react-codemirror'
import type { Extension } from '@codemirror/state'
import { scrollPastEnd, type EditorView } from '@codemirror/view'
import { locateOnce, matchEol } from '@shared/aiFix'
import type { ReadingPosition } from '@shared/types'
import type { TextApplier } from '../../hooks/useEditorTabs'
import { codeTheme } from './codeTheme'
import { languageFor } from './codeLanguage'
import { codeSearch } from './codeSearch'
import { restoreTop, settleScroll, whenShown } from './readingPosition'

/** 光标位置（从 1 开始）和总行数，显示在状态栏 */
export interface CursorInfo {
  line: number
  col: number
  lines: number
}

interface Props {
  path: string
  value: string
  onChange?(value: string): void
  readOnly?: boolean
  /** 额外的 CodeMirror 扩展（需保持引用稳定） */
  extensions?: Extension[]
  /** 光标或内容变化时报告位置 */
  onCursor?(info: CursorInfo): void
  /** 上次读到哪（这次运行期间记着的）：打开时滚回去、光标放回去（不抢焦点） */
  position?: ReadingPosition | null
  /** 滚动、移动光标、改了内容之后报告读到哪 */
  onPosition?(p: ReadingPosition): void
  /** 注册改字函数（AI 订正「应用」时把一处改到编辑器里，⌘Z 能撤回） */
  registerApplier?(applier: TextApplier | null): void
}

const clamp = (n: number, max: number): number => Math.max(0, Math.min(Math.round(n), max))

/**
 * AI 订正改到 CodeMirror 里：现在的内容里 find 正好一处时换掉（编辑器里的换行都是 \n），光标放到换上的字后面、滚进来，不抢焦点。
 * userEvent 是 input.replace（和查找替换一样）：撤销记录里自己算一步，不和前后打的字合在一起
 */
function applyToView(view: EditorView, find: string, replace: string): boolean {
  const doc = view.state.doc.toString()
  const r = locateOnce(doc, find)
  if (!r) return false
  const insert = matchEol(replace, doc)
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length }, scrollIntoView: true, userEvent: 'input.replace' })
  return true
}

/** 代码/文本编辑器（CodeMirror），填满父容器；配色跟随深浅色 */
export default function CodeEditor({ path, value, onChange, readOnly, extensions, onCursor, position, onPosition, registerApplier }: Props): React.JSX.Element {
  // 能编辑时可以滚过末尾（和 Cursor、VS Code 一样：滚到底时最后一行停在上面，下面是空白）；只读的查看（版本历史、同学的作业）不用
  // 查找面板换成中文（codeSearch.ts）
  const exts = useMemo(() => [...languageFor(path), codeSearch, ...(readOnly ? [] : [scrollPastEnd()]), ...(extensions ?? [])], [path, extensions, readOnly])
  const wrapRef = useRef<HTMLDivElement>(null)
  const latest = useRef({ position, onPosition, registerApplier })
  latest.current = { position, onPosition, registerApplier }
  const stopFollow = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      stopFollow.current?.()
      latest.current.registerApplier?.(null)
    },
    []
  )

  /**
   * 读到哪：光标马上放回去（CodeMirror 只改自己记的选区，不抢焦点）；滚动等它量好行高、看得见时再滚回去
   * （行数没变时回到原来的 px，变了按比例）。打开时藏着（标签没切过来）的，切过来、滚好之前先不显示，免得先看到开头再跳过去
   */
  const follow = (view: EditorView): (() => void) => {
    const saved = latest.current.position
    const scroller = view.scrollDOM
    let restoring = false
    const onScroll = (): void => {
      if (restoring || !scroller.clientHeight) return
      latest.current.onPosition?.({ view: 'code', top: scroller.scrollTop, height: scroller.scrollHeight, count: view.state.doc.lines })
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    // 「源码 + 预览」里的 md：即时渲染模式里记的光标（按编辑区里的字数的）不放
    const caret = saved?.caret?.view === 'code' ? saved.caret : null
    const len = view.state.doc.length
    if (caret) view.dispatch({ selection: { anchor: clamp(caret.anchor, len), head: clamp(caret.head, len) } })
    let cancel = (): void => {}
    let unwatch = (): void => {}
    if (saved?.top) {
      restoring = true
      const wrap = wrapRef.current
      const wait = (): void => {
        if (wrap) wrap.style.visibility = 'hidden'
        unwatch = whenShown(scroller, start)
      }
      const start = (): void =>
        view.requestMeasure({
          read: () => scroller.clientHeight,
          write: (h) => {
            if (!h) return wait()
            if (wrap) wrap.style.visibility = ''
            const target = (): number => restoreTop(saved, { view: 'code', count: view.state.doc.lines, height: scroller.scrollHeight })
            cancel = settleScroll(scroller, target, () => (restoring = false))
          }
        })
      if (scroller.clientHeight) start()
      else wait()
    }
    return () => {
      cancel()
      unwatch()
      scroller.removeEventListener('scroll', onScroll)
    }
  }

  const onUpdate =
    onCursor || onPosition
      ? (u: ViewUpdate): void => {
          if (!u.selectionSet && !u.docChanged) return
          const { main } = u.state.selection
          const line = u.state.doc.lineAt(main.head)
          onCursor?.({ line: line.number, col: main.head - line.from + 1, lines: u.state.doc.lines })
          // 改了内容时行数也跟着记（滚动位置是在多少行的时候记的）
          onPosition?.({ caret: { anchor: main.anchor, head: main.head, view: 'code' }, ...(u.docChanged ? { count: u.state.doc.lines } : {}) })
        }
      : undefined
  return (
    <div ref={wrapRef} style={{ flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' }}>
      <CodeMirror
        value={value}
        height="100%"
        style={{ height: '100%' }}
        theme={codeTheme}
        extensions={exts}
        readOnly={readOnly}
        editable={!readOnly}
        onChange={onChange}
        onUpdate={onUpdate}
        onCreateEditor={
          onCursor || onPosition || registerApplier
            ? (view) => {
                onCursor?.({ line: 1, col: 1, lines: view.state.doc.lines })
                if (onPosition) stopFollow.current = follow(view)
                latest.current.registerApplier?.((find, replace) => applyToView(view, find, replace))
              }
            : undefined
        }
      />
    </div>
  )
}
