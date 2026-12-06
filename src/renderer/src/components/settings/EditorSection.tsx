import { Select } from 'antd'
import type { PasteMathPref } from '../../hooks/useMarkdownPrefs'
import { IconSigma } from '../workspace/icons'
import Section from './Section'
import styles from './Settings.module.css'

interface Props {
  /** 粘贴 AI 回答里的公式：每次询问 / 自动转换 / 保留原样 */
  pasteMath: PasteMathPref
  onPasteMath(v: PasteMathPref): void
}

const CHOICES: { value: PasteMathPref; label: string }[] = [
  { value: 'ask', label: '每次询问（推荐）' },
  { value: 'convert', label: '自动转换成 $ 写法' },
  { value: 'keep', label: '保留原样' }
]

/** 设置页「编辑器」：粘贴 AI 回答里的公式时怎么处理（记在这台电脑上；粘贴时弹窗里勾「以后不再询问」改的也是它） */
export default function EditorSection({ pasteMath, onPasteMath }: Props): React.JSX.Element {
  return (
    <Section icon={<IconSigma size={18} />} title="编辑器" desc="Markdown 编辑器的设置，只记在这台电脑上。">
      <div className={styles.field}>
        <span className={styles.label}>
          <label htmlFor="paste-math">粘贴 AI 回答里的公式</label>
        </span>
        <div className={styles.row}>
          <Select id="paste-math" value={pasteMath} style={{ width: 220 }} onChange={onPasteMath} options={CHOICES} />
        </div>
      </div>
      <span className={styles.small}>
        从 ChatGPT 等复制的回答里，公式用 \( \)、\[ \] 包着，直接粘贴会显示成乱码；转换后行内的写成 $…$，单独一行的写成 $$…$$。在编辑器里自己复制再粘贴的、粘贴到代码里的照原样。
      </span>
    </Section>
  )
}
