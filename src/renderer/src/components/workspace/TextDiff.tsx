import { useEffect, useRef } from 'react'
import { Typography } from 'antd'
import { MergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { basicSetup } from '@uiw/react-codemirror'
import { languageFor } from './codeLanguage'

interface Props {
  path: string
  left: string
  right: string
  leftTitle: React.ReactNode
  rightTitle: React.ReactNode
}

/** 左右并排的只读文本对比（增删行高亮，未改动的长段落折叠） */
export default function TextDiff({ path, left, right, leftTitle, rightTitle }: Props): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ref.current) return
    const extensions = [
      basicSetup({ foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false, autocompletion: false }),
      EditorView.editable.of(false),
      EditorState.readOnly.of(true),
      EditorView.lineWrapping,
      ...languageFor(path)
    ]
    const view = new MergeView({
      a: { doc: left, extensions },
      b: { doc: right, extensions },
      parent: ref.current,
      collapseUnchanged: { margin: 3, minSize: 6 }
    })
    return () => view.destroy()
  }, [path, left, right])

  return (
    <div style={{ flex: 1, height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', padding: '4px 0' }}>
        <Typography.Text strong style={{ flex: 1 }}>
          {leftTitle}
        </Typography.Text>
        <Typography.Text strong style={{ flex: 1 }}>
          {rightTitle}
        </Typography.Text>
      </div>
      {left === right && <Typography.Text type="secondary">两个版本内容相同</Typography.Text>}
      <div ref={ref} style={{ flex: 1, minHeight: 0, overflow: 'auto', border: '1px solid #f0f0f0', fontSize: 13 }} />
    </div>
  )
}
