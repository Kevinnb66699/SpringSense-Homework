import { useEffect, useRef } from 'react'
import Vditor from 'vditor'
import 'vditor/dist/index.css'

interface Props {
  /** 初始内容；之后外部内容变化时由父组件更换 key 重建编辑器 */
  value: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  onChange(value: string): void
  /** 保存图片，返回相对 md 的路径；失败返回 null（错误由调用方提示） */
  uploadImage(file: File): Promise<string | null>
  /** 注册取值函数，供 ⌘S 立即取到最新内容（input 回调有延迟） */
  registerGetter(getter: (() => string | undefined) | null): void
}

const MATH_ICON =
  '<svg viewBox="0 0 32 32"><text x="16" y="25" text-anchor="middle" font-size="24" font-family="serif" fill="currentColor">∑</text></svg>'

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
      preview: { math: { engine: 'KaTeX' }, markdown: { linkBase } },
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
      // 内容回到打开时的样子 → 报告原始文本，避免 Vditor 的格式规范化被当成修改
      input: (v) => latest.current.onChange(v === baseline ? initial : v),
      after: () => {
        if (disposed) {
          vditor.destroy()
          return
        }
        ready = true
        baseline = vditor.getValue()
        latest.current.registerGetter(() => {
          const v = vditor.getValue()
          return v === baseline ? undefined : v
        })
      }
    })

    return () => {
      disposed = true
      latest.current.registerGetter(null)
      if (ready) vditor.destroy()
      el.remove()
    }
  }, [linkBase])

  return <div ref={hostRef} style={{ flex: 1, minHeight: 0, height: '100%' }} />
}
