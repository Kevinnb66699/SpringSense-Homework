import { openSearchPanel, search } from '@codemirror/search'
import { EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin } from '@codemirror/view'
import { ownsFindKey } from './findReplace'

// 代码编辑器（CodeMirror）自带的查找面板：文字换成中文，放在上面，配色用 tokens.css 的变量；⌘F / ⌥⌘F 和 Markdown 编辑器的查找栏一样（见 useFindReplace）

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
  'on line': '行号',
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

/** 焦点不在编辑器里时（刚从文件树、标签打开文件时）按 ⌘F / ⌥⌘F：看得见的代码编辑器打开查找面板（CodeMirror 自己的按键只在焦点在编辑器里时管） */
const findFromOutside = ViewPlugin.define((view) => {
  const onKey = (e: KeyboardEvent): void => {
    const t = e.target
    // ⌘F（Windows 上 Ctrl+F），和 editorKeys.ts 的 isMod 一样（那个文件一加载就读 navigator，这里在按键时才读）
    const mod = navigator.userAgent.includes('Mac') ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
    if (e.defaultPrevented || !mod || e.shiftKey || e.code !== 'KeyF' || !(t instanceof HTMLElement)) return
    if (view.dom.contains(t) || !view.dom.checkVisibility() || !ownsFindKey(t, view.dom)) return
    e.preventDefault()
    e.stopPropagation()
    openFind(e.altKey)(view)
  }
  window.addEventListener('keydown', onKey, true)
  return { destroy: () => window.removeEventListener('keydown', onKey, true) }
})

/** 查找面板的输入框、按钮和 Markdown 编辑器的查找栏一样（CodeMirror 默认的是浅色的：深色下白底浅字看不清） */
const panelTheme = EditorView.theme({
  '.cm-textfield': {
    backgroundColor: 'var(--ss-surface)',
    color: 'var(--ss-text)',
    border: '1px solid var(--ss-border-strong)',
    borderRadius: '6px',
    outline: 'none'
  },
  '.cm-textfield:focus': { borderColor: 'var(--ss-primary)', boxShadow: 'var(--ss-focus-halo)' },
  '.cm-button, .cm-button:active': {
    backgroundImage: 'none',
    backgroundColor: 'var(--ss-surface)',
    color: 'var(--ss-text-2)',
    border: '1px solid var(--ss-border-strong)',
    borderRadius: '6px'
  },
  '.cm-button:hover': { backgroundColor: 'var(--ss-hover)', color: 'var(--ss-text)' },
  '.cm-search label': { color: 'var(--ss-text-2)' },
  '.cm-search input[type=checkbox]': { accentColor: 'var(--ss-primary)' },
  '.cm-search [name=close]': { color: 'var(--ss-text-3)' },
  // 当前匹配和 Markdown 编辑器的一样（FindBar.module.css 的 ::highlight(ss-md-find-current)）
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--ss-warning-icon) 55%, transparent)' },
  "[data-theme='dark'] & .cm-searchMatch.cm-searchMatch-selected": { backgroundColor: 'var(--ss-warning-icon)', color: 'var(--ss-surface)' }
})

/** 加到代码编辑器的扩展里 */
export const codeSearch: Extension = [
  search({ top: true }),
  EditorState.phrases.of(PHRASES),
  panelTheme,
  findFromOutside,
  Prec.high(
    keymap.of([
      { key: 'Mod-f', run: openFind(false), scope: 'editor search-panel' },
      { key: 'Mod-Alt-f', run: openFind(true), scope: 'editor search-panel' }
    ])
  )
]
