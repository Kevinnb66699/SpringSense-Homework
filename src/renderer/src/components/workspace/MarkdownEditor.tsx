import { useEffect, useRef, useState } from 'react'
import Vditor from 'vditor'
import 'vditor/dist/index.css'
import { replaceOnce } from '@shared/aiFix'
import type { ReadingPosition } from '@shared/types'
import { useDarkMode } from '../../hooks/useDarkMode'
import type { TextApplier } from '../../hooks/useEditorTabs'
import { useFindReplace } from '../../hooks/useFindReplace'
import { useTableTools } from '../../hooks/useTableTools'
import { useFeedback } from '../../lib/feedback'
import { cx } from '../../ui/format'
import { IconCheckCircle } from '../../ui/icons'
import { watchFormatKeys, type FormatKeys } from './editorFormat'
import { caretLine, clampToLine, dropTrailingBreak, fitEmphasis, handleEditorKey, isMod, type LineBreak } from './editorKeys'
import FindBar from './FindBar'
import { IconImagePlus } from './icons'
import { useLute } from './lute'
import { keepSourceBlocks, type SourceBlocks } from './markdownBlocks'
import { keepHardBreaks } from './markdownBreaks'
import { closeDollarLines, holdDollars, watchDollars, type HeldDollars } from './markdownDollars'
import { linkRefDest, resolveLink } from './markdownLinks'
import { mathOptions } from './markdownMath'
import { watchMathCaret } from './markdownMathCaret'
import { keepMathLines, oneLineMath } from './markdownMathLines'
import { keepMermaidOutOfUndo, stripMermaid, watchMermaidEditor, type MermaidWatch } from './markdownMermaid'
import { watchPaste } from './markdownPaste'
import { skipHiddenOutline, touchedTables, trackEditorHeight } from './markdownPerf'
import { keepCellPipes, watchTableCells } from './markdownTables'
import { keepTaskMarkers } from './markdownTasks'
import { keepUndo, type UndoKeeper } from './markdownUndo'
import MarkdownToolbar from './MarkdownToolbar'
import { watchMathFallback } from './mathFallback'
import { followLink } from './openLink'
import { caretOf, caretRange, followScroll, selectCaret, textOffset, watchInput } from './readingPosition'
import { watchTableKeys, type TableHost } from './tableActions'
import { markTableCells } from './tableCells'
import TableTools from './TableTools'
import md from './markdown.module.css'
import styles from './MarkdownEditor.module.css'

interface Props {
  /** 初始内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  /** 这个 md 在仓库里的路径：链接里的相对路径相对它所在的文件夹 */
  docPath: string
  /** ⌘ + 点击了指向仓库里文件的链接（仓库内路径） */
  onOpenFile(path: string): void
  /** 图片保存的位置，如 assignment-03/assets/（拖入图片时的提示） */
  assetsDir: string
  onChange(value: string): void
  /** 编辑器里刚有输入（onChange 有约 800ms 延迟，先据此标记为未保存） */
  onEdited(): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
  /** 注册取值函数，保存/判断未保存时立即取到最新内容 */
  registerGetter(getter: (() => string) | null): void
  /** 注册改字函数（AI 订正「应用」时把一处改到编辑器里，⌘Z 能撤回） */
  registerApplier?(applier: TextApplier | null): void
  /** 上次读到哪（这次运行期间记着的）：打开时滚回去；光标等焦点进来时再放回去（见下面的 pending），不抢焦点 */
  position?: ReadingPosition | null
  /** 滚动、移动光标之后报告读到哪 */
  onPosition?(p: ReadingPosition): void
  /** 工具条最右边放的东西（「即时渲染 | 源码 + 预览」） */
  toolbarEnd?: React.ReactNode
}

/** 会修改内容的按键（方向键、单独的修饰键、⌘C 等不算） */
function isEditKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey) return false
  return e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Tab'
}

const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/**
 * Typora 式 Markdown 编辑器（Vditor 即时渲染模式），资源从本地 ./vditor 加载。
 * 工具条是自己画的（MarkdownToolbar：标题 / 加粗 / 列表 / 公式 / 表格 / 图片），点击时转给隐藏起来的 Vditor 原生工具条执行；
 * 原生工具条保留完整，快捷键（⌘B、⌘I…）照常可用，⌘H、⌘M 留给系统（隐藏、最小化窗口），⌘J 留给开关终端，Tab 等见 editorKeys.ts。
 * 链接和 Typora、VS Code 一样：点一下是把光标放进去改它，⌘ + 点击（Windows 上 Ctrl + 点击）才打开。
 */
export default function MarkdownEditor(props: Props): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const vditorRef = useRef<Vditor | null>(null)
  const formatRef = useRef<FormatKeys | null>(null)
  const latest = useRef(props)
  latest.current = props
  const { linkBase } = props
  const feedback = useFeedback()
  const feedbackRef = useRef(feedback)
  feedbackRef.current = feedback
  // 按着 ⌘ 时链接显示成可以点的样子
  const [linkKeys, setLinkKeys] = useState(false)
  const dark = useDarkMode()
  const darkRef = useRef(dark)
  darkRef.current = dark
  // Mermaid 图（markdownMermaid.ts）：深浅色换了要重画
  const mermaidRef = useRef<MermaidWatch | null>(null)
  const [ready, setReady] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const [saved, setSaved] = useState<string | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // 查找、替换（⌘F / ⌥⌘F，见 useFindReplace）
  const find = useFindReplace(hostRef, ready ? vditorRef.current : null, props.docPath)
  // 打过中文标点补丁的 Lute 加载好了才建编辑器（lute.ts）
  const lute = useLute()
  // 表格的行和列：表格上面的小工具条、格子里的右键菜单（useTableTools、tableActions.ts）；快捷键在下面的 watchTableKeys
  const tableHost = useRef<() => TableHost | null>(() => null)
  const tableTools = useTableTools(wrapRef, () => tableHost.current(), ready)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !lute) return
    // 每个实例挂在自己的子元素上：未初始化完就被卸载时，让它在脱离文档的元素上完成后再销毁
    const el = document.createElement('div')
    host.appendChild(el)
    const initial = latest.current.value
    // 打开后才有：取内容时只重写改了的块，别的块照原文；内容回到打开时的样子时就是原文，Vditor 的格式规范化不会被当成修改（markdownBlocks.ts）
    let blocks: SourceBlocks | null = null
    let save: ((html: string, md?: string) => string) | null = null
    // 打开后才有：行首打的 $$ 先不变成公式块（markdownDollars.ts）
    let held: HeldDollars | null = null
    // 打开后才有：撤销前先记下还没记下的改动、第一次改动前先记下打开时的样子（markdownUndo.ts）
    let undo: UndoKeeper | null = null
    // ⌘B / ⌘I / ⌘K（editorFormat.ts）：没打字的空 ** 取内容时不算
    let format: FormatKeys | null = null
    // 打开后才有：Mermaid 代码块画成图（markdownMermaid.ts）
    let mermaid: MermaidWatch | null = null
    let disposed = false
    let isReady = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // 读到哪（readingPosition.ts）：滚动跟着记。光标：打开时记着的、离开编辑区时的光标先不放（放进编辑区就会抢走焦点），
    // 等焦点不是点进来的时候（Tab 键、焦点放回来等）再放，滚动不动——在编辑器里点了、按了键、拖了东西进来就不放了，以那一下为准
    let stopFollow: (() => void) | null = null
    let stopHeight: (() => void) | null = null
    let pending: ReadingPosition['caret'] | null = null
    let lastCaret: ReadingPosition['caret'] | null = null
    const dropPending = (): void => {
      pending = null
    }
    const wrap = wrapRef.current
    for (const type of ['pointerdown', 'keydown', 'dragenter']) wrap?.addEventListener(type, dropPending, true)
    /** 最近滚到哪：焦点进来时浏览器先把光标（编辑区开头）滚进来，放好光标后滚回这里 */
    let lastTop = 0
    let caretFrame = 0

    // 编辑区的 HTML，不带 Mermaid 图（markdownMermaid.ts：图不进保存的内容）
    const irHtml = (): string => stripMermaid(vditor.vditor.ir?.element.innerHTML ?? '')
    // 取内容用的编辑区 HTML：行首打了 $$、还没变成公式块的按空公式块算（markdownDollars.ts）；raw 是编辑区原样的（都不带 Mermaid 图）。
    // format.strip 要拿编辑区原样的 innerHTML 和它自己看到的比，所以在它之后才去掉图
    const prepared = (): { raw: string; html: string } => {
      const full = vditor.vditor.ir?.element.innerHTML ?? ''
      const raw = stripMermaid(full)
      const html = stripMermaid(format?.strip(full) ?? full)
      return { raw, html: held ? closeDollarLines(html, held.spin) : html }
    }
    // 取内容：有还没变成公式块的 $$ 时，Vditor 转出的整篇（v）里是落单的 $$ 行，不能用
    const content = (v?: string): string | undefined => {
      const { raw, html } = prepared()
      return save?.(html, html === raw ? v : undefined)
    }
    const current = (): string => content() ?? vditor.getValue()
    // AI 订正（「应用」）：在现在的内容里换掉这一处，整篇按新的内容重画（Vditor 的 setValue）。刚打的、还没记下的字先记成一步，
    // 订正自己马上记一步（不等停顿 800ms）：⌘Z 只撤回这处订正，刚打的字还在。取内容改成按换好的原文对齐（markdownBlocks.ts 的 rebase）：
    // 没再改就是换好的原文本身，换上去的那一段也不由 Lute 重写（表格不重新对齐，同一张表里后面几处订正的原文还找得到，和改磁盘上的文件一样）
    const applyFix: TextApplier = (find, replace) => {
      const v = vditor.vditor
      const next = disposed || !isReady || !v.ir || !v.undo ? null : replaceOnce(current(), find, replace)
      if (next === null || !v.ir || !v.undo) return false
      undo?.base()
      undo?.flush()
      vditor.setValue(next)
      clearTimeout(v.ir.processTimeoutId)
      blocks?.rebase(next, prepared().html)
      latest.current.onEdited()
      latest.current.onChange(current())
      v.undo.addToUndoStack(v)
      return true
    }

    const vditor: Vditor = new Vditor(el, {
      mode: 'ir',
      cdn: './vditor',
      lang: 'zh_CN',
      height: '100%',
      value: initial,
      theme: darkRef.current ? 'dark' : 'classic',
      cache: { enable: false },
      // 原生工具条隐藏起来，由上面自己画的工具条驱动；保留完整的按钮让快捷键继续有效。
      // 标题 ⌘H、表格 ⌘M 不要（留给系统隐藏、最小化窗口；标题还有 ⌥⌘1–6）；任务列表 ⌘J 不要（留给开关终端）；缩进按钮只给 Tab 用，不要它的快捷键
      toolbar: [
        { name: 'headings', hotkey: '' },
        'bold',
        'italic',
        'strike',
        'link',
        '|',
        'list',
        'ordered-list',
        { name: 'check', hotkey: '' },
        { name: 'outdent', hotkey: '' },
        { name: 'indent', hotkey: '' },
        '|',
        'quote',
        'code',
        'inline-code',
        { name: 'table', hotkey: '' },
        'upload',
        '|',
        'undo',
        'redo'
      ],
      // 代码、公式、HTML 块里按 Tab 插入 4 个空格（别处的 Tab 在 editorKeys.ts 里先处理掉了）
      tab: '    ',
      // 代码块（echarts / mermaid 等）Vditor 只显示代码、不渲染：这些渲染器会执行文件里的脚本。公式仍用 KaTeX 渲染；
      // Mermaid 由我们自己画成不能运行任何东西的图片（markdownMermaid.ts、mermaidRender.ts）
      preview: { maxWidth: 580, math: mathOptions(), markdown: { linkBase, codeBlockPreview: false } },
      // 链接由下面的点击处理（⌘ + 点击才打开）
      link: { isOpen: false },
      // 双击图片不弹 Vditor 的大图：它的关闭按钮是行内 onclick，被 CSP 拦下，弹出来就关不掉了
      image: { isPreview: false },
      upload: {
        accept: 'image/*',
        multiple: true,
        handler: async (files: File[]) => {
          const images = files.filter((f) => f.type.startsWith('image/'))
          if (!images.length) vditor.tip('只能插入图片', 3000)
          for (const file of images) {
            const rel = await latest.current.uploadImage(file)
            if (rel && !disposed) {
              vditor.insertValue(`![](${rel})`)
              clearTimeout(savedTimer.current)
              setSaved(decodeURI(rel))
              savedTimer.current = setTimeout(() => setSaved(null), 3000)
            }
          }
          return null
        }
      },
      // v 是 Vditor 刚从编辑区转出的整篇，传进去省一次转换。卸载之后不报告：Vditor 销毁时不停掉它延迟的回调，
      // 报上来的是销毁前的旧内容（换成源码模式、从磁盘重新载入之后会把新内容盖掉）
      input: (v) => !disposed && latest.current.onChange(content(v) ?? v),
      after: () => {
        if (disposed) {
          vditor.destroy()
          return
        }
        markTableCells(el)
        // 任务列表存成勾选框后面一个空格，没改的项照原文（markdownTasks.ts）；要在 keepHardBreaks 之前换
        keepTaskMarkers(vditor.vditor.lute, initial)
        // 段落里的硬换行（⇧↵ 插入的、文件里原有的）保存时不变成软换行（markdownBreaks.ts）
        keepHardBreaks(vditor.vditor.lute, initial)
        // 公式块：原文写成一行的 $$…$$ 存回一行，列表项里的引用后面不多一行「>」，公式块前后新开的空行没打字不存（markdownMathLines.ts）
        keepMathLines(vditor.vditor.lute, initial, vditor.vditor.ir?.element)
        // 表格格子里的「|」存成「\|」，不把这一格断开，表格前面不多空一行（markdownTables.ts）；要在 keepSourceBlocks 之前换
        keepCellPipes(vditor.vditor.lute)
        const kept = keepSourceBlocks(vditor.vditor.lute, initial, irHtml())
        blocks = kept
        save = (html, md) => oneLineMath(kept(html, md), html)
        // 行首打的 $$ 先不变成公式块，接着打字才变（markdownDollars.ts）；要在 keepHardBreaks 之后换
        held = holdDollars(vditor.vditor.lute)
        // 听编辑器外层（工具条、查找栏也在里面）的捕获阶段，先于编辑器里所有的按键处理
        undo = keepUndo(vditor.vditor, wrap ?? el)
        // Mermaid 代码块画成图（markdownMermaid.ts）；Vditor 记撤销时不带图
        keepMermaidOutOfUndo(vditor.vditor.undo)
        if (vditor.vditor.ir) mermaid = mermaidRef.current = watchMermaidEditor(vditor.vditor.ir.element, () => (darkRef.current ? 'dark' : 'default'))
        isReady = true
        vditorRef.current = vditor
        setReady(true)
        latest.current.registerGetter(current)
        latest.current.registerApplier?.(applyFix)
        const ir = vditor.vditor.ir
        if (!ir) return
        // 长文档打字不卡：滚过末尾的留白按量出的高度算、藏着的大纲不生成（markdownPerf.ts）
        if (ir.element.parentElement) stopHeight = trackEditorHeight(ir.element.parentElement)
        skipHiddenOutline(vditor.vditor.outline)
        const saved = latest.current.position ?? null
        stopFollow = followScroll(ir.element, ir.element, 'edit', saved, (p) => latest.current.onPosition?.(p))
        // 「源码 + 预览」里记的光标（按原文里的位置数的）不放
        if (saved?.caret?.view === 'edit') {
          pending = saved.caret
          // 没放光标就点工具条（公式、表格、图片…）时插在记着的光标那里，不是开头
          ir.range = caretRange(ir.element, saved.caret)
        }
        ir.element.addEventListener('scroll', () => (lastTop = ir.element.scrollTop), { passive: true })
        // 切到别的窗口（窗口不在前面了，焦点还在编辑区里）不记：回来时浏览器原样还回焦点和选区，不用再放
        ir.element.addEventListener('blur', () => {
          if (document.hasFocus()) pending = caretOf(ir.element, window.getSelection()) ?? lastCaret
        })
        ir.element.addEventListener('focus', () => {
          if (!pending) return
          const keep = lastTop
          selectCaret(ir.element, pending)
          pending = null
          const placed = caretOf(ir.element, window.getSelection())
          ir.element.scrollTop = keep
          // 浏览器放好焦点后可能还会把光标滚进来；这期间光标被别处换了（程序又放了一次）、用户自己滚了（点了、按了键）就不管
          const moved = watchInput()
          requestAnimationFrame(() => {
            const byUser = moved()
            const now = disposed || byUser ? null : caretOf(ir.element, window.getSelection())
            if (now && now.anchor === placed?.anchor && now.head === placed.head) ir.element.scrollTop = keep
          })
        })
      }
    })

    // KaTeX 渲染不了的公式：预览换成 MathJax 的结果（mathFallback.ts，只动预览，保存的内容、光标、撤销不变）
    const stopMathFallback = watchMathFallback(el, './vditor', { box: md.mathjax, fadeIn: md.mathjaxIn })
    // 点公式块的左右两边、在公式原文第一行 / 最后一行按方向键：光标到公式块前面 / 后面的一行，没有就新开一个空行（markdownMathCaret.ts）
    const stopMathCaret = watchMathCaret(el, () => {
      const root = vditor.vditor.ir?.element
      if (!isReady || disposed || !root) return null
      return {
        root,
        beforeGap: () => {
          undo?.base()
          vditor.vditor.undo?.recordFirstPosition(vditor.vditor, new KeyboardEvent('keydown'))
        }
      }
    })
    // 表格格子里的 Tab / ⇧Tab 把光标放到下一格 / 上一格的最后（不选中），回车后接着打的字不跑到上一行，粘贴几行字、读成块的一行留在这一格里（markdownTables.ts）
    const stopTables = watchTableCells(el, () => {
      const root = vditor.vditor.ir?.element
      if (!isReady || disposed || !root) return null
      return {
        root,
        lute: vditor.vditor.lute,
        edit: (change) => {
          vditor.vditor.undo?.recordFirstPosition(vditor.vditor, new KeyboardEvent('keydown'))
          if (change()) root.dispatchEvent(new Event('input', { bubbles: true }))
        }
      }
    })
    // 表格的快捷键（⌘= ⇧⌘F ⌘- …）：光标在格子里时和工具条、右键菜单一样做（tableActions.ts）
    const tableHostOf = (): TableHost | null => {
      const root = vditor.vditor.ir?.element
      return isReady && !disposed && root ? { root, tip: (text) => vditor.tip(text, 3000), edited: () => latest.current.onEdited() } : null
    }
    tableHost.current = tableHostOf
    const stopTableKeys = watchTableKeys(el, tableHostOf)
    // 行首打的 $$：接着打字时变成公式块，光标离开、编辑区失去焦点、⌘S 时变成空公式块（markdownDollars.ts）。按键要在下面的 handleEditorKey 之前看。
    // 失去焦点时变成的：记着的光标（失去焦点时刚记下的）改到公式块里，焦点回来时放到那里
    const stopDollars = watchDollars(el, () => {
      const root = vditor.vditor.ir?.element
      const math = vditor.vditor.options.preview?.math
      if (!isReady || disposed || !held || !root) return null
      return {
        root,
        held,
        render: (p) => Vditor.mathRender(p, { cdn: './vditor', math }),
        caretMoved: (r) => {
          const at = textOffset(root, r.startContainer, r.startOffset)
          const caret = { anchor: at, head: at }
          pending = lastCaret = caret
          latest.current.onPosition?.({ caret: { ...caret, view: 'edit' } })
        }
      }
    })

    // ⌘B / ⌘I 光标在词里时加在整个词上，没选中文字时插的空记号没打字就离开时去掉，⌘K 选中地址的占位（editorFormat.ts）。按键要在下面的 handleEditorKey 之前看
    format = formatRef.current = watchFormatKeys(el, () => {
      const root = vditor.vditor.ir?.element
      return isReady && !disposed && root ? { root } : null
    })
    // 从飞书、Google 文档等粘贴：加粗、斜体按样式认；在空的一段里粘贴几段时不多留一个空行（markdownPaste.ts）
    const stopPaste = watchPaste(el, () => {
      const root = vditor.vditor.ir?.element
      return isReady && !disposed && root ? { root } : null
    })

    // 原始输入立即标记为未保存；停顿后再报告一次实际内容（有的按键并没有改动内容，Vditor 也不会回调）
    const onRaw = (e: Event): void => {
      if (!isReady || disposed || !(e.target instanceof Element) || !e.target.closest('.vditor-reset')) return
      if (e instanceof KeyboardEvent && !isEditKey(e)) return
      latest.current.onEdited()
      clearTimeout(timer)
      timer = setTimeout(() => !disposed && latest.current.onChange(current()), 1000)
    }
    for (const type of ['input', 'keydown', 'paste', 'drop', 'cut']) el.addEventListener(type, onRaw, true)
    // editorKeys.ts 直接改了内容（⇧↵、标题开头的回车）：改之前替 Vditor 记下撤销用的光标（它在自己的 keydown 里记，这个键没交给它）；
    // 改了之后让它记一步撤销、报告新内容。preventInput：插入换行时不重画这一段（重画会去掉一行最后占位的 <br>，光标回到上一行）；
    // 连按两次 ⇧↵ 要分段时让它重画，马上分成两段
    const edit = (e: KeyboardEvent, change: () => LineBreak): void => {
      const v = vditor.vditor
      v.undo?.recordFirstPosition(v, e)
      const done = change()
      if (!done || !v.ir) return
      v.ir.preventInput = done === 'break'
      v.ir.element.dispatchEvent(new Event('input', { bubbles: true }))
    }
    el.addEventListener('keydown', (e) => isReady && !disposed && handleEditorKey(e, el, (text) => vditor.tip(text, 3000), (change) => edit(e, change)), true)
    // ⇧↵ 在一行最后多出来的空行：光标离开这一段时还没打字就去掉（editorKeys.ts 的 dropTrailingBreak）
    let lastLine: Element | null = null
    const onSelection = (): void => {
      if (!isReady || disposed) return
      const line = caretLine(el)
      if (lastLine && lastLine !== line && lastLine.isConnected) dropTrailingBreak(lastLine)
      lastLine = line
      // 光标在这个编辑器里（有焦点）时记下它在哪，一帧最多一次
      const root = vditor.vditor.ir?.element
      if (!root || document.activeElement !== root || !root.contains(window.getSelection()?.anchorNode ?? null)) return
      cancelAnimationFrame(caretFrame)
      caretFrame = requestAnimationFrame(() => {
        const caret = disposed ? null : caretOf(root, window.getSelection())
        if (!caret) return
        lastCaret = caret
        latest.current.onPosition?.({ caret: { ...caret, view: 'edit' } })
      })
    }
    document.addEventListener('selectionchange', onSelection)

    // 表格：每次变化后给单元格做标记（tableCells.ts）。宽表格在自己里面横向滚动，但 Vditor 每次输入（打字、退格、输入法上屏、粘贴）
    // 都把整个 <table> 换成新的、从最左边开始：按键、输入法、粘贴、滚动时记下每个表格滚到哪，换掉之后还原（之后浏览器再把光标滚进来）
    let tableScroll: number[] = []
    const tables = (): HTMLElement[] => Array.from(el.querySelectorAll<HTMLElement>('.vditor-reset table'))
    const rememberScroll = (): void => {
      // 滚到最右边的记成「最右边」：在最后一列打字、表格变宽时跟到新的最右边，新打的字不会藏在右边外面
      tableScroll = tables().map((t) => (t.scrollLeft && t.scrollLeft >= t.scrollWidth - t.clientWidth - 1 ? Infinity : t.scrollLeft))
    }
    for (const type of ['keydown', 'compositionstart', 'paste', 'cut', 'drop', 'scroll']) el.addEventListener(type, rememberScroll, true)
    // 不看属性变化：做标记本身不会再触发它
    const tableObserver = new MutationObserver((records) => {
      // 只重标变了的表格（markdownPerf.ts）
      for (const t of touchedTables(records)) markTableCells(t)
      const now = tables()
      // 表格多了或少了（删掉、粘贴、插入了一张表格）：按顺序对不上了，不还原，免得别的表格被滚走
      if (now.length !== tableScroll.length) return
      // 先看记着的：没滚过的表格不读 scrollLeft（刚改了 DOM，读它要马上排一次版）
      now.forEach((t, i) => {
        if (tableScroll[i] && !t.scrollLeft) t.scrollLeft = Math.min(tableScroll[i], t.scrollWidth)
      })
    })
    tableObserver.observe(el, { childList: true, subtree: true, characterData: true })
    // 链接：⌘ + 点击打开（见 followLink），点一下只是把光标放进去。Vditor 自己点一下收起的链接就打开它、光标也放不进去：
    // 先给它加上展开的标记（和光标进了链接时 Vditor 自己加的一样），Vditor 就当成普通的点击。渲染出来的 HTML 里的 <a> 不能让窗口跳转
    el.addEventListener(
      'click',
      (e) => {
        const target = e.target instanceof Element ? e.target : null
        const a = target?.closest('a[href]')
        const node = target?.closest('.vditor-ir__node[data-type="a"]')
        // 引用式链接 [文字][标签]：地址写在文档里的「[标签]: 地址」
        const ref = target?.closest('.vditor-ir__node[data-type="link-ref"]')
        if (!a && !node && !ref) return
        e.preventDefault()
        if (!isMod(e)) {
          node?.classList.add('vditor-ir__node--expand')
          return
        }
        e.stopPropagation()
        const defs = (): string => Array.from(el.querySelectorAll('[data-type="link-ref-defs-block"]'), (d) => d.textContent).join('\n')
        const href = a
          ? a.getAttribute('href')
          : node
            ? node.querySelector(':scope > .vditor-ir__marker--link')?.textContent
            : linkRefDest(ref?.querySelector(':scope > .vditor-ir__marker--link')?.textContent ?? ref?.textContent ?? '', defs())
        // 找不到地址的也给提示（空链接算打不开的）
        followLink(resolveLink(href ?? '', { docPath: latest.current.docPath }), {
          root: el,
          onOpenFile: (path) => latest.current.onOpenFile(path),
          feedback: feedbackRef.current
        })
      },
      true
    )

    return () => {
      disposed = true
      stopFollow?.()
      stopHeight?.()
      mermaid?.stop()
      if (mermaidRef.current === mermaid) mermaidRef.current = null
      cancelAnimationFrame(caretFrame)
      for (const type of ['pointerdown', 'keydown', 'dragenter']) wrap?.removeEventListener(type, dropPending, true)
      document.removeEventListener('selectionchange', onSelection)
      tableObserver.disconnect()
      stopMathFallback()
      stopMathCaret()
      stopTables()
      stopTableKeys()
      if (tableHost.current === tableHostOf) tableHost.current = () => null
      stopDollars()
      undo?.stop()
      format?.stop()
      if (formatRef.current === format) formatRef.current = null
      stopPaste()
      clearTimeout(timer)
      clearTimeout(savedTimer.current)
      vditorRef.current = null
      setReady(false)
      latest.current.registerGetter(null)
      latest.current.registerApplier?.(null)
      if (isReady) vditor.destroy()
      el.remove()
    }
  }, [linkBase, lute])

  // 跟随系统深浅色（Mermaid 图也按新的配色重画）
  useEffect(() => {
    if (ready) vditorRef.current?.setTheme(dark ? 'dark' : 'classic')
    mermaidRef.current?.refresh()
  }, [dark, ready])

  // 按着 ⌘（Windows 上 Ctrl）时链接显示成可以点的样子；切到别的程序时松开的键收不到，失去焦点时复原
  useEffect(() => {
    // 表格工具条派发给 Vditor 的按键（带着 ⌘）不算
    const update = (e: KeyboardEvent): void => {
      if (e.isTrusted) setLinkKeys(isMod(e))
    }
    const reset = (): void => setLinkKeys(false)
    window.addEventListener('keydown', update, true)
    window.addEventListener('keyup', update, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', update, true)
      window.removeEventListener('keyup', update, true)
      window.removeEventListener('blur', reset)
    }
  }, [])

  /** 触发隐藏的原生工具条按钮 */
  const native = (selector: string): void => {
    const target = hostRef.current?.querySelector<HTMLElement>(`.vditor-toolbar ${selector}`)
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }
  const heading = (level: number | null): void => {
    if (level) return native(`[data-type="headings"] + .vditor-hint [data-tag="h${level}"]`)
    // 正文：当前是标题时，再点一次「标题」按钮就会去掉
    const btn = hostRef.current?.querySelector<HTMLElement>('.vditor-toolbar [data-type="headings"]')
    if (btn?.classList.contains('vditor-menu--current')) native('[data-type="headings"]')
  }
  // 选区跨了几段、跨了换行时不加粗，给个提示（见 clampToLine）；两头的标点挪到 ** 外面（见 fitEmphasis）；光标在词里加整个词，和 ⌘B 一样（editorFormat.ts）
  const bold = (): void => {
    const run = (): boolean => {
      const why = hostRef.current ? (clampToLine(hostRef.current) ?? fitEmphasis(hostRef.current, 'bold')) : null
      if (why) vditorRef.current?.tip(why, 3000)
      else native('[data-type="bold"]')
      return !why
    }
    if (formatRef.current) formatRef.current.apply('bold', run)
    else run()
  }
  const insertMath = (): void => vditorRef.current?.insertMD('$$\n\n$$')
  const pickImage = (): void => hostRef.current?.querySelector<HTMLInputElement>('.vditor-toolbar [data-type="upload"] input')?.click()

  return (
    <div
      ref={wrapRef}
      className={styles.wrap}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current++
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(false)
      }}
      onDropCapture={() => {
        dragDepth.current = 0
        setDragging(false)
      }}
    >
      <MarkdownToolbar
        ready={ready}
        onHeading={heading}
        onBold={bold}
        onList={(kind) => native(`[data-type="${kind}"]`)}
        onMath={insertMath}
        onTable={() => native('[data-type="table"]')}
        onImage={pickImage}
      >
        {props.toolbarEnd}
      </MarkdownToolbar>

      <FindBar find={find} />
      <div ref={hostRef} className={cx(styles.host, md.typo, linkKeys && styles.linkKeys)} />
      <TableTools tools={tableTools} />

      {dragging && (
        <div className={styles.drop} aria-hidden="true">
          <span className={styles.dropIcon}>
            <IconImagePlus size={24} />
          </span>
          <span className={styles.dropTitle}>松开鼠标，插入图片</span>
          <span className={styles.dropText}>会保存到 {props.assetsDir}，并插入到光标位置</span>
        </div>
      )}
      {saved && (
        <div className={styles.saved} role="status">
          <IconCheckCircle size={14} className={styles.savedIcon} />
          图片已保存到 <code className={styles.savedPath}>{saved}</code>
        </div>
      )}
    </div>
  )
}
