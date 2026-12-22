// 文件树里多选、拖动移动（#38）的纯函数：选中模型、能不能放、重名时一个一个问、移动 / 撤销之后路径怎么跟着变、拖到两头时滚多快、拖到编辑区上在哪一栏打开；
// 文件栏的撤销 / 重做（⌘Z / ⇧⌘Z）：哪个键、提示怎么说
import type { FileActionKind, FileNode, FileUndoResult, MoveChoice, MoveConflict } from '@shared/types'
import { baseName, isUnder, parentDir } from './fileKind'
import type { Group } from './useEditorTabs'

/** 拖的是文件树里的项目（不是从 Finder 拖进来的文件）：dataTransfer 里放这个类型，值是 TreeDragItem[] 的 JSON */
export const TREE_DRAG_TYPE = 'application/x-springsense-tree-items'

export interface TreeDragItem {
  path: string
  type: 'file' | 'dir'
}

/** 拖的里面有文件（不全是文件夹）：另外放这个类型（拖着的时候读不到内容，拖到编辑区上时靠它知道能不能打开） */
export const TREE_FILES_TYPE = 'application/x-springsense-tree-has-file'

/** 这次拖动是不是文件树里发起的（拖着的时候读不到内容，只看得到类型） */
export const isTreeDrag = (dt: DataTransfer | null | undefined): boolean => Array.from(dt?.types ?? []).includes(TREE_DRAG_TYPE)

/** 文件树里拖的里面有文件（见 TREE_FILES_TYPE） */
export const hasTreeFiles = (dt: DataTransfer | null | undefined): boolean => Array.from(dt?.types ?? []).includes(TREE_FILES_TYPE)

/** 松手时读出拖的是哪些（读不出来、不对的是空） */
export function treeDragItems(dt: DataTransfer | null | undefined): TreeDragItem[] {
  try {
    const v: unknown = JSON.parse(dt?.getData(TREE_DRAG_TYPE) || '[]')
    if (!Array.isArray(v)) return []
    return v.filter((x): x is TreeDragItem => !!x && typeof x.path === 'string' && !!x.path && (x.type === 'file' || x.type === 'dir'))
  } catch {
    return []
  }
}

/**
 * 文件树的选中：paths = 多选着的行（⌘ 点、⇧ 点之后；null = 没在多选，和以前一样高亮当前打开的文件、点过的文件夹）；
 * anchor = ⇧ 点选范围的起点（最近一次不按 ⇧ 点的那一行）
 */
export interface TreeSelection {
  paths: string[] | null
  anchor: string | null
}

/** plain = 平常的点（只选它，回到平常的高亮）；toggle = ⌘ 点（加上 / 去掉它）；range = ⇧ 点、⇧↑↓（从 anchor 到它，按看得见的顺序） */
export type SelectHow = 'plain' | 'toggle' | 'range'

/** 点一行时按着哪个键：⇧ = 选一段，⌘（Windows 上 Ctrl）= 加上 / 去掉，都没按 = 平常的点 */
export const selectHowOf = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): SelectHow => (e.shiftKey ? 'range' : e.metaKey || e.ctrlKey ? 'toggle' : 'plain')

/** 磁盘上已经没有了（已删除、还没提交）：文件看改动标记，文件夹是里面都是这样的（只因为里面有删掉的文件才显示着）。这样的拖不动 */
export function isGoneNode(n: FileNode): boolean {
  return n.type === 'file' ? n.gitStatus === 'deleted' : !!n.children?.length && n.children.every(isGoneNode)
}

const byOrder = (paths: string[], order: string[]): string[] => [...paths].sort((a, b) => order.indexOf(a) - order.indexOf(b))

/**
 * 点了 path 这一行之后的选中。order：看得见的行（从上往下）；shown：没在多选时高亮着的行（⌘ 点时从它们开始加，⇧ 点时从它开始选）；
 * start：没在多选时 ⇧ 选范围从哪开始（用键盘 ⇧↑↓ 时是焦点所在的那一行）
 */
export function selectRows(sel: TreeSelection, path: string, how: SelectHow, order: string[], shown: string[] = [], start: string | null = null): TreeSelection {
  const visible = (p: string | null | undefined): p is string => !!p && order.includes(p)
  if (how === 'plain' || !visible(path)) return how === 'plain' ? { paths: null, anchor: path } : sel
  if (how === 'toggle') {
    const cur = (sel.paths ?? shown).filter(visible)
    const next = cur.includes(path) ? cur.filter((p) => p !== path) : [...cur, path]
    return { paths: next.length ? byOrder(next, order) : null, anchor: path }
  }
  const anchor = [sel.paths ? sel.anchor : start, sel.anchor, shown[0]].find(visible) ?? path
  const [a, b] = [order.indexOf(anchor), order.indexOf(path)].sort((x, y) => x - y)
  return { paths: order.slice(a, b + 1), anchor }
}

/** 多选着、现在看得见的行（收起了的文件夹里的、已经不在了的不算）；一个都没有是 null */
export function visibleSelection(sel: TreeSelection, order: string[]): string[] | null {
  const shown = sel.paths?.filter((p) => order.includes(p)) ?? []
  return shown.length ? shown : null
}

/** 选了文件夹又选了它里面的：只留文件夹（里面的跟着走） */
export function topLevel(paths: string[]): string[] {
  return paths.filter((p, i) => paths.indexOf(p) === i && !paths.some((q) => q !== p && isUnder(p, q)))
}

/** 从 path 这一行开始拖时拖哪些：它是多选着的之一就拖所有选中的（按看得见的顺序），不然只拖它；canDrag：能不能拖（已删除的不能） */
export function dragItemsOf(selected: string[] | null, path: string, typeOf: (p: string) => 'file' | 'dir' | undefined, canDrag: (p: string) => boolean): TreeDragItem[] {
  const paths = selected?.includes(path) ? topLevel(selected) : [path]
  return paths.flatMap((p) => {
    const type = typeOf(p)
    return type && canDrag(p) ? [{ path: p, type }] : []
  })
}

/** 拖到 dest 文件夹上：ok = 松手会移动；same = 都已经在这个文件夹里（松手什么都不变）；self = 有文件夹要移到它自己（或它里面的文件夹）里，不行 */
export function dropCheck(items: TreeDragItem[], dest: string): 'ok' | 'same' | 'self' {
  if (items.some((it) => it.type === 'dir' && isUnder(dest, it.path))) return 'self'
  return items.every((it) => parentDir(it.path) === dest) ? 'same' : 'ok'
}

/**
 * 文件栏底部的提示：tree = 在文件栏里拖着（松手会移到哪，见 useTreeDrag 的 target），finder = 从 Finder 拖进来松手会复制到的文件夹；
 * denied = 不能放（红色）。都没有是 null
 */
export function dropHintOf(tree: { dir: string; ok: boolean } | null, finder: string | null, rootName = ''): { text: string; denied: boolean } | null {
  if (tree) return { text: tree.ok ? `松开鼠标，移到「${baseName(tree.dir) || rootName}」` : '不能把文件夹移到它自己里面', denied: !tree.ok }
  return finder !== null ? { text: `松开鼠标，复制到「${baseName(finder) || rootName}」文件夹`, denied: false } : null
}

/** 下一个要问的重名（按顺序）；都定了是 null */
export function nextConflict(conflicts: MoveConflict[], resolutions: Record<string, MoveChoice>): MoveConflict | null {
  return conflicts.find((c) => !resolutions[c.from]) ?? null
}

/** 用户对 c 选了 choice；all = 勾了「对所有冲突都这样」：还没问到的也这样（不能替换的那几个选「替换」时还要单独问） */
export function applyChoice(
  conflicts: MoveConflict[],
  resolutions: Record<string, MoveChoice>,
  c: MoveConflict,
  choice: MoveChoice,
  all: boolean
): Record<string, MoveChoice> {
  const next = { ...resolutions, [c.from]: choice }
  if (all) for (const x of conflicts) if (!next[x.from] && (choice !== 'replace' || x.canReplace)) next[x.from] = choice
  return next
}

/** 移动、撤销之后路径跟着变：在 moves 的某一项里（或就是它）的换到新的位置，别的不变 */
export function remapPath(path: string, moves: { from: string; to: string }[]): string {
  const m = moves.find((x) => isUnder(path, x.from))
  return m ? m.to + path.slice(m.from.length) : path
}

/** 移动之后展开着的文件夹：移动了的跟着换路径；reveal 里的（移过去的项目）所在的文件夹和更上级都展开，看得见它们（rootDir 本身一直开着） */
export function expandedAfter(keys: string[], moves: { from: string; to: string }[], reveal: string[], rootDir: string): string[] {
  const out = keys.map((k) => remapPath(k, moves))
  for (const p of reveal) for (let d = parentDir(p); d && d !== rootDir; d = parentDir(d)) out.push(d)
  return [...new Set(out)]
}

/** 移好了的提示：已移到「images」/ 已把 3 项移到「images」；重名改了名字、替换了的说一下 */
export function moveMessage(moved: { from: string; to: string }[], dest: string, replaced: number, rootName = ''): string {
  const renamed = moved.filter((m) => baseName(m.from) !== baseName(m.to))
  const where = baseName(dest) || rootName
  const head = moved.length === 1 ? `已移到「${where}」` : `已把 ${moved.length} 项移到「${where}」`
  const notes = [
    renamed.length === 1 ? `重名的改叫「${baseName(renamed[0].to)}」` : renamed.length ? `${renamed.length} 项重名的名字后面加了编号` : '',
    replaced ? `替换了 ${replaced} 项（原来的会移到废纸篓）` : ''
  ].filter(Boolean)
  return notes.length ? `${head}，${notes.join('，')}` : head
}

/** 删好了的提示：已移到废纸篓 / 已把 3 项移到废纸篓（先放着，不再能撤销时才真的移过去） */
export const trashMessage = (n: number): string => (n === 1 ? '已移到废纸篓' : `已把 ${n} 项移到废纸篓`)

/** 焦点在文件栏里时按的 ⌘Z / ⇧⌘Z（Windows 上 Ctrl）：撤销 / 重做文件栏里的操作；别的键是 null。输入法正在输入时不管 */
export function historyKeyOf(e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; isComposing?: boolean }): 'undo' | 'redo' | null {
  if (e.isComposing || e.altKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return null
  return e.shiftKey ? 'redo' : 'undo'
}

const VERB: Record<FileActionKind, string> = { move: '移动', delete: '删除', rename: '重命名', create: '新建', import: '复制', edit: '修改' }

/** 撤销历史里的一步怎么说：移动「笔记.md」、删除 3 项 */
export function stepLabel(kind: FileActionKind, names: string[]): string {
  return VERB[kind] + (names.length === 1 ? `「${names[0]}」` : names.length ? ` ${names.length} 项` : '')
}

/** 撤销（back）/ 重做了一步之后的提示：已撤销：移动「笔记.md」；有做不成的说原因，都没做成时说「没能撤销」 */
export function undoneMessage(back: boolean, r: FileUndoResult): string {
  const what = back ? '撤销' : '重做'
  const label = stepLabel(r.kind, r.names)
  if (!r.failed.length) return `已${what}：${label}`
  const why = r.failed.map((f) => f.error).join('；')
  if (!r.moves.length && !r.restored.length && !r.removed.length) return `没能${what}：${label}。${why}`
  return `已${what}：${label}，但有 ${r.failed.length} 项没能${what}：${why}`
}

/** 拖到文件栏上下两头 edge 像素以内时每一帧滚多少（越靠边越快，最多 max；往上是负数）；不在两头是 0 */
export function autoScrollStep(y: number, top: number, bottom: number, edge = 28, max = 12): number {
  if (bottom - top < edge * 3) return 0
  if (y < top + edge) return -Math.ceil(max * Math.min(1, (top + edge - y) / edge))
  if (y > bottom - edge) return Math.ceil(max * Math.min(1, (y - bottom + edge) / edge))
  return 0
}

/**
 * 文件树里的文件拖到编辑区上，松手时在哪打开：main = 不分栏时的左半边（就在这一栏），half = 不分栏时的右半边（在右边打开），
 * 0 / 1 = 分栏时的左边 / 右边那一栏（按右边那栏的左边分）。还没打开任何文件时整个编辑区都是 main
 */
export type OpenZone = 'main' | 'half' | Group

export function openZoneOf(x: number, area: { left: number; right: number }, rightLeft: number | null, split: boolean, empty: boolean): OpenZone {
  if (empty) return 'main'
  if (split) return x >= (rightLeft ?? area.right) ? 1 : 0
  return x >= area.left + (area.right - area.left) / 2 ? 'half' : 'main'
}

/** 放在这一块上时开在哪一栏 */
export const groupOfZone = (z: OpenZone): Group => (z === 'half' || z === 1 ? 1 : 0)
