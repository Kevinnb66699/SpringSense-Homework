import { useEffect, useRef, useState } from 'react'
import Vditor from 'vditor'
import 'vditor/dist/index.css'
import { useDarkMode } from '../../hooks/useDarkMode'
import { cx } from '../../ui/format'
import { IconCheckCircle, IconChevronDown, IconTable } from '../../ui/icons'
import { IconBold, IconHeading, IconImagePlus, IconList, IconSigma } from './icons'
import { openLink } from './openLink'
import { markTableCells } from './tableCells'
import md from './markdown.module.css'
import styles from './MarkdownEditor.module.css'

interface Props {
  /** 初始内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  /** 图片保存的位置，如 assignment-03/assets/（拖入图片时的提示） */
  assetsDir: string
  onChange(value: string): void
  /** 编辑器里刚有输入（onChange 有约 800ms 延迟，先据此标记为未保存） */
  onEdited(): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
  /** 注册取值函数，保存/判断未保存时立即取到最新内容 */
  registerGetter(getter: (() => string) | null): void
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
 * 原生工具条保留完整，快捷键（⌘B、⌘I…）照常可用。
 */
export default function MarkdownEditor(props: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const vditorRef = useRef<Vditor | null>(null)
  const latest = useRef(props)
  latest.current = props
  const { linkBase } = props
  const dark = useDarkMode()
  const darkRef = useRef(dark)
  darkRef.current = dark
  const [ready, setReady] = useState(false)
  const [menu, setMenu] = useState<'heading' | 'list' | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const [saved, setSaved] = useState<string | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    // 每个实例挂在自己的子元素上：未初始化完就被卸载时，让它在脱离文档的元素上完成后再销毁
    const el = document.createElement('div')
    host.appendChild(el)
    const initial = latest.current.value
    let baseline: string | null = null // 打开时 Vditor 规范化后的内容
    let disposed = false
    let isReady = false
    let timer: ReturnType<typeof setTimeout> | undefined

    // 内容回到打开时的样子 → 报告原始文本，避免 Vditor 的格式规范化被当成修改
    const current = (): string => {
      const v = vditor.getValue()
      return v === baseline ? initial : v
    }

    const vditor: Vditor = new Vditor(el, {
      mode: 'ir',
      cdn: './vditor',
      lang: 'zh_CN',
      height: '100%',
      value: initial,
      theme: darkRef.current ? 'dark' : 'classic',
      cache: { enable: false },
      // 原生工具条隐藏起来，由上面自己画的工具条驱动；保留完整的按钮让快捷键继续有效
      toolbar: [
        'headings',
        'bold',
        'italic',
        'strike',
        'link',
        '|',
        'list',
        'ordered-list',
        'check',
        '|',
        'quote',
        'code',
        'inline-code',
        'table',
        'upload',
        '|',
        'undo',
        'redo'
      ],
      // 代码块（echarts / mermaid 等）只显示代码、不渲染：这些渲染器会执行文件里的脚本。公式仍用 KaTeX 渲染
      preview: { maxWidth: 580, math: { engine: 'KaTeX' }, markdown: { linkBase, codeBlockPreview: false } },
      link: { isOpen: false, click: (bom) => openLink(bom?.textContent) },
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
      input: (v) => latest.current.onChange(v === baseline ? initial : v),
      after: () => {
        if (disposed) {
          vditor.destroy()
          return
        }
        markTableCells(el)
        isReady = true
        vditorRef.current = vditor
        setReady(true)
        baseline = vditor.getValue()
        latest.current.registerGetter(current)
      }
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
    // 渲染出来的 HTML 里的 <a> 也不能让窗口跳转
    el.addEventListener(
      'click',
      (e) => {
        const a = e.target instanceof Element ? e.target.closest('a[href]') : null
        if (!a) return
        e.preventDefault()
        openLink(a.getAttribute('href'))
      },
      true
    )

    return () => {
      disposed = true
      tableObserver.disconnect()
      clearTimeout(timer)
      clearTimeout(savedTimer.current)
      vditorRef.current = null
      setReady(false)
      latest.current.registerGetter(null)
      if (isReady) vditor.destroy()
      el.remove()
    }
  }, [linkBase])

  // 跟随系统深浅色
  useEffect(() => {
    if (ready) vditorRef.current?.setTheme(dark ? 'dark' : 'classic')
  }, [dark, ready])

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
  const insertMath = (): void => vditorRef.current?.insertMD('$$\n\n$$')
  const pickImage = (): void => hostRef.current?.querySelector<HTMLInputElement>('.vditor-toolbar [data-type="upload"] input')?.click()

  // 工具条按钮不抢编辑器的焦点和选区
  const keep = (e: React.MouseEvent): void => e.preventDefault()

  return (
    <div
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
          >
            <IconHeading size={15} />
            标题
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
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={() => native('[data-type="bold"]')}>
          <IconBold size={14} />
          加粗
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
          >
            <IconList size={15} />
            列表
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
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={insertMath}>
          <IconSigma size={14} />
          公式
        </button>
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={() => native('[data-type="table"]')}>
          <IconTable size={15} />
          表格
        </button>
        <button type="button" className={styles.tool} disabled={!ready} onMouseDown={keep} onClick={pickImage}>
          <IconImagePlus size={15} />
          图片
        </button>
        <span className={styles.grow} />
        <span className={styles.hint}>粘贴或拖入的图片会存到 assets/</span>
      </div>

      <div ref={hostRef} className={cx(styles.host, md.typo)} />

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
