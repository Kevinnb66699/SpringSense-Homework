import { Modal } from 'antd'
import { IconCheck } from '../../ui/icons'
import Btn from '../courses/Btn'
import styles from './Memos.module.css'

export const MEMO_SORT_TITLE = '完成的备忘要自动排到最下面吗？'

interface Props {
  open: boolean
  /** 选了：true = 自动排序，false = 不排序 */
  onChoose(autoSort: boolean): void
  /** 没选就关了（Esc、点外面、×）：这次照不排序，下次打勾再问 */
  onDismiss(): void
  /** 关的动画放完 */
  afterClose(): void
}

/** 第一次打勾时问一次：完成的要不要自动排到最下面（选了就不再问，备忘录顶上的开关可以改） */
export default function MemoSortDialog(p: Props): React.JSX.Element {
  return (
    <Modal open={p.open} onCancel={p.onDismiss} afterClose={p.afterClose} footer={null} width={460} centered destroyOnHidden title={null}>
      <div className={styles.ask}>
        <span className={styles.askIcon} aria-hidden="true">
          <IconCheck size={14} strokeWidth={3} />
        </span>
        <div className={styles.askMain}>
          <h2 className={styles.askTitle}>{MEMO_SORT_TITLE}</h2>
          <ul className={styles.askList}>
            <li>
              <b>自动排序</b>：打了勾的马上挪到最下面，照样看得到，最近完成的在前。
            </li>
            <li>
              <b>不排序</b>：打了勾的先留在原处，离开备忘录后收进「已完成」。
            </li>
          </ul>
          <p className={styles.askHint}>以后可以用备忘录顶上的「完成的自动排到最下面」开关改。</p>
          <div className={styles.askActions}>
            <Btn onClick={() => p.onChoose(false)}>不排序</Btn>
            {/* 打开时光标在「自动排序」上（不在 × 上：按回车、空格就是选了，不是没选就关了） */}
            <Btn variant="primary" autoFocus onClick={() => p.onChoose(true)}>
              自动排序
            </Btn>
          </div>
        </div>
      </div>
    </Modal>
  )
}
