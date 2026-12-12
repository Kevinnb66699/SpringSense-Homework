import { Checkbox } from 'antd'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { SendFolder, SendList, SendRow } from '../../hooks/aiCheckFiles'
import { useOpenMotion } from '../../hooks/useOpenMotion'
import { cx } from '../../ui/format'
import { IconAlertTriangle, IconChevronRight } from '../../ui/icons'
import panel from './AiCheckPanel.module.css'
import styles from './AiCheckFiles.module.css'

export interface AiCheckFilesProps {
  /** 作业要求（README）相对作业文件夹的路径；没有为 null */
  readme: string | null
  list: SendList
  /** 主进程没有列出的文件个数（都不发送） */
  moreFiles: number
  /** 勾上 / 取消勾选一个文件 */
  onFile(path: string, include: boolean): void
  /** 勾上 / 取消整个子文件夹（prefix 以 / 结尾） */
  onFolder(prefix: string, include: boolean): void
}

const SEND_LABEL: Record<NonNullable<SendRow['send']>, string | null> = {
  full: null,
  truncated: '太长，只发送前面一部分',
  binary: '不是文本，不发送',
  over: '超出长度上限，不发送',
  count: '超出文件数上限，不发送',
  excluded: null
}
/** 根目录、每个子文件夹里最多列出这么多个文件（没被忽略的 node_modules 有几千个），其余的给个数 */
const ROWS_MAX = 200

/** 列表是不是已经画出来过了：之后才出现的（展开的文件夹、变了的说明）放出现的动画，打开时就在的不动 */
const Shown = createContext(false)

/** 最近一次不是 null 的值：收起的动画放着的时候，里面的字还是原来的 */
function useLast<T>(value: T | null): T | null {
  const last = useRef(value)
  if (value !== null) last.current = value
  return last.current
}

/** 出现 / 消失的动画状态；appear：出现时放出现的动画（列表画出来之后才出现的才放，收起过又出现的也放） */
function useAppear(open: boolean): ReturnType<typeof useOpenMotion> & { appear: boolean } {
  const motion = useOpenMotion(open)
  const appear = useRef(useContext(Shown))
  if (!motion.shown) appear.current = true
  return { ...motion, appear: appear.current }
}

/** 出现时展开、消失时收起（高度和透明度，时长和缓动是 tokens.css 的），收起的动画放完才拿掉；减少动态效果时直接变 */
function Reveal({ open, children }: { open: boolean; children: React.ReactNode }): React.JSX.Element | null {
  const motion = useAppear(open)
  if (!motion.shown) return null
  return (
    <div className={cx(styles.reveal, motion.appear && styles.revealIn, !open && styles.revealOut)} data-reveal={open ? 'open' : 'closing'} onTransitionEnd={motion.onTransitionEnd}>
      <div className={styles.revealInner}>{children}</div>
    </div>
  )
}

/** 一行右边的小字：出现时淡入，变了时新的淡入，没了时淡出（放完才拿掉） */
function Tag({ text }: { text: string | null }): React.JSX.Element | null {
  const motion = useOpenMotion(text !== null)
  const last = useLast(text)
  const shown = useContext(Shown)
  if (!motion.shown || last === null) return null
  return <TagText key={last} text={last} appear={shown} closing={text === null} onTransitionEnd={motion.onTransitionEnd} />
}

function TagText(p: { text: string; appear: boolean; closing: boolean; onTransitionEnd(e: React.TransitionEvent): void }): React.JSX.Element {
  const appear = useRef(p.appear).current
  return (
    <span className={cx(panel.sendTag, styles.fade, appear && styles.fadeIn, p.closing && styles.fadeOut)} onTransitionEnd={p.onTransitionEnd}>
      {p.text}
    </span>
  )
}

function folderTag(g: SendFolder): string {
  const n = `${g.rows.length} 个文件`
  if (!g.selectable) return `${n}，不是文本，不发送`
  if (g.checked === 'none') return `${n}，不发送`
  if (g.pending) return n
  if (!g.sent) return g.cut ? `${n}，超出上限，不发送` : `${n}，都不发送`
  return g.sent === g.rows.length ? n : `${n}，发送 ${g.sent} 个`
}

function FileRow({ row, nested, onFile }: { row: SendRow; nested?: boolean; onFile: AiCheckFilesProps['onFile'] }): React.JSX.Element {
  return (
    <div className={cx(panel.sendRow, styles.row, nested && styles.nested, !row.checked && styles.off)}>
      <Checkbox checked={row.checked} disabled={!row.selectable} onChange={(e) => onFile(row.path, e.target.checked)} aria-label={`发送 ${row.rel}`} />
      <span className={panel.sendPath} title={row.path}>
        {row.name}
      </span>
      <Tag text={row.send ? SEND_LABEL[row.send] : null} />
    </div>
  )
}

/** 多出来没列出的文件 */
function More({ count, text, nested }: { count: number; text: string; nested?: boolean }): React.JSX.Element | null {
  if (count <= 0) return null
  return (
    <div className={cx(panel.sendRow, nested && styles.nested)}>
      <span className={panel.sendMuted}>
        另外还有 {count} 个文件{text}
      </span>
    </div>
  )
}

/**
 * 「会发送的内容」里的列表：作业要求（README，总会发送）、根目录的文件、第一层子文件夹（整组勾选，点名字展开 / 收起）。
 * 每行勾选框决定发不发；右边的小字说怎么发（太长只发一部分、超出上限没发……）；勾上的文件有超出上限没发的时，最上面说一句
 */
export default function AiCheckFiles(p: AiCheckFilesProps): React.JSX.Element {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
  }, [])
  const cut = useLast(p.list.cut > 0 ? p.list.cut : null)
  const toggle = (prefix: string): void => setOpen((s) => (s.has(prefix) ? new Set([...s].filter((x) => x !== prefix)) : new Set([...s, prefix])))

  return (
    <Shown.Provider value={shown.current}>
      <Reveal open={p.list.cut > 0}>
        <div className={styles.cutNote} role="status">
          <IconAlertTriangle size={14} className={styles.cutIcon} />
          <span>勾选的文件里有 {cut} 个超出了发送上限，没有发送。取消勾选用不着的文件（比如代码细节），就能把额度让给它们。</span>
        </div>
      </Reveal>
      <div className={cx(panel.sendRow, styles.row)}>
        <span className={styles.boxSpace} />
        <span className={panel.sendPath}>{p.readme ?? '（没有 README）'}</span>
        <span className={panel.sendTag}>作业要求</span>
      </div>
      {p.list.root.slice(0, ROWS_MAX).map((r) => (
        <FileRow key={r.path} row={r} onFile={p.onFile} />
      ))}
      <More count={p.list.root.length - ROWS_MAX} text="没有列出" />
      {p.list.folders.map((g) => {
        const expanded = open.has(g.prefix)
        return (
          <div key={g.prefix} className={styles.folder} role="group" aria-label={g.name}>
            <div className={cx(panel.sendRow, styles.row, g.checked === 'none' && styles.off)}>
              <Checkbox
                checked={g.checked === 'all'}
                indeterminate={g.checked === 'some'}
                disabled={!g.selectable}
                onChange={(e) => p.onFolder(g.prefix, e.target.checked)}
                aria-label={`发送 ${g.name} 里的文件`}
              />
              <button type="button" className={styles.folderBtn} aria-expanded={expanded} onClick={() => toggle(g.prefix)}>
                <IconChevronRight size={12} className={cx(styles.chevron, expanded && styles.chevronOpen)} />
                <span className={panel.sendPath}>{g.name}</span>
              </button>
              <Tag text={folderTag(g)} />
            </div>
            <Reveal open={expanded}>
              {g.rows.slice(0, ROWS_MAX).map((r) => (
                <FileRow key={r.path} row={r} nested onFile={p.onFile} />
              ))}
              <More count={g.rows.length - ROWS_MAX} text="没有列出" nested />
            </Reveal>
          </div>
        )
      })}
      <More count={p.moreFiles} text="，都不发送" />
    </Shown.Provider>
  )
}
