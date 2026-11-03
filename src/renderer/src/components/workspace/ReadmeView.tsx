import { useEffect, useRef } from 'react'
import dayjs from 'dayjs'
import type { ReadingPosition } from '@shared/types'
import { formatDeadline } from '../../lib/time'
import { IconPencil } from '../../ui/icons'
import { IconBookOpen } from './icons'
import MarkdownPreview from './MarkdownPreview'
import { followScroll } from './readingPosition'
import styles from './ReadmeView.module.css'

interface Props {
  markdown: string
  linkBase: string
  /** README 在仓库里的路径（链接里的相对路径相对它） */
  docPath: string
  /** 点了指向仓库里文件的链接 */
  onOpenFile(path: string): void
  /** 课程库里首次发布这个作业的时间 */
  publishedAt: string | null
  deadline: string | null
  /** README 里被识别为截止时间的原文 */
  deadlineText: string | null
  /** 截止时间是 AI / 规则从 README 里识别出来的（手动设置的不标） */
  recognized: boolean
  onEdit(): void
  /** 上次读到哪（这次运行期间记着的）：画好后滚回去 */
  position?: ReadingPosition | null
  /** 滚动之后报告读到哪 */
  onPosition?(p: ReadingPosition): void
}

const SPARKLE =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.94 14.06 4 12l5.94-2.06L12 4l2.06 5.94L20 12l-5.94 2.06L12 20z"/></svg>'

const IGNORED = /[\s*_`~#>|[\]]/

/** 在渲染结果里标出截止时间那句原文，并在下面加一行说明；找不到原文就什么都不做 */
function markDeadline(root: HTMLElement, snippet: string, hint: string): void {
  const target = [...snippet].filter((c) => !IGNORED.test(c)).join('')
  if (!target) return
  const blocks = Array.from(root.querySelectorAll<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, td, th'))
  const block = blocks
    .filter((b) => [...(b.textContent ?? '')].filter((c) => !IGNORED.test(c)).join('').includes(target))
    .sort((a, b) => (a.textContent ?? '').length - (b.textContent ?? '').length)[0]
  if (!block) return

  // 去掉空白和 Markdown 符号后逐字对应回文本节点
  const chars: { node: Text; offset: number }[] = []
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const text = n.data
    for (let i = 0; i < text.length; i++) if (!IGNORED.test(text[i])) chars.push({ node: n, offset: i })
  }
  const flat = chars.map((c) => c.node.data[c.offset]).join('')
  const at = flat.indexOf(target)
  if (at >= 0) {
    const start = chars[at]
    const end = chars[at + target.length - 1]
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset + 1)
    const mark = document.createElement('mark')
    mark.className = styles.deadline
    mark.appendChild(range.extractContents())
    range.insertNode(mark)
  } else {
    block.classList.add(styles.deadlineBlock)
  }

  const note = document.createElement(block.tagName === 'LI' || block.tagName === 'TD' || block.tagName === 'TH' ? 'span' : 'p')
  note.className = styles.deadlineHint
  note.innerHTML = SPARKLE
  note.append(hint)
  if (note.tagName === 'SPAN') block.append(note)
  else block.after(note)
}

/** 作业 README 的只读预览：顶部「作业说明 · 课程库 X 发布」+「编辑」，截止时间那句话高亮 */
export default function ReadmeView(props: Props): React.JSX.Element {
  const { deadline, deadlineText, recognized } = props
  const published = props.publishedAt ? dayjs(props.publishedAt).format('M月D日') : null
  const scrollRef = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  // 第一次画好后开始跟着记读到哪（之后内容重画时块还在同一个元素里）
  const stopFollow = useRef<(() => void) | null>(null)
  useEffect(() => () => stopFollow.current?.(), [])
  return (
    <>
      <div className={styles.bar}>
        <IconBookOpen size={16} className={styles.barIcon} />
        <span className={styles.barText}>作业说明{published ? ` · 课程库 ${published}发布` : ''}</span>
        <span className={styles.grow} />
        <button type="button" className={styles.edit} onClick={props.onEdit}>
          <IconPencil size={13} />
          编辑
        </button>
      </div>
      <div ref={scrollRef} className={styles.scroll}>
        <MarkdownPreview
          markdown={props.markdown}
          linkBase={props.linkBase}
          docPath={props.docPath}
          onOpenFile={props.onOpenFile}
          onRendered={(el) => {
            if (deadline && deadlineText && recognized) markDeadline(el, deadlineText, `这句被识别为截止时间：${formatDeadline(deadline)}`)
            if (!stopFollow.current && scrollRef.current)
              stopFollow.current = followScroll(scrollRef.current, el, 'read', latest.current.position ?? null, (p) => latest.current.onPosition?.(p))
          }}
        />
      </div>
    </>
  )
}
