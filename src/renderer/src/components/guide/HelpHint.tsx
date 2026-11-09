import { useId } from 'react'
import { Popover } from 'antd'
import { HINTS, type HintId } from '../../guide/hints'
import { useHint } from '../../hooks/useHint'
import { cx } from '../../ui/format'
import InlineText from './InlineText'
import styles from './Guide.module.css'
import './guideMotion.css'

interface Props {
  /** 说明的内容（guide/hints.ts） */
  id: HintId
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight'
  className?: string
}

/** 功能旁边的小「?」：鼠标停上去或点一下看说明，键盘 Tab 到上面也显示（逻辑在 hooks/useHint） */
export default function HelpHint({ id, placement = 'top', className }: Props): React.JSX.Element {
  const hint = HINTS[id]
  const h = useHint()
  const popId = useId()
  return (
    <Popover
      open={h.open}
      trigger={[]}
      // 焦点不在「?」上时按 Esc：antd 要关最上面的说明，这里收起它（open 是受控的，不收起的话 Esc 没反应、外面的弹窗也关不掉）
      onOpenChange={(o) => {
        if (!o) h.close()
      }}
      placement={placement}
      arrow={false}
      motion={{ motionName: 'ss-pop' }}
      content={
        <div ref={h.popupRef} id={popId} className={styles.hintPop} role="tooltip" data-help-hint-pop={id} {...h.popup}>
          <span className={styles.hintTitle}>{hint.title}</span>
          {hint.body.map((p) => (
            <p key={p} className={styles.hintText}>
              <InlineText text={p} />
            </p>
          ))}
        </div>
      }
      styles={{ container: { padding: 0 } }}
    >
      <button
        ref={h.buttonRef}
        type="button"
        className={cx(styles.hint, h.open && styles.hintOpen, className)}
        aria-label={`说明：${hint.title}`}
        aria-expanded={h.open}
        aria-describedby={h.open ? popId : undefined}
        data-help-hint={id}
        {...h.button}
      >
        ?
      </button>
    </Popover>
  )
}
