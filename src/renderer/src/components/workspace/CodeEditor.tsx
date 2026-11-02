import { useMemo } from 'react'
import CodeMirror, { type ViewUpdate } from '@uiw/react-codemirror'
import type { Extension } from '@codemirror/state'
import { scrollPastEnd } from '@codemirror/view'
import { codeTheme } from './codeTheme'
import { languageFor } from './codeLanguage'
import { codeSearch } from './codeSearch'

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
}

/** 代码/文本编辑器（CodeMirror），填满父容器；配色跟随深浅色 */
export default function CodeEditor({ path, value, onChange, readOnly, extensions, onCursor }: Props): React.JSX.Element {
  // 能编辑时可以滚过末尾（和 Cursor、VS Code 一样：滚到底时最后一行停在上面，下面是空白）；只读的查看（版本历史、同学的作业）不用
  // 查找面板换成中文（codeSearch.ts）
  const exts = useMemo(() => [...languageFor(path), codeSearch, ...(readOnly ? [] : [scrollPastEnd()]), ...(extensions ?? [])], [path, extensions, readOnly])
  const onUpdate = onCursor
    ? (u: ViewUpdate): void => {
        if (!u.selectionSet && !u.docChanged) return
        const head = u.state.selection.main.head
        const line = u.state.doc.lineAt(head)
        onCursor({ line: line.number, col: head - line.from + 1, lines: u.state.doc.lines })
      }
    : undefined
  return (
    <div style={{ flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' }}>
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
          onCursor
            ? (view) => onCursor({ line: 1, col: 1, lines: view.state.doc.lines })
            : undefined
        }
      />
    </div>
  )
}
