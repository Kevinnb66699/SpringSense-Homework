import { useEffect, useRef } from 'react'
import Vditor from 'vditor'
import { useDarkMode } from '../../hooks/useDarkMode'
import { useFeedback } from '../../lib/feedback'
import { cx } from '../../ui/format'
import { md2html } from './lute'
import { linkLabel, resolveLink } from './markdownLinks'
import { mathOptions } from './markdownMath'
import { watchMermaidPreview, type MermaidWatch } from './markdownMermaid'
import { watchMathFallback } from './mathFallback'
import { followLink } from './openLink'
import { patchBlocks } from './previewPatch'
import { untrustedNodes, type BlockedNote } from './untrustedHtml'
import { untrustedMathRender } from './untrustedMath'
import md from './markdown.module.css'
import styles from './MarkdownPreview.module.css'
import { markTableCells } from './tableCells'

interface Props {
  markdown: string
  /** 相对路径（图片等）的前缀：md 所在目录的 hwfile URL，以 / 结尾 */
  linkBase: string
  /** 这个 md 在仓库里的路径：链接里的相对路径相对它所在的文件夹 */
  docPath: string
  /** 点了指向仓库里文件的链接（仓库内路径）；不传时提示打不开 */
  onOpenFile?(path: string): void
  /** compact：版本历史里的小号排版 */
  size?: 'normal' | 'compact'
  /** 渲染完成后调用（如标出截止时间那句话） */
  onRendered?(el: HTMLElement): void
  /** 同学写的内容：不自动加载外部图片等远程地址（见 untrustedHtml.ts） */
  untrusted?: boolean
  /** untrusted 时没加载的图片换成的说明；不传是同学 Markdown 里的外部图片的说法 */
  blockedNote?: BlockedNote
  /** untrusted 时也把 KaTeX 渲染不了的公式换成 MathJax 的结果（老师的评语；同学的内容只用 KaTeX）。自己的内容总是换 */
  mathFallback?: boolean
  className?: string
  /** 边打字边更新（源码 + 预览）：只换掉变了的顶层块，别的不动（不闪、滚动不跳，见 previewPatch.ts）；不能和 untrusted 一起用 */
  incremental?: boolean
}

const CDN = './vditor'
const FALLBACK = { box: md.mathjax, fadeIn: md.mathjaxIn }

/**
 * 只读的 Markdown 渲染（和编辑器同一个 Lute 引擎）。渲染 KaTeX 公式和 Mermaid 图（markdownMermaid.ts：画成不能加载、不能运行任何东西的图片，
 * 同学的内容、老师的评语也画）；别的代码块（echarts 等）不做预览——这些渲染器会执行文件里的代码。
 */
export default function MarkdownPreview({
  markdown,
  linkBase,
  docPath,
  onOpenFile,
  size = 'normal',
  onRendered,
  untrusted = false,
  blockedNote,
  mathFallback = false,
  className,
  incremental = false
}: Props): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const feedback = useFeedback()
  const after = useRef(onRendered)
  after.current = onRendered
  const fallback = !untrusted || mathFallback
  // incremental：上次放进去的每个顶层块
  const blocks = useRef<string[] | null>(null)
  // Mermaid 图跟着应用的深浅色配色，换了就重画
  const dark = useDarkMode()
  const darkRef = useRef(dark)
  darkRef.current = dark
  const mermaid = useRef<MermaidWatch | null>(null)

  // Mermaid 代码块画成图（markdownMermaid.ts）：内容换了（下面的 effect 放进去的）它自己跟上；同学的内容、老师的评语上限更严
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const watch = (mermaid.current = watchMermaidPreview(el, () => (darkRef.current ? 'dark' : 'default'), untrusted))
    return () => {
      watch.stop()
      mermaid.current = null
    }
  }, [untrusted])
  useEffect(() => mermaid.current?.refresh(), [dark])

  // 自己的内容、老师的评语：KaTeX 渲染不了的公式换成 MathJax 的结果（mathFallback.ts）；同学的内容只用 KaTeX
  useEffect(() => {
    const el = ref.current
    if (!el || !fallback) return
    return watchMathFallback(el, CDN, FALLBACK, untrusted)
  }, [fallback, untrusted])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let cancelled = false
    // 先等打过中文标点补丁的 Lute 加载好（lute.ts）
    md2html(markdown, {
      mode: 'light',
      cdn: CDN,
      lang: 'zh_CN',
      markdown: { linkBase, codeBlockPreview: false, sanitize: true },
      math: mathOptions()
    })
      .then((html) => {
        if (cancelled) return
        if (untrusted) el.replaceChildren(...untrustedNodes(html, styles.blocked, blockedNote))
        else if (incremental) blocks.current = patchBlocks(el, html, blocks.current)
        else el.innerHTML = html
        markTableCells(el)
        // 鼠标停在链接上时看得到它指向哪里（同学写的链接文字可以和地址不一样）
        for (const a of el.querySelectorAll<HTMLElement>('a[href]')) {
          const target = resolveLink(a.getAttribute('href'), { base: linkBase, docPath })
          if (target) a.title = linkLabel(target)
        }
        // 同学的公式不交给 Vditor：它把 KaTeX 的报错信息（带着公式原文）当 HTML 放进页面（见 untrustedMath.ts）
        if (untrusted) untrustedMathRender(el, CDN, () => !cancelled, fallback)
        else Vditor.mathRender(el, { cdn: CDN, math: mathOptions() })
        after.current?.(el)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('[preview] md2html', err)
        el.textContent = markdown
        blocks.current = null
      })
    return () => {
      cancelled = true
    }
  }, [markdown, linkBase, docPath, untrusted, blockedNote, fallback, incremental])

  // 只读预览里点一下就打开链接（见 followLink）；窗口本身从不跳转
  const onClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null
    if (!a) return
    e.preventDefault()
    followLink(resolveLink(a.getAttribute('href'), { base: linkBase, docPath }), { root: ref.current, onOpenFile, feedback })
  }

  return (
    <div className={cx(md.typo, size === 'compact' && md.compact, className)}>
      <div ref={ref} className={cx('vditor-reset', styles.article, size === 'compact' && styles.compact)} onClick={onClick} />
    </div>
  )
}
