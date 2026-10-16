import { useEffect, useRef } from 'react'
import Vditor from 'vditor'
import 'vditor/dist/index.css'
import { api } from '../../lib/api'

interface Props {
  /** 初始内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  onChange(value: string): void
  /** 编辑器里刚有输入（onChange 有约 800ms 延迟，先据此标记为未保存） */
  onEdited(): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
  /** 注册取值函数，保存/判断未保存时立即取到最新内容 */
  registerGetter(getter: (() => string) | null): void
}

const MATH_ICON =
  '<svg viewBox="0 0 32 32"><text x="16" y="25" text-anchor="middle" font-size="24" font-family="serif" fill="currentColor">∑</text></svg>'

/** 只把 https 链接交给系统浏览器打开，应用窗口本身从不跳转 */
function openLink(url: string | null | undefined): void {
  const u = url?.trim()
  if (u && /^https:\/\//i.test(u)) api.app.openExternal(u).catch((err) => console.error('[link]', err))
}

/** 会修改内容的按键（方向键、单独的修饰键、⌘C 等不算） */
function isEditKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey) return false
  return e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Tab'
}

/** Typora 式 Markdown 编辑器（Vditor 即时渲染模式），资源从本地 ./vditor 加载 */
export default function MarkdownEditor(props: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const { linkBase } = props

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    // 每个实例挂在自己的子元素上：未初始化完就被卸载时，让它在脱离文档的元素上完成后再销毁
    const el = document.createElement('div')
    host.appendChild(el)
    const initial = latest.current.value
    let baseline: string | null = null // 打开时 Vditor 规范化后的内容
    let disposed = false
    let ready = false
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
      cache: { enable: false },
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
        { name: 'math', tip: '公式', icon: MATH_ICON, click: () => vditor.insertMD('$$\n\n$$') },
        'upload',
        '|',
        'undo',
        'redo'
      ],
      // 代码块（echarts / mermaid 等）只显示代码、不渲染：这些渲染器会执行文件里的脚本。公式仍用 KaTeX 渲染
      preview: { math: { engine: 'KaTeX' }, markdown: { linkBase, codeBlockPreview: false } },
      link: { isOpen: false, click: (bom) => openLink(bom?.textContent) },
      upload: {
        accept: 'image/*',
        multiple: true,
        handler: async (files: File[]) => {
          const images = files.filter((f) => f.type.startsWith('image/'))
          if (!images.length) vditor.tip('只能插入图片', 3000)
          for (const file of images) {
            const rel = await latest.current.uploadImage(file)
            if (rel && !disposed) vditor.insertValue(`![](${rel})`)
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
        ready = true
        baseline = vditor.getValue()
        latest.current.registerGetter(current)
      }
    })

    // 原始输入立即标记为未保存；停顿后再报告一次实际内容（有的按键并没有改动内容，Vditor 也不会回调）
    const onRaw = (e: Event): void => {
      if (!ready || disposed || !(e.target instanceof Element) || !e.target.closest('.vditor-reset')) return
      if (e instanceof KeyboardEvent && !isEditKey(e)) return
      latest.current.onEdited()
      clearTimeout(timer)
      timer = setTimeout(() => !disposed && latest.current.onChange(current()), 1000)
    }
    for (const type of ['input', 'keydown', 'paste', 'drop', 'cut']) el.addEventListener(type, onRaw, true)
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
      clearTimeout(timer)
      latest.current.registerGetter(null)
      if (ready) vditor.destroy()
      el.remove()
    }
  }, [linkBase])

  return <div ref={hostRef} style={{ flex: 1, minHeight: 0, height: '100%' }} />
}
