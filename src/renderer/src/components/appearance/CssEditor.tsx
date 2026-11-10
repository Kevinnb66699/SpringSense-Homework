import CodeMirror from '@uiw/react-codemirror'
import { css } from '@codemirror/lang-css'
import { EditorView, placeholder } from '@codemirror/view'
import { CUSTOM_CSS_EXAMPLE } from '../../theme/cssVariables'
import { codeSearch } from '../workspace/codeSearch'
import { codeTheme } from '../workspace/codeTheme'

interface Props {
  value: string
  onChange(value: string): void
  /** 编辑器建好了（点变量时往里插字） */
  onView(view: EditorView | null): void
}

// 和作业里的代码编辑器一样的配色、中文查找面板；CSS 语法高亮和属性补全；空的时候显示一个小例子；长的行折回来
const extensions = [css(), codeSearch, placeholder(CUSTOM_CSS_EXAMPLE), EditorView.lineWrapping, EditorView.contentAttributes.of({ 'aria-label': '自定义 CSS' })]

/** 写自定义 CSS 的编辑器（CodeMirror） */
export default function CssEditor({ value, onChange, onView }: Props): React.JSX.Element {
  return <CodeMirror value={value} height="100%" style={{ height: '100%' }} theme={codeTheme} extensions={extensions} onChange={onChange} onCreateEditor={onView} />
}
