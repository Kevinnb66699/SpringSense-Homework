// Markdown 编辑器（Vditor 即时渲染）的撤销。Vditor 改动后停顿 undoDelay（800ms）才记一步（node_modules/vditor/src/ts/undo/index.ts，
// 计时在 ir/process.ts 的 processAfterRender），打开时的样子（撤销栈的最底下）也是打开后停顿 800ms 才记下。这样有两处会丢字：
// - 刚打完字、还不到 800ms 就按 ⌘Z：Vditor 从上一次记下的样子往回撤，刚打的这一段没记下，跟着没了，⇧⌘Z 也回不来；
//   撤销后打了字马上按 ⇧⌘Z 也一样（重做从上一次记下的样子往前做，刚打的字没了）。
//   这里在撤销、重做之前先把还没记下的改动记成一步（flush）：⌘Z 只撤掉刚打的这一段，⇧⌘Z 还回来；撤销后打了字，⇧⌘Z 就没有能重做的了，字不丢。
// - 打开后不到 800ms 就打字：打字把那次计时推后了，记下的「打开时的样子」里已经有刚打的字，再也撤不回打开时。
//   这里在第一次改动之前（按键、输入、粘贴、剪切、拖入、点击）还没记下就马上记下（base），打开时的样子总在最底下。
// 一步有多大不变：还是停顿够 800ms 算一步，只是按 ⌘Z 时还没停够的那一段也算一步。
// 记打开时的样子带着的光标（base、Vditor 第一次按键时的 recordFirstPosition）都用编辑区的复制品记（caretCopy），不动编辑区本身。
// 用到 Vditor 的私有字段和内部做法（撤销、重做栈，ir.processTimeoutId，记撤销时编辑区里有 <wbr> 就拿它当光标），vditor 固定在 3.11.3（安装包指纹里有它），升级时要重新核对
import type Vditor from 'vditor'
import { isMod } from './editorKeys'

type Editor = Vditor['vditor']

/** 即时渲染的撤销、重做栈（Vditor 的私有字段） */
const stacksOf = (v: Editor): { undoStack: unknown[]; redoStack: unknown[] } =>
  (v.undo as unknown as { ir: { undoStack: unknown[]; redoStack: unknown[] } }).ir

/** 第一次改动之前会先来的事件（在编辑器外层的捕获阶段听，先于编辑器里所有的处理） */
const BEFORE_EDIT = ['keydown', 'beforeinput', 'paste', 'cut', 'drop', 'click', 'compositionstart']

/** ⌘Z（Windows 上 Ctrl+Z）撤销，不是 ⇧⌘Z。和 Vditor 认的一样（isMod）：macOS 上的 Ctrl+Z、Windows 上的 Win+Z 不撤销，也就不能把正在打的一段截成一步 */
export const isUndoKey = (e: KeyboardEvent): boolean => isMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z'

/**
 * 光标在编辑区 root 里时：root 复制一份、在光标处放一个 <wbr>；不在时是 null。Vditor 记撤销时看到编辑区里有 <wbr> 就拿它当光标，自己不插光标标记、记完也不重设选区。
 * 给在按键里（字还没打进去）记光标的两处用（base、recordFirstPosition）：Vditor 在编辑区本身里插一个光标标记再拿掉，光标所在的文字节点被拆成两个，
 * 表格格子里接着按的 ⇧↵ 就丢了换行（存成 xW，不是 x<br />W）；base 记完还会重设选区，在按键里重设选区，Windows 上的 Chrome 第一次输入会乱（见 Vditor 的 recordFirstPosition）
 */
function caretCopy(root: HTMLPreElement): HTMLPreElement | null {
  const sel = getSelection()
  const r = sel?.rangeCount ? sel.getRangeAt(0) : null
  if (!r || !root.contains(r.startContainer) || root.querySelector('wbr')) return null
  // 光标所在的节点在复制品里的位置：从编辑区往下每一层是第几个子节点
  const path: number[] = []
  for (let n = r.startContainer; n !== root && n.parentNode; n = n.parentNode) path.unshift(Array.from(n.parentNode.childNodes).indexOf(n as ChildNode))
  const copy = root.cloneNode(true) as HTMLPreElement
  const at = document.createRange()
  at.setStart(path.reduce<Node>((n, i) => n.childNodes[i], copy), r.startOffset)
  at.insertNode(document.createElement('wbr'))
  return copy
}

export interface UndoKeeper {
  /** 马上要改内容了：打开时的样子还没记下就现在记下（撤销栈的最底下），光标在编辑区里时连光标一起记 */
  base(): void
  /** 还没记下的改动（刚打的字）现在记成一步：接着由程序改的内容（AI 订正）自己算一步，不和刚打的字合在一起 */
  flush(): void
  stop(): void
}

/**
 * 编辑器准备好时（Vditor 的 after 里：打开时的那次计时刚定好，撤销栈还是空的）调用。v：Vditor 内部的对象；target：编辑器的外层（工具条、查找栏也在里面）。
 * 「有还没记下的改动」看 Vditor 的计时：每次改动后 Vditor 都重新定一次计时（ir.processTimeoutId 换了），到时记一步；
 * 上次记下、撤销、重做之后又换过了，就是还有没记下的（撤销、重做自己定的那次到时不记，所以之后从它算）
 */
export function keepUndo(v: Editor, target: EventTarget): UndoKeeper {
  const undo = v.undo
  const ir = v.ir
  if (!undo || !ir) return { base: () => {}, flush: () => {}, stop: () => {} }
  // 打开时 Vditor 定的那次计时：到时记下打开时的样子
  const opening = ir.processTimeoutId
  let seen = opening
  const add = undo.addToUndoStack.bind(undo)
  const back = undo.undo.bind(undo)
  const forth = undo.redo.bind(undo)
  undo.addToUndoStack = (vd) => {
    add(vd)
    seen = ir.processTimeoutId
  }
  // 停顿后记撤销时 Vditor 会把选区重新设回编辑区（addCaret 的 setFocus），Chromium 里这会把焦点拉回编辑区：
  // 焦点已经去了别处（另一栏、文件树、查找栏、菜单）时就被抢回来了（分两栏时 ⌘F、打字跑到这一栏）。
  // 只在焦点就在这个编辑区里、或者哪儿都不在（body）时才让它重设选区
  const root = ir.element
  const caret = undo as unknown as { addCaret?: (vd: unknown, setFocus?: boolean) => string }
  const addCaret = caret.addCaret?.bind(undo)
  if (addCaret)
    caret.addCaret = (vd, setFocus = false) => {
      const a = document.activeElement
      return addCaret(vd, setFocus && (!a || a === document.body || root.contains(a)))
    }
  // 还没记下打开时的样子时不管：第一次改动前 base 已经记下了，这时还空着就是没改过
  const flush = (): void => {
    if (stacksOf(v).undoStack.length && ir.processTimeoutId !== seen) undo.addToUndoStack(v)
  }
  undo.undo = (vd) => {
    flush()
    back(vd)
    seen = ir.processTimeoutId
  }
  undo.redo = (vd) => {
    flush()
    forth(vd)
    seen = ir.processTimeoutId
  }

  // 光标在编辑区里时让 Vditor 拿带着光标的复制品当编辑区来记（见 caretCopy），编辑区本身和选区一点不动
  const onCopy = (record: () => void): void => {
    const root = ir.element
    const copy = caretCopy(root)
    if (copy) ir.element = copy
    try {
      record()
    } finally {
      ir.element = root
    }
  }
  // Vditor 每次按键都来给打开时的样子补上光标：只在撤销栈里只有打开时的样子、没有能重做的、之后还没改过（内容和记下的一样）时记得上，
  // 别的时候它什么都不做，也就不复制编辑区（长文件每次按键都复制一遍太慢）。
  // 这个按键里 base 刚记下打开时的样子（basedOn）：记下的就是现在的光标，不用再记一遍（又要复制两遍编辑区）
  const first = undo.recordFirstPosition.bind(undo)
  let basedOn: Event | null = null
  undo.recordFirstPosition = (vd, e) => {
    const { undoStack, redoStack } = stacksOf(v)
    if (e !== basedOn && undoStack.length === 1 && !redoStack.length && ir.processTimeoutId === seen) onCopy(() => first(vd, e))
  }

  const base = (): void => {
    if (stacksOf(v).undoStack.length) return
    onCopy(() => undo.addToUndoStack(v))
    // 打开时的那次计时还没被改动换掉：它要记的已经记下了，不让它再记（光标挪过之后它会多记一步只差光标的）
    if (ir.processTimeoutId === opening) clearTimeout(opening)
  }
  const onEvent = (e: Event): void => {
    if (!stacksOf(v).undoStack.length) basedOn = e
    base()
    // 撤销栈里只有打开时的样子时，Vditor 的撤销按钮是灰的，⌘Z 什么都不做：先记下这一步，Vditor 接着处理这个 ⌘Z 时就能撤销
    const key = e as KeyboardEvent
    if (e.type === 'keydown' && !key.isComposing && isUndoKey(key)) flush()
  }
  for (const type of BEFORE_EDIT) target.addEventListener(type, onEvent, true)
  return {
    base,
    flush,
    stop: () => {
      for (const type of BEFORE_EDIT) target.removeEventListener(type, onEvent, true)
    }
  }
}
