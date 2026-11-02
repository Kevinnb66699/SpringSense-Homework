import { openSearchPanel, search } from '@codemirror/search'
import { EditorState, Prec, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'

// 代码编辑器（CodeMirror）自带的查找面板：文字换成中文，放在上面；⌘F / ⌥⌘F 和 Markdown 编辑器的查找栏一样（见 useFindReplace）

/** CodeMirror 查找面板、跳到行的文字 */
const PHRASES: Record<string, string> = {
  Find: '查找',
  Replace: '替换为',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则',
  'by word': '全字匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'on line': '在第几行：',
  'replaced $ matches': '已替换 $ 处',
  'replaced match on line $': '已替换第 $ 行的匹配',
  'Go to line': '跳到第几行',
  go: '跳转'
}

const field = (view: EditorView, name: string): HTMLInputElement | null => view.dom.querySelector<HTMLInputElement>(`.cm-search input[name="${name}"]`)

/** ⌘F：打开查找面板（选中的字填进去），焦点放进查找框、选中里面的字（面板开着时也是）；⌥⌘F：查找框里有字时焦点放进替换框 */
const openFind =
  (replace: boolean) =>
  (view: EditorView): boolean => {
    openSearchPanel(view)
    const find = field(view, 'search')
    const target = (replace && find?.value ? field(view, 'replace') : null) ?? find
    target?.focus()
    target?.select()
    return true
  }

/** 加到代码编辑器的扩展里 */
export const codeSearch: Extension = [
  search({ top: true }),
  EditorState.phrases.of(PHRASES),
  Prec.high(
    keymap.of([
      { key: 'Mod-f', run: openFind(false), scope: 'editor search-panel' },
      { key: 'Mod-Alt-f', run: openFind(true), scope: 'editor search-panel' }
    ])
  )
]
