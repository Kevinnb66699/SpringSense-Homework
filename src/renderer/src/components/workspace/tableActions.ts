/**
 * 表格的行和列（#45，Vditor 即时渲染）：上方 / 下方插入行、左侧 / 右侧插入列、删除行 / 列、这一列左对齐 / 居中 / 右对齐。
 * 表格上面的小工具条、格子里的右键菜单、快捷键三处都走 runTableAction，结果一样。
 * - 都交给 Vditor 自己的快捷键处理（node_modules/vditor/src/ts/util/fixBrowserBehavior.ts 的 fixTable：⇧⌘F ⌘= ⇧⌘G ⇧⌘= ⌘- ⇧⌘- ⇧⌘L ⇧⌘C ⇧⌘R）：
 *   在编辑区上派发同样的按键，Vditor 改表格、记撤销、报告新内容，和自己按一样（撤销 markdownUndo、只重写改了的块 markdownBlocks、格子里的 \| markdownTables 都照常）。
 *   用户按的快捷键在捕获阶段拦下、换成派发的这一个（watchTableKeys）：有的键盘、有的系统 ⇧= ⇧- 给的是 + _（Vditor 在 macOS 上只认 = -），光标也一样放到新的格子里。
 * - Vditor 做完之后补几处：
 *   新插入的格子带着 align="null"（它把没有对齐的格子的 getAttribute 写了进去）：去掉；
 *   只有表头、没有表身的表格在表头上「上方插入行」：Vditor 把原来的表头挪进表身时找不到表身、报错，表格坏掉（存成两行表头）——先补一个空的表身；
 *   挪进表身的那一行里有属性的格子还是 th（Vditor 只换不带属性的 <th>）——换成 td；
 *   对齐：Vditor 按「光标所在节点的父元素」找这一格，光标在空格子里、加粗 / 行内代码里时找不到，改的是第一列——先记下每一格原来的对齐，Vditor 改完后还原，
 *   再改光标所在的这一列；这一列已经是这种对齐时去掉对齐（存成 ---）；
 *   光标：插入后放到新的格子里（插入行是同一列、插入列是同一行），删除后放到上一行 / 左边一列的同一格（Vditor 放到上一行的最后一格、旁边一列的开头）。
 * - 表头那一行不能删（Markdown 的表格一定有表头，Vditor 也不删），只剩一列时不能删列（Vditor 会把整张表格删掉、光标没了）：按钮、菜单项灰掉，快捷键给个提示。
 * - HTML 块（原始 HTML 的 <table>）预览里画出来的表格不管：没有工具条、右键菜单，快捷键什么都不做（存的是 HTML 源码，改预览存不进去）。
 * 依赖 Vditor 3.11.3 的这些内部做法（安装包指纹里固定了版本），升级时要重新核对
 */
import { isMod } from './editorKeys'

export type TableAction = 'rowAbove' | 'rowBelow' | 'colLeft' | 'colRight' | 'deleteRow' | 'deleteCol' | 'alignLeft' | 'alignCenter' | 'alignRight'
export type TableAlign = 'left' | 'center' | 'right'

export interface TableActionInfo {
  action: TableAction
  label: string
  /** 快捷键（macOS 的写法，和应用里别处一样） */
  keys: string
}

/** 工具条、右键菜单里的顺序和名字 */
export const TABLE_ACTIONS: readonly TableActionInfo[] = [
  { action: 'rowAbove', label: '上方插入行', keys: '⇧⌘F' },
  { action: 'rowBelow', label: '下方插入行', keys: '⌘=' },
  { action: 'colLeft', label: '左侧插入列', keys: '⇧⌘G' },
  { action: 'colRight', label: '右侧插入列', keys: '⇧⌘=' },
  { action: 'deleteRow', label: '删除行', keys: '⌘-' },
  { action: 'deleteCol', label: '删除列', keys: '⇧⌘-' },
  { action: 'alignLeft', label: '左对齐', keys: '⇧⌘L' },
  { action: 'alignCenter', label: '居中', keys: '⇧⌘C' },
  { action: 'alignRight', label: '右对齐', keys: '⇧⌘R' }
]

const ALIGN_OF: Partial<Record<TableAction, TableAlign>> = { alignLeft: 'left', alignCenter: 'center', alignRight: 'right' }
export const alignOf = (action: TableAction): TableAlign | null => ALIGN_OF[action] ?? null

/** 派发给 Vditor 的按键：key、code、要不要 ⇧ */
const VDITOR_KEYS: Record<TableAction, [string, string, boolean]> = {
  rowAbove: ['f', 'KeyF', true],
  rowBelow: ['=', 'Equal', false],
  colLeft: ['g', 'KeyG', true],
  colRight: ['=', 'Equal', true],
  deleteRow: ['-', 'Minus', false],
  deleteCol: ['-', 'Minus', true],
  alignLeft: ['l', 'KeyL', true],
  alignCenter: ['c', 'KeyC', true],
  alignRight: ['r', 'KeyR', true]
}
/** 和 Vditor 判断 macOS 的方法一样（isCtrl、matchHotKey 看 navigator.platform）：macOS 上 ⌘，别的系统 Ctrl；⇧ 时别的系统上认 + _ */
const VDITOR_MAC = /mac/i.test(navigator.platform)

/** 编辑器的几样（MarkdownEditor 准备好了才有） */
export interface TableHost {
  /** 编辑区（.vditor-reset） */
  root: HTMLElement
  /** 编辑器底部的提示（Vditor 的 tip） */
  tip(text: string): void
  /** 改了内容：马上标成没保存（Vditor 停顿 800ms 后才报告新内容） */
  edited(): void
}

/** 光标所在的格子和它在表格里的位置 */
export interface TableCell {
  cell: HTMLTableCellElement
  table: HTMLTableElement
  /** 第几行（table.rows 的下标，表头是 0） */
  row: number
  /** 第几列 */
  col: number
  header: boolean
  /** 一共几列 */
  columns: number
  /** 这一列的对齐 */
  align: TableAlign | null
}

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)

/**
 * cell 的位置；不是编辑区 root 里 Markdown 表格的格子时 null。
 * HTML 块（<table>…</table> 这样的原始 HTML）的预览里画出来的表格不算：存的是 HTML 源码，改预览什么都存不进去（Vditor 点的时候也把光标挪到源码里）
 */
export function tableCellOf(root: HTMLElement, cell: Element | null): TableCell | null {
  if (!(cell instanceof HTMLTableCellElement) || !root.contains(cell) || cell.closest('.vditor-ir__preview')) return null
  const table = cell.closest('table')
  const tr = cell.parentElement
  if (!table || !(tr instanceof HTMLTableRowElement)) return null
  const a = cell.getAttribute('align')
  return {
    cell,
    table,
    row: tr.rowIndex,
    col: cell.cellIndex,
    // 按这一行在不在表头里（不按格子是 th 还是 td）
    header: tr.parentElement?.tagName === 'THEAD',
    columns: table.rows[0]?.cells.length ?? 0,
    align: a === 'left' || a === 'center' || a === 'right' ? a : null
  }
}

/** 光标（选区的开头）所在的 td / th（哪里的都算） */
function caretCellElement(): Element | null {
  const sel = getSelection()
  const node = sel?.rangeCount ? sel.getRangeAt(0).startContainer : null
  return node ? (elementOf(node)?.closest('td, th') ?? null) : null
}

/** 光标（选区的开头）所在的格子 */
export function caretCell(root: HTMLElement): TableCell | null {
  return tableCellOf(root, caretCellElement())
}

/** 这一格上不能做这件事的原因（按钮、菜单项灰掉，悬停时说明）；能做时 null */
export function blockedReason(action: TableAction, at: TableCell): string | null {
  if (action === 'deleteRow' && at.header) return '表头这一行不能删除（Markdown 表格一定要有表头）'
  if (action === 'deleteCol' && at.columns <= 1) return '只剩一列了，不能再删除'
  return null
}

/** 按键 e 是不是表格的快捷键（⇧ 时 + _ 也认）；不是时 null */
export function tableActionOfKey(e: KeyboardEvent): TableAction | null {
  if (!isMod(e) || e.altKey) return null
  const k = e.key.toLowerCase()
  if (!e.shiftKey) return k === '=' ? 'rowBelow' : k === '-' ? 'deleteRow' : null
  if (k === '=' || k === '+') return 'colRight'
  if (k === '-' || k === '_') return 'deleteCol'
  const letter: Record<string, TableAction> = { f: 'rowAbove', g: 'colLeft', l: 'alignLeft', c: 'alignCenter', r: 'alignRight' }
  return letter[k] ?? null
}

/** 派发给 Vditor 的按键（watchTableKeys 不拦它们） */
const dispatched = new WeakSet<Event>()

/** 光标放到格子里的字的最后（格子最后占位的 <br> 前面，和 markdownTables 的 Tab 一样），不选中 */
export function placeCaretIn(cell: HTMLTableCellElement): void {
  const sel = getSelection()
  if (!sel) return
  const r = document.createRange()
  r.selectNodeContents(cell)
  if (cell.lastChild instanceof HTMLBRElement) r.setEndBefore(cell.lastChild)
  r.collapse(false)
  sel.removeAllRanges()
  sel.addRange(r)
}

/** 做完之后光标放到哪一格：[行, 列] */
function targetOf(action: TableAction, at: TableCell): [number, number] {
  switch (action) {
    case 'rowAbove':
      return [at.row, at.col]
    case 'rowBelow':
      return [at.row + 1, at.col]
    case 'colLeft':
      return [at.row, at.col]
    case 'colRight':
      return [at.row, at.col + 1]
    case 'deleteRow':
      return [at.row - 1, at.col]
    case 'deleteCol':
      return [at.row, Math.max(0, at.col - 1)]
    default:
      return [at.row, at.col]
  }
}

/** 表格变了（行、列、对齐）：工具条跟着更新（useTableTools 听它） */
export const TABLE_CHANGED = 'ss-table-changed'

/**
 * 在 at 这一格上做 action（见文件开头）。光标不在这一格里时先放进去（右键菜单：焦点在菜单上）。
 * 返回做了没有：不能做（blockedReason）时给个提示，返回 false
 */
export function runTableAction(host: TableHost, at: TableCell, action: TableAction): boolean {
  const { root } = host
  const { table, cell } = at
  if (!cell.isConnected) return false
  const why = blockedReason(action, at)
  if (why) {
    host.tip(why)
    return false
  }
  if (document.activeElement !== root) root.focus({ preventScroll: true })
  if (caretCell(root)?.cell !== cell) placeCaretIn(cell)
  // 只有表头时在表头上「上方插入行」：先补一个空的表身，Vditor 把原来的表头挪进去
  if (action === 'rowAbove' && at.header && !table.tBodies.length) table.append(document.createElement('tbody'))
  const align = alignOf(action)
  const before = align ? Array.from(table.rows, (r) => Array.from(r.cells, (c) => c.getAttribute('align'))) : []
  const [key, code, shift] = VDITOR_KEYS[action]
  const ev = new KeyboardEvent('keydown', {
    key: shift && !VDITOR_MAC ? ({ '=': '+', '-': '_' }[key] ?? key) : key,
    code,
    shiftKey: shift,
    metaKey: VDITOR_MAC,
    ctrlKey: !VDITOR_MAC,
    bubbles: true,
    cancelable: true
  })
  dispatched.add(ev)
  root.dispatchEvent(ev)
  // Vditor 没处理（光标不在它认的格子里）
  if (!ev.defaultPrevented || !table.isConnected) return false
  if (align) {
    const next = at.align === align ? null : align
    Array.from(table.rows).forEach((r, i) =>
      Array.from(r.cells).forEach((c, j) => {
        const to = j === at.col ? next : before[i]?.[j]
        if (to) c.setAttribute('align', to)
        else c.removeAttribute('align')
      })
    )
  }
  for (const c of Array.from(table.querySelectorAll('[align="null"]'))) c.removeAttribute('align')
  // 表身里的 th 换成 td（属性、里面的内容不变）：「上方插入行」把原来的表头挪进表身时，Vditor 只换不带属性的 <th>，
  // 有对齐、data-short（tableCells.ts）的还是 th，在它上面接着做时 Vditor 当成表头（报错、存成两行表头，或者删掉整个表身）
  for (const th of Array.from(table.querySelectorAll('tbody th'))) {
    const td = document.createElement('td')
    for (const a of Array.from(th.attributes)) td.setAttribute(a.name, a.value)
    td.append(...Array.from(th.childNodes))
    th.replaceWith(td)
  }
  const [r, c] = targetOf(action, at)
  const to = table.rows[r]?.cells[c]
  if (to) placeCaretIn(to)
  host.edited()
  root.dispatchEvent(new Event(TABLE_CHANGED))
  return true
}

/**
 * 表格的快捷键（见文件开头）：光标在格子里时拦下、交给 runTableAction。el：Vditor 挂载的元素；host()：编辑器准备好了时给出编辑区等。
 * 在捕获阶段先于 Vditor 和 editorKeys.ts 看。返回取消的函数
 */
export function watchTableKeys(el: HTMLElement, host: () => TableHost | null): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (dispatched.has(e) || e.defaultPrevented || e.isComposing) return
    const action = tableActionOfKey(e)
    const h = action ? host() : null
    if (!action || !h) return
    const at = caretCell(h.root)
    const cell = at ? null : caretCellElement()
    // HTML 块预览里的表格（tableCellOf 不算它；右键时光标会落进去）：Vditor 自己也会改它、改了存不进去——拦下，什么都不做（和表格外面一样）
    if (!at && !(cell && h.root.contains(cell) && cell.closest('.vditor-ir__preview'))) return
    e.preventDefault()
    e.stopPropagation()
    if (at) runTableAction(h, at, action)
  }
  el.addEventListener('keydown', onKey, true)
  return () => el.removeEventListener('keydown', onKey, true)
}
