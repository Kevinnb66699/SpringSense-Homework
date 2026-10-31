import type { TerminalController } from '../../hooks/useTerminal'
import { cx } from '../../ui/format'
import { IconRefresh, IconX } from '../../ui/icons'
import IconButton from './IconButton'
import { IconStopSquare, IconTerminal } from './icons'
import styles from './TerminalPanel.module.css'

interface Props {
  term: TerminalController
  /** 面板高度（上面的拖动条调） */
  height: number
  /** 收起面板（终端在后台继续跑） */
  onHide(): void
}

/** 编辑区下面的终端面板（样子；逻辑在 useTerminal）：顶上一行是 shell 和起始文件夹、结束 / 重新打开 / 收起，下面是 xterm */
export default function TerminalPanel({ term, height, onHide }: Props): React.JSX.Element {
  const where = term.cwd ? term.cwd.split('/').slice(-2).join('/') : ''
  return (
    <section className={styles.panel} style={{ height }} aria-label="终端">
      <div className={styles.bar}>
        <IconTerminal size={15} className={styles.icon} />
        <span className={styles.title}>终端</span>
        {term.shell && (
          <span className={styles.where} title={term.cwd ?? undefined}>
            {term.shell} · {where}
          </span>
        )}
        {term.status === 'exited' && <span className={styles.state}>已结束{term.exitCode !== null && `（退出码 ${term.exitCode}）`}</span>}
        {term.status === 'error' && <span className={cx(styles.state, styles.bad)}>{term.error}</span>}
        <span className={styles.grow} />
        {/* key 不同：重新打开后有焦点的按钮不会原地变成「结束终端」 */}
        {term.status === 'exited' || term.status === 'error' ? (
          <IconButton key="restart" label="重新打开终端" onClick={term.restart}>
            <IconRefresh size={14} />
          </IconButton>
        ) : (
          <IconButton key="kill" label="结束终端（里面在跑的程序也会结束）" disabled={term.status !== 'running'} onClick={term.kill}>
            <IconStopSquare size={14} />
          </IconButton>
        )}
        <IconButton label="收起终端（⌘J，在后台继续运行）" onClick={onHide}>
          <IconX size={14} />
        </IconButton>
      </div>
      <div className={styles.body} ref={term.attach} onMouseDown={() => term.focus()} />
    </section>
  )
}
