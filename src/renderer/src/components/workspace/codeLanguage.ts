import type { Extension } from '@codemirror/state'
import { StreamLanguage } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { tags as t } from '@lezer/highlight'
import { extOf } from '../../hooks/fileKind'

/** 表格数据：第一行表头加粗，第一列和其它列不同颜色，分隔符变淡 */
function delimited(sep: string): Extension {
  return StreamLanguage.define<{ line: number; col: number }>({
    name: 'csv',
    startState: () => ({ line: 0, col: 0 }),
    token(stream, state) {
      if (stream.sol()) {
        state.line++
        state.col = 0
      }
      if (stream.eat(sep)) {
        state.col++
        return 'csvSep'
      }
      if (stream.peek() === '"') {
        stream.next()
        while (!stream.eol() && stream.next() !== '"');
      } else {
        while (!stream.eol() && stream.peek() !== sep) stream.next()
      }
      return state.line === 1 ? 'csvHead' : state.col === 0 ? 'csvFirst' : 'csvCell'
    },
    blankLine(state) {
      state.line++
    },
    tokenTable: { csvHead: t.heading, csvFirst: t.className, csvCell: t.number, csvSep: t.separator }
  })
}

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
    case 'csv':
      return [delimited(',')]
    case 'tsv':
      return [delimited('\t')]
    default:
      return []
  }
}

const LANG_NAME: Record<string, string> = {
  py: 'Python',
  js: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JavaScript',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  json: 'JSON',
  md: 'Markdown',
  markdown: 'Markdown',
  csv: 'CSV',
  tsv: 'TSV',
  txt: '纯文本',
  c: 'C',
  h: 'C',
  cpp: 'C++',
  java: 'Java',
  sh: 'Shell',
  html: 'HTML',
  css: 'CSS',
  yml: 'YAML',
  yaml: 'YAML',
  ipynb: 'Jupyter'
}

/** 状态栏里的文件类型名：Python / CSV / 纯文本 … */
export function languageName(path: string): string {
  const ext = extOf(path)
  return LANG_NAME[ext] ?? (ext ? ext.toUpperCase() : '纯文本')
}
