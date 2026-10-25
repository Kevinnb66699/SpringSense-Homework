import { useEffect, useRef } from 'react'
import Vditor from 'vditor'
import { cx } from '../../ui/format'
import { openLink } from './openLink'
import { untrustedNodes } from './untrustedHtml'
import md from './markdown.module.css'
import styles from './MarkdownPreview.module.css'
import { markTableCells } from './tableCells'

interface Props {
  markdown: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  /** compact：版本历史里的小号排版 */
  size?: 'normal' | 'compact'
  /** 渲染完成后调用（如标出截止时间那句话） */
  onRendered?(el: HTMLElement): void
  /** 同学写的内容：不自动加载外部图片等远程地址（见 untrustedHtml.ts） */
  untrusted?: boolean
  className?: string
}

const CDN = './vditor'

/**
 * 只读的 Markdown 渲染（和编辑器同一个 Lute 引擎）。只渲染 KaTeX 公式；
 * 代码块不做 mermaid / echarts 等预览——这些渲染器会执行文件里的代码。
 */
export default function MarkdownPreview({ markdown, linkBase, size = 'normal', onRendered, untrusted = false, className }: Props): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const after = useRef(onRendered)
  after.current = onRendered

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let cancelled = false
    Vditor.md2html(markdown, {
      mode: 'light',
      cdn: CDN,
      lang: 'zh_CN',
      markdown: { linkBase, codeBlockPreview: false, sanitize: true },
      math: { engine: 'KaTeX', inlineDigit: false, macros: {} }
    })
      .then((html) => {
        if (cancelled) return
        if (untrusted) el.replaceChildren(...untrustedNodes(html, styles.blocked))
        else el.innerHTML = html
        markTableCells(el)
        Vditor.mathRender(el, { cdn: CDN, math: { engine: 'KaTeX', inlineDigit: false, macros: {} } })
        after.current?.(el)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('[preview] md2html', err)
        el.textContent = markdown
      })
    return () => {
      cancelled = true
    }
  }, [markdown, linkBase, untrusted])

  // 链接只交给系统浏览器打开，窗口本身从不跳转
  const onClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null
    if (!a) return
    e.preventDefault()
    openLink(a.getAttribute('href'))
  }

  return (
    <div className={cx(md.typo, size === 'compact' && md.compact, className)}>
      <div ref={ref} className={cx('vditor-reset', styles.article, size === 'compact' && styles.compact)} onClick={onClick} />
    </div>
  )
}
