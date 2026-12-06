import { Button, Checkbox, Modal } from 'antd'
import type { PasteMathChoice, PasteMathRequest } from '../../hooks/usePasteMathPrompt'
import { IconSigma } from './icons'
import styles from './PasteMathConfirm.module.css'

interface Props {
  open: boolean
  /** 问的是什么（关上时还是上一次的，淡出时内容不变） */
  request: PasteMathRequest | null
  /** 「以后不再询问」勾没勾 */
  remember: boolean
  onRemember(v: boolean): void
  onChoose(choice: PasteMathChoice): void
  /** Esc：这次不粘贴 */
  onCancel(): void
}

/**
 * 粘贴的 AI 回答里有 \( \)、\[ \] 写的公式时，问要不要转换成 $ 写法（只管样子，逻辑在 usePasteMathPrompt）。
 * 默认焦点在「转换」（关上时卸掉，下次打开再自动聚焦），Esc 取消这次粘贴，点遮罩不关；关上后焦点由粘贴的地方自己放回编辑器（focusTriggerAfterClose 关掉）。
 * 在弹窗里按下鼠标不动编辑区的选区（mousedown 不走默认）：选区一动，编辑器会收掉光标所在的空行等，粘贴就放错了地方
 */
export default function PasteMathConfirm({ open, request, remember, onRemember, onChoose, onCancel }: Props): React.JSX.Element {
  return (
    <Modal
      open={open}
      width={440}
      centered
      closable={false}
      footer={null}
      mask={{ closable: false }}
      onCancel={onCancel}
      focusTriggerAfterClose={false}
      destroyOnHidden
      classNames={{ container: styles.container }}
    >
      {request && (
        <div onMouseDown={(e) => e.preventDefault()}>
          <div className={styles.head}>
            <span className={styles.icon} aria-hidden="true">
              <IconSigma size={18} />
            </span>
            <div className={styles.main}>
              {/* antd 只在用它自己的 title 时给 role="dialog" 加 aria-labelledby：这里自己指过去，读屏、测试按标题找得到这个弹窗 */}
              <h2 id="ss-paste-math-title" className={styles.title} ref={(h) => h?.closest('[role="dialog"]')?.setAttribute('aria-labelledby', h.id)}>
                {request.inMath ? `检测到 ${request.count} 个公式，只放公式本身吗？` : `检测到 ${request.count} 个公式，要转换成 $ 写法吗？`}
              </h2>
              <p className={styles.text}>
                {request.inMath
                  ? '光标在公式里：转换会去掉外面的 \\( \\)、\\[ \\]，只放公式本身；保留原样会把它们一起粘贴进去。'
                  : 'AI 回答里的公式用 \\( \\)、\\[ \\] 包着，直接粘贴会显示成乱码。转换后行内的写成 $…$，单独一行的写成 $$…$$。'}
              </p>
              <Checkbox className={styles.remember} checked={remember} onChange={(e) => onRemember(e.target.checked)}>
                以后不再询问
              </Checkbox>
              <p className={styles.hint}>勾上后以后都按这次的选择处理，可以在「设置 → 编辑器」里改回每次询问。</p>
            </div>
          </div>
          <div className={styles.actions}>
            <Button onClick={() => onChoose('keep')}>保留原样</Button>
            <Button type="primary" autoFocus onClick={() => onChoose('convert')}>
              转换
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
