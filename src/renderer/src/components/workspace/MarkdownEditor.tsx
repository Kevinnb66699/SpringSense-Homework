import { useEffect, useRef, useState } from 'react'
import Vditor from 'vditor'
import 'vditor/dist/index.css'
import type { ReadingPosition } from '@shared/types'
import { useDarkMode } from '../../hooks/useDarkMode'
import { useFindReplace } from '../../hooks/useFindReplace'
import { useFeedback } from '../../lib/feedback'
import { cx } from '../../ui/format'
import { IconCheckCircle, IconChevronDown, IconTable } from '../../ui/icons'
import { caretLine, clampToLine, dropTrailingBreak, fitEmphasis, handleEditorKey, isMod, type LineBreak } from './editorKeys'
import FindBar from './FindBar'
import { IconBold, IconHeading, IconImagePlus, IconList, IconSigma } from './icons'
import { useLute } from './lute'
import { keepSourceBlocks } from './markdownBlocks'
import { keepHardBreaks } from './markdownBreaks'
import { linkRefDest, resolveLink } from './markdownLinks'
import { mathOptions } from './markdownMath'
import { watchMathFallback } from './mathFallback'
import { followLink } from './openLink'
import { caretOf, caretRange, followScroll, selectCaret, watchInput } from './readingPosition'
import { markTableCells } from './tableCells'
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
  /** 上次读到哪（这次运行期间记着的）：打开时滚回去；光标等焦点进来时再放回去（见下面的 pending），不抢焦点 */
  position?: ReadingPosition | null
  /** 滚动、移动光标之后报告读到哪 */
  onPosition?(p: ReadingPosition): void
}

/** 会修改内容的按键（方向键、单独的修饰键、⌘C 等不算） */
function isEditKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey) return false
  return e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Tab'
}

const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')

const HEADINGS = [
  { level: 1, label: '一级标题' },
  { level: 2, label: '二级标题' },
  { level: 3, label: '三级标题' }
]
const LISTS = [
  { type: 'list', label: '无序列表' },
  { type: 'ordered-list', label: '有序列表' },
  { type: 'check', label: '任务列表' }
]

/**
 * Typora 式 Markdown 编辑器（Vditor 即时渲染模式），资源从本地 ./vditor 加载。
 * 工具条是自己画的（标题 / 加粗 / 列表 / 公式 / 表格 / 图片），点击时转给隐藏起来的 Vditor 原生工具条执行；
 * 原生工具条保留完整，快捷键（⌘B、⌘I…）照常可用，⌘H、⌘M 留给系统（隐藏、最小化窗口），⌘J 留给开关终端，Tab 等见 editorKeys.ts。
 * 链接和 Typora、VS Code 一样：点一下是把光标放进去改它，⌘ + 点击（Windows 上 Ctrl + 点击）才打开。
 */
export default function MarkdownEditor(props: Props): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const vditorRef = useRef<Vditor | null>(null)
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
  const [ready, setReady] = useState(false)
  const [menu, setMenu] = useState<'heading' | 'list' | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const [saved, setSaved] = useState<string | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // 查找、替换（⌘F / ⌥⌘F，见 useFindReplace）
  const find = useFindReplace(hostRef, ready ? vditorRef.current : null, props.docPath)
  // 打过中文标点补丁的 Lute 加载好了才建编辑器（lute.ts）
  const lute = useLute()

  useEffect(() => {
    const host = hostRef.current
    if (!host || !lute) return
    // 每个实例挂在自己的子元素上：未初始化完就被卸载时，让它在脱离文档的元素上完成后再销毁
    const el = document.createElement('div')
    host.appendChild(el)
    const initial = latest.current.value
    // 打开后才有：取内容时只重写改了的块，别的块照原文；内容回到打开时的样子时就是原文，Vditor 的格式规范化不会被当成修改（markdownBlocks.ts）
    let save: ((html: string, md?: string) => string) | null = null
    let disposed = false
    let isReady = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // 读到哪（readingPosition.ts）：滚动跟着记。光标：打开时记着的、离开编辑区时的光标先不放（放进编辑区就会抢走焦点），
    // 等焦点不是点进来的时候（Tab 键、焦点放回来等）再放，滚动不动——在编辑器里点了、按了键、拖了东西进来就不放了，以那一下为准
    let stopFollow: (() => void) | null = null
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

    const irHtml = (): string => vditor.vditor.ir?.element.innerHTML ?? ''
    const current = (): string => save?.(irHtml()) ?? vditor.getValue()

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
      // 代码块（echarts / mermaid 等）只显示代码、不渲染：这些渲染器会执行文件里的脚本。公式仍用 KaTeX 渲染
      preview: { maxWidth: 580, math: mathOptions(), markdown: { linkBase, codeBlockPreview: false } },
      // 链接由下面的点击处理（⌘ + 点击才打开）
      link: { isOpen: false },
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
      // v 是 Vditor 刚从编辑区转出的整篇，传进去省一次转换
      input: (v) => latest.current.onChange(save?.(irHtml(), v) ?? v),
      after: () => {
        if (disposed) {
          vditor.destroy()
          return
        }
        markTableCells(el)
        // 段落里的硬换行（⇧↵ 插入的、文件里原有的）保存时不变成软换行（markdownBreaks.ts）
        keepHardBreaks(vditor.vditor.lute, initial)
        save = keepSourceBlocks(vditor.vditor.lute, initial, irHtml())
        isReady = true
        vditorRef.current = vditor
        setReady(true)
        latest.current.registerGetter(current)
        const ir = vditor.vditor.ir
        if (!ir) return
        const saved = latest.current.position ?? null
        stopFollow = followScroll(ir.element, ir.element, 'edit', saved, (p) => latest.current.onPosition?.(p))
        if (saved?.caret) {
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

    // 原始输入立即标记为未保存；停顿后再报告一次实际内容（有的按键并没有改动内容，Vditor 也不会回调）
    const onRaw = (e: Event): void => {
      if (!isReady || disposed || !(e.target instanceof Element) || !e.target.closest('.vditor-reset')) return
      if (e instanceof KeyboardEvent && !isEditKey(e)) return
      latest.current.onEdited()
      clearTimeout(timer)
      timer = setTimeout(() => !disposed && latest.current.onChange(current()), 1000)
    }
    for (const type of ['input', 'keydown', 'paste', 'drop', 'cut']) el.addEventListener(type, onRaw, true)
    // editorKeys.ts 直接改了内容（⇧↵）：改之前替 Vditor 记下撤销用的光标（它在自己的 keydown 里记，这个键没交给它）；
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
        latest.current.onPosition?.({ caret })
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
    const tableObserver = new MutationObserver(() => {
      markTableCells(el)
      const now = tables()
      // 表格多了或少了（删掉、粘贴、插入了一张表格）：按顺序对不上了，不还原，免得别的表格被滚走
      if (now.length !== tableScroll.length) return
      now.forEach((t, i) => {
        if (!t.scrollLeft && tableScroll[i]) t.scrollLeft = Math.min(tableScroll[i], t.scrollWidth)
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
      cancelAnimationFrame(caretFrame)
      for (const type of ['pointerdown', 'keydown', 'dragenter']) wrap?.removeEventListener(type, dropPending, true)
      document.removeEventListener('selectionchange', onSelection)
      tableObserver.disconnect()
      stopMathFallback()
      clearTimeout(timer)
      clearTimeout(savedTimer.current)
      vditorRef.current = null
      setReady(false)
      latest.current.registerGetter(null)
      if (isReady) vditor.destroy()
      el.remove()
    }
  }, [linkBase, lute])

  // 跟随系统深浅色
  useEffect(() => {
    if (ready) vditorRef.current?.setTheme(dark ? 'dark' : 'classic')
  }, [dark, ready])

  // 按着 ⌘（Windows 上 Ctrl）时链接显示成可以点的样子；切到别的程序时松开的键收不到，失去焦点时复原
  useEffect(() => {
    const update = (e: KeyboardEvent): void => setLinkKeys(isMod(e))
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

  // 点菜单外面或按 Esc 关闭格式菜单
  useEffect(() => {
    if (!menu) return
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && e.target instanceof Element && e.target.closest(`.${styles.menuWrap}`)) return
      setMenu(null)
    }
    document.addEventListener('mousedown', close, true)
    document.addEventListener('keydown', close, true)
    return () => {
      document.removeEventListener('mousedown', close, true)
      document.removeEventListener('keydown', close, true)
    }
  }, [menu])

  /** 触发隐藏的原生工具条按钮 */
  const native = (selector: string): void => {
    const target = hostRef.current?.querySelector<HTMLElement>(`.vditor-toolbar ${selector}`)
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    setMenu(null)
  }
  const heading = (level: number | null): void => {
    if (level) return native(`[data-type="headings"] + .vditor-hint [data-tag="h${level}"]`)
    // 正文：当前是标题时，再点一次「标题」按钮就会去掉
    const btn = hostRef.current?.querySelector<HTMLElement>('.vditor-toolbar [data-type="headings"]')
    if (btn?.classList.contains('vditor-menu--current')) native('[data-type="headings"]')
    setMenu(null)
  }
  // 选区跨了几段、跨了换行时不加粗，给个提示（见 clampToLine）；两头的标点挪到 ** 外面（见 fitEmphasis）
  const bold = (): void => {
    const why = hostRef.current ? (clampToLine(hostRef.current) ?? fitEmphasis(hostRef.current, 'bold')) : null
    if (why) return vditorRef.current?.tip(why, 3000)
    native('[data-type="bold"]')
  }
  const insertMath = (): void => vditorRef.current?.insertMD('$$\n\n$$')
  const pickImage = (): void => hostRef.current?.querySelector<HTMLInputElement>('.vditor-toolbar [data-type="upload"] input')?.click()

  // 工具条按钮不抢编辑器的焦点和选区
  const keep = (e: React.MouseEvent): void => e.preventDefault()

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
      <div role="toolbar" aria-label="格式" className={styles.toolbar}>
        <div className={styles.menuWrap}>
          <button
            type="button"
            className={styles.tool}
            aria-haspopup="menu"
            aria-expanded={menu === 'heading'}
            disabled={!ready}
            onMouseDown={keep}
            onClick={() => setMenu(menu === 'heading' ? null : 'heading')}
            aria-label="标题"
            title="标题"
          >
            <IconHeading size={15} />
            <span className={styles.label}>标题</span>
            <IconChevronDown size={12} className={styles.caret} />
          </button>
          {menu === 'heading' && (
            <div role="menu" aria-label="标题" className={styles.menu}>
              {HEADINGS.map((h) => (
                <button key={h.level} type="button" role="menuitem" className={cx(styles.menuItem, styles[`h${h.level}`])} onMouseDown={keep} onClick={() => heading(h.level)}>
                  {h.label}
                  <span className={styles.menuKey}>⌥⌘{h.level}</span>
                </button>
              ))}
              <button type="button" role="menuitem" className={styles.menuItem} onMouseDown={keep} onClick={() => heading(null)}>
                正文
              </button>
            </div>
          )}
        </div>
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={bold} aria-label="加粗" title="加粗（⌘B）">
          <IconBold size={14} />
          <span className={styles.label}>加粗</span>
        </button>
        <div className={styles.menuWrap}>
          <button
            type="button"
            className={styles.tool}
            aria-haspopup="menu"
            aria-expanded={menu === 'list'}
            disabled={!ready}
            onMouseDown={keep}
            onClick={() => setMenu(menu === 'list' ? null : 'list')}
            aria-label="列表"
            title="列表"
          >
            <IconList size={15} />
            <span className={styles.label}>列表</span>
            <IconChevronDown size={12} className={styles.caret} />
          </button>
          {menu === 'list' && (
            <div role="menu" aria-label="列表" className={styles.menu}>
              {LISTS.map((l) => (
                <button key={l.type} type="button" role="menuitem" className={styles.menuItem} onMouseDown={keep} onClick={() => native(`[data-type="${l.type}"]`)}>
                  {l.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <span className={styles.divider} aria-hidden="true" />
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={insertMath} aria-label="公式" title="公式">
          <IconSigma size={14} />
          <span className={styles.label}>公式</span>
        </button>
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={() => native('[data-type="table"]')} aria-label="表格" title="表格">
          <IconTable size={15} />
          <span className={styles.label}>表格</span>
        </button>
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={pickImage} aria-label="图片" title="插入图片">
          <IconImagePlus size={15} />
          <span className={styles.label}>图片</span>
        </button>
        <span className={styles.grow} />
        <span className={styles.hint}>粘贴或拖入的图片会存到 assets/</span>
      </div>

      <FindBar find={find} />
      <div ref={hostRef} className={cx(styles.host, md.typo, linkKeys && styles.linkKeys)} />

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
