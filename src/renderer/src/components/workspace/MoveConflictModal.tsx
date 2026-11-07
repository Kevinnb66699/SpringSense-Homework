import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Modal } from 'antd'
import { keepBothName } from '@shared/fileMove'
import type { MoveChoice } from '@shared/types'
import { baseName } from '../../hooks/fileKind'
import type { ConflictAsk } from '../../hooks/useTreeMove'
import { IconAlertTriangle } from '../../ui/icons'
import styles from './MoveConflictModal.module.css'

interface Props {
  /** 正在问的重名；null = 关上（收起的动画放完之前还显示最后一个） */
  ask: ConflictAsk | null
  /** all：勾了「对所有冲突都这样」 */
  onAnswer(choice: MoveChoice, all: boolean): void
}

const kind = (t: 'file' | 'dir'): string => (t === 'dir' ? '文件夹' : '文件')
const TITLE_ID = 'ss-move-conflict-title'

/**
 * 文件树里拖动移动时重名了（和 Finder 一样一个一个问）：取消（这一项留在原处）/ 保留两者（名字后面加编号）/ 替换（原来的移到废纸篓，撤销可以放回）。
 * 还有别的重名时可以勾「对所有冲突都这样」。换到下一个重名时内容淡入；Esc = 取消这一项
 */
export default function MoveConflictModal({ ask, onAnswer }: Props): React.JSX.Element | null {
  const last = useRef(ask)
  if (ask) last.current = ask
  const shown = ask ?? last.current
  // 「对所有冲突都这样」每问一个重新开始不勾
  const [all, setAll] = useState(false)
  const asking = ask?.conflict.from
  useEffect(() => setAll(false), [asking])
  if (!shown) return null
  const { conflict: c, dest, others, items } = shown
  const answer = (choice: MoveChoice): void => {
    if (ask) onAnswer(choice, others > 0 && all)
  }
  const existing = baseName(c.existing)
  return (
    <Modal
      open={!!ask}
      width={460}
      centered
      closable={false}
      footer={null}
      mask={{ closable: false }}
      onCancel={() => answer('skip')}
      classNames={{ container: styles.container }}
    >
      {/* antd 的 Modal 只在用它自己的 title 时才给对话框 aria-labelledby（传给 Modal 的不会放到对话框上）：自己加上，读屏软件读得出这是什么对话框 */}
      <div key={c.from} ref={(el) => el?.closest('[role="dialog"]')?.setAttribute('aria-labelledby', TITLE_ID)} className={styles.body}>
        <div className={styles.head}>
          <span className={styles.icon} aria-hidden="true">
            <IconAlertTriangle size={18} strokeWidth={2.2} />
          </span>
          <div className={styles.main}>
            <h2 id={TITLE_ID} className={styles.title}>
              「{baseName(dest)}」里已经有{kind(c.existingType)}「{existing}」了
            </h2>
            <p className={styles.text}>
              要用移过去的{kind(c.type)}「{baseName(c.from)}」替换它吗？
              {c.canReplace
                ? `替换后原来的${kind(c.existingType)}${c.existingType === 'dir' ? '（连同里面的所有文件）' : ''}会移到废纸篓（马上点提示里的「撤销」可以放回来）。`
                : `「${existing}」里面就有要移动的项目，不能替换它。`}
            </p>
            <p className={styles.text}>
              保留两者：移过去的名字后面加上编号，如「{keepBothName(baseName(c.from), c.type === 'dir')}」。{items > 1 ? '取消：这一项留在原处，别的照常移动。' : ''}
            </p>
            {others > 0 && (
              <Checkbox className={styles.all} checked={all} onChange={(e) => setAll(e.target.checked)}>
                对所有冲突都这样（还有 {others} 个）
              </Checkbox>
            )}
          </div>
        </div>
        <div className={styles.actions}>
          <Button onClick={() => answer('skip')}>取消</Button>
          <Button autoFocus type="primary" onClick={() => answer('keepBoth')}>
            保留两者
          </Button>
          <Button danger disabled={!c.canReplace} onClick={() => answer('replace')}>
            替换
          </Button>
        </div>
      </div>
    </Modal>
  )
}
