import { Popover } from 'antd'
import { usePageHelp } from '../../hooks/usePageHelp'
import { cx } from '../../ui/format'
import { IconArrowRight } from '../../ui/icons'
import { IconHelpCircle } from './icons'
import InlineText from './InlineText'
import styles from './Guide.module.css'
import './guideMotion.css'

/**
 * 顶栏最右边的「?」（每一页都有）：点开是这一页能做什么、这一页的快捷键，最下面「打开完整使用指南」（键盘打开时焦点在它上面，见 hooks/usePageHelp）。
 * 只是一个图标按钮（32px），窄窗口时也不收起；工作区最挤的时候窄一点（28px，见 ui/AppLayout.module.css），e2e/header-layout.spec.ts 量过不重叠
 */
export default function HelpButton(): React.JSX.Element {
  const h = usePageHelp()
  const content = (
    <div ref={h.popRef} className={styles.pop} role="dialog" aria-label={`使用帮助：${h.help.title}`} onKeyDown={h.onKeyDown}>
      <div className={styles.popHead}>
        <span className={styles.popTitle}>{h.help.title}</span>
        <span className={styles.popSub}>这一页能做什么</span>
      </div>
      <ul className={styles.popList}>
        {h.help.items.map((item) => (
          <li key={item}>
            <InlineText text={item} />
          </li>
        ))}
      </ul>
      {h.help.shortcuts.length > 0 && (
        <div className={styles.popKeys}>
          <span className={styles.popKeysTitle}>快捷键</span>
          <dl className={styles.popKeyList}>
            {h.help.shortcuts.map((s) => (
              <div key={s.keys + s.action} className={styles.popKey}>
                <dt>
                  <InlineText text={s.keys} />
                </dt>
                <dd>{s.action}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div className={styles.popFoot}>
        <button ref={h.linkRef} type="button" className={styles.popLink} onClick={h.openGuide}>
          打开完整使用指南
          <IconArrowRight size={13} />
        </button>
      </div>
    </div>
  )
  return (
    <Popover
      open={h.open}
      onOpenChange={h.setOpen}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      motion={{ motionName: 'ss-pop' }}
      content={content}
      styles={{ container: { padding: 0 } }}
    >
      <button
        ref={h.buttonRef}
        type="button"
        className={cx(styles.help, h.open && styles.helpOpen)}
        aria-label="使用帮助"
        title="这一页能做什么、快捷键，还有完整的使用指南"
        aria-haspopup="dialog"
        aria-expanded={h.open}
        onKeyDown={h.onKeyDown}
      >
        <IconHelpCircle size={17} />
      </button>
    </Popover>
  )
}
