import { openSearchPanel, search, searchPanelOpen } from '@codemirror/search'
import { EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin } from '@codemirror/view'
import { motionEase, motionMs } from '../../hooks/useOpenMotion'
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

/** 每个编辑器开着的查找面板（关上后拿来放收回的动画），正在收回的那一份 */
const panels = new WeakMap<EditorView, { panel: HTMLElement | null; ghost: HTMLElement | null }>()

/** 面板现在露出来多少（0 收着，1 整个露出来）：slide 的动画还在放时是放到的透明度（露出来的高度跟着一起变），没在放时是 idle */
const shownPart = (panel: Element, idle: number): number => (panel.getAnimations().length ? Number(getComputedStyle(panel).opacity) : idle)

/**
 * 查找面板所在的那一条（.cm-panels-top）长出 / 缩回面板那么高（下面的代码跟着挪），面板贴着它的下边滑下来 / 收上去，同时淡入 / 淡出。
 * open：打开（不然是关上）；from：从露出来多少开始（打开、关上到一半又反过来时接着现在的样子，不跳回去重来；时长按剩下的路算）。返回那一条高度的动画
 */
function slide(box: HTMLElement, panel: HTMLElement, open: boolean, from = open ? 0 : 1): Animation {
  const to = open ? 1 : 0
  const opts = { duration: motionMs() * Math.abs(to - from), easing: motionEase() }
  const h = panel.offsetHeight
  const shut = box.offsetHeight - h
  const strip = (t: number): Keyframe => ({ height: `${shut + t * h}px`, overflow: 'clip' })
  const look = (t: number): Keyframe => ({ opacity: t, transform: `translateY(${(t - 1) * h}px)` })
  panel.getAnimations().forEach((a) => a.cancel())
  panel.animate([look(from), look(to)], opts)
  return box.animate([strip(from), strip(to)], opts)
}

/**
 * 查找面板打开、关上的动画（和 Markdown 编辑器的查找栏一样，时长、缓动是 tokens.css 的 --ss-motion、--ss-ease；系统设置了「减少动态效果」时直接变）。
 * CodeMirror 关上时直接拿掉面板的 DOM（没有等动画的地方）：在它拿掉之后、画出来之前（updateListener 在 CodeMirror 改完 DOM 之后调用），
 * 把拿掉的面板放回原来的位置（inert，点不到），收回去之后再拿掉；放完之前又打开时马上拿掉它，新的面板从它收回到的样子接着打开
 */
const panelMotion = EditorView.updateListener.of((u) => {
  const open = searchPanelOpen(u.state)
  if (open === searchPanelOpen(u.startState)) return
  const view = u.view
  const m = panels.get(view) ?? { panel: null, ghost: null }
  panels.set(view, m)
  const left = m.ghost?.firstElementChild ? shownPart(m.ghost.firstElementChild, 0) : 0
  m.ghost?.remove()
  m.ghost = null
  const animate = motionMs() > 0
  if (open) {
    m.panel = view.dom.querySelector<HTMLElement>('.cm-search')
    const box = m.panel?.parentElement
    if (animate && m.panel && box) slide(box, m.panel, true, left)
    return
  }
  const panel = m.panel
  m.panel = null
  if (!animate || !panel || panel.isConnected) return
  const ghost = document.createElement('div')
  ghost.className = 'cm-panels cm-panels-top'
  ghost.inert = true
  ghost.appendChild(panel)
  // 别的面板还开着时放在它们后面（面板原来的位置），不然放在最上面
  view.dom.insertBefore(ghost, view.dom.querySelector(':scope > .cm-panels-top')?.nextSibling ?? view.dom.firstChild)
  m.ghost = ghost
  // 还在打开时关上：从打开到的样子接着收回（放回去之后面板上打开的动画还在）
  slide(ghost, panel, false, shownPart(panel, 1)).finished.then(
    () => {
      ghost.remove()
      if (m.ghost === ghost) m.ghost = null
    },
    () => {}
  )
})

/** 查找面板的输入框、按钮和 Markdown 编辑器的查找栏一样（CodeMirror 默认的是浅色的：深色下白底浅字看不清） */
const panelTheme = EditorView.theme({
  '.cm-textfield': {
    backgroundColor: 'var(--ss-surface)',
    color: 'var(--ss-text)',
    border: '1px solid var(--ss-border-strong)',
    borderRadius: '6px',
    outline: 'none',
    transition: 'border-color var(--ss-motion-fast) var(--ss-ease), box-shadow var(--ss-motion-fast) var(--ss-ease)'
  },
  '.cm-textfield:focus': { borderColor: 'var(--ss-primary)', boxShadow: 'var(--ss-focus-halo)' },
  '.cm-button, .cm-button:active': {
    backgroundImage: 'none',
    backgroundColor: 'var(--ss-surface)',
    color: 'var(--ss-text-2)',
    border: '1px solid var(--ss-border-strong)',
    borderRadius: '6px',
    transition: 'background-color var(--ss-motion-fast) var(--ss-ease), color var(--ss-motion-fast) var(--ss-ease)'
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
  panelMotion,
  findFromOutside,
  Prec.high(
    keymap.of([
      { key: 'Mod-f', run: openFind(false), scope: 'editor search-panel' },
      { key: 'Mod-Alt-f', run: openFind(true), scope: 'editor search-panel' }
    ])
  )
]
