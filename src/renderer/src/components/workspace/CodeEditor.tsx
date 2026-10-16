import { useMemo } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import type { Extension } from '@codemirror/state'
import { languageFor } from './codeLanguage'

interface Props {
  path: string
  value: string
  onChange?(value: string): void
  readOnly?: boolean
  /** 额外的 CodeMirror 扩展（需保持引用稳定） */
  extensions?: Extension[]
}

/** 代码/文本编辑器（CodeMirror），填满父容器 */
export default function CodeEditor({ path, value, onChange, readOnly, extensions }: Props): React.JSX.Element {
  const exts = useMemo(() => [...languageFor(path), ...(extensions ?? [])], [path, extensions])
  return (
    <div style={{ flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' }}>
      <CodeMirror
        value={value}
        height="100%"
        style={{ height: '100%', fontSize: 13 }}
        extensions={exts}
        readOnly={readOnly}
        editable={!readOnly}
        onChange={onChange}
      />
    </div>
  )
}
