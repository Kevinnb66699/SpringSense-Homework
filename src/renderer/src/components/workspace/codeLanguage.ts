import type { Extension } from '@codemirror/state'
import { javascript } from '@codemirror/lang-javascript'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { extOf } from '../../hooks/fileKind'

/** 按扩展名选择 CodeMirror 语法高亮 */
export function languageFor(path: string): Extension[] {
  switch (extOf(path)) {
    case 'py':
      return [python()]
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'json':
      return [javascript()]
    case 'jsx':
      return [javascript({ jsx: true })]
    case 'ts':
      return [javascript({ typescript: true })]
    case 'tsx':
      return [javascript({ jsx: true, typescript: true })]
    case 'md':
    case 'markdown':
      return [markdown()]
    default:
      return []
  }
}
