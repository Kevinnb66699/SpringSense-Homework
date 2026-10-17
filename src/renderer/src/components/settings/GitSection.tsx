import { Radio } from 'antd'
import type { GitSource, SettingsView } from '@shared/types'
import { cx } from '../../ui/format'
import { IconGitBranch } from '../courses/icons'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

interface Props {
  git: SettingsView['git']
  onChange(source: GitSource): Promise<boolean>
}

export default function GitSection({ git, onChange }: Props): React.JSX.Element {
  const [busy, run] = useBusy()
  const hasSystem = !!git.systemPath
  const options: { value: GitSource; title: string; sub: string; meta: string; recommended?: boolean; warn?: boolean; disabled?: boolean }[] = [
    { value: 'bundled', title: '内置 Git', sub: '随应用安装，版本固定，最省心', meta: git.bundledVersion ?? '', recommended: true },
    {
      value: 'system',
      title: '系统 Git',
      sub: hasSystem ? '用电脑上已安装的 git' : '没找到可用的 git，需要先安装 Xcode 命令行工具',
      meta: hasSystem ? [git.systemPath, git.systemVersion?.replace(/\s*\(.*\)$/, '')].filter(Boolean).join(' · ') : '未安装',
      warn: !hasSystem,
      // 没装就不能选（已经选着的话保留，方便切回内置）
      disabled: !hasSystem && git.source !== 'system'
    }
  ]
  return (
    <Section icon={<IconGitBranch size={18} />} title="Git" desc="内置 Git 只在本应用内使用，不会影响电脑上已安装的 git。">
      <Radio.Group
        className={styles.options}
        aria-label="使用哪个 Git"
        value={git.source}
        disabled={!!busy}
        style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        onChange={(e) => void run('source', () => onChange(e.target.value as GitSource))}
      >
        {options.map((o) => (
          <Radio
            key={o.value}
            value={o.value}
            disabled={o.disabled}
            className={cx(styles.option, git.source === o.value && styles.optionOn, o.disabled && styles.optionOff)}
          >
            <span className={styles.optionInner}>
              <span className={styles.optionText}>
                <span className={styles.optionTitle}>
                  {o.title}
                  {o.recommended && <span className={styles.recommend}>推荐</span>}
                </span>
                <span className={styles.optionSub}>{o.sub}</span>
              </span>
              {o.meta && <span className={cx(styles.optionMeta, o.warn && styles.optionMetaWarn)}>{o.meta}</span>}
            </span>
          </Radio>
        ))}
      </Radio.Group>
    </Section>
  )
}
