import type { UpdateState } from '@shared/types'
import { cx, formatShortTime } from '../../ui/format'
import { IconAlertTriangle, IconCheck, IconExternal, IconRefresh, IconSparkles, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconInfo } from '../courses/icons'
import Section, { type BadgeTone } from './Section'
import styles from './Settings.module.css'

interface Props {
  /** null = 还没读到 */
  state: UpdateState | null
  now: Date
  onCheck(): void
  onRestart(): void
  onOpenUrl(url: string): void
}

const SOURCE: Record<UpdateState['current']['source'], string> = {
  builtin: '安装包自带',
  hot: '在线更新',
  dev: '开发版'
}

function badgeOf(s: UpdateState): { text: string; tone: BadgeTone } {
  switch (s.status) {
    case 'checking':
      return { text: '检查中…', tone: 'busy' }
    case 'downloading':
      return { text: s.percent != null ? `下载中 ${s.percent}%` : '下载中…', tone: 'busy' }
    case 'ready':
      return { text: '等待重启', tone: 'ok' }
    case 'installer-required':
      return { text: '需要新安装包', tone: 'warn' }
    case 'up-to-date':
      return { text: '已是最新', tone: 'ok' }
    case 'error':
      return { text: '检查失败', tone: 'bad' }
    case 'disabled':
      return { text: '不自动更新', tone: 'neutral' }
    default:
      return { text: '未检查', tone: 'neutral' }
  }
}

/** 设置页「关于与更新」：当前版本、检查更新、重启以更新 / 下载新安装包 */
export default function UpdateSection({ state, now, onCheck, onRestart, onOpenUrl }: Props): React.JSX.Element {
  const busy = state?.status === 'checking' || state?.status === 'downloading'
  const disabled = !state || state.status === 'disabled'
  const cur = state?.current
  return (
    <Section
      icon={<IconInfo size={18} />}
      title="关于与更新"
      desc="新版本会在后台自动下载并校验，重启应用后生效。"
      badge={state ? badgeOf(state) : undefined}
    >
      {cur && (
        <span className={styles.small}>
          当前版本 <strong>{cur.code}</strong>（{SOURCE[cur.source]}）{cur.source === 'hot' && ` · 安装包 ${cur.shell}`}
        </span>
      )}

      {state?.status === 'ready' && state.version && (
        <div className={cx(styles.box, styles.boxMuted)} role="status">
          <IconSparkles size={16} />
          <div className={styles.boxBody}>
            <span className={styles.boxTitle}>新版本 {state.version} 已下载好</span>
            {state.notes && <span style={{ whiteSpace: 'pre-wrap' }}>{state.notes}</span>}
            <span>重启后生效。编辑器里有没保存的修改时，会先问你要不要保存。</span>
          </div>
        </div>
      )}
      {state?.status === 'installer-required' && state.version && (
        <div className={cx(styles.box, styles.boxWarn)} role="status">
          <IconAlertTriangle size={16} />
          <div className={styles.boxBody}>
            <span className={styles.boxTitle}>新版本 {state.version} 需要重新安装</span>
            {state.notes && <span style={{ whiteSpace: 'pre-wrap' }}>{state.notes}</span>}
            <span>这个版本改动了应用的底层组件，没法在线更新。请下载新的安装包，覆盖安装即可，课程和设置都会保留。</span>
          </div>
        </div>
      )}
      {state?.status === 'error' && state.message && (
        <div className={cx(styles.box, styles.boxBad)} role="alert">
          <IconXCircle size={16} />
          <div className={styles.boxBody}>
            <span className={styles.boxTitle}>检查更新失败</span>
            <span>{state.message}</span>
          </div>
        </div>
      )}

      <div className={styles.row}>
        {state?.status === 'ready' && (
          <Btn variant="primary" icon={<IconRefresh size={14} />} onClick={onRestart}>
            重启以更新
          </Btn>
        )}
        {state?.status === 'installer-required' && state.installerUrl && (
          <Btn variant="primary" onClick={() => onOpenUrl(state.installerUrl!)}>
            下载新安装包
            <IconExternal size={12} />
          </Btn>
        )}
        <Btn icon={<IconRefresh size={14} />} disabled={disabled || busy} loading={busy} onClick={onCheck}>
          {state?.status === 'downloading' ? '下载中…' : busy ? '检查中…' : '检查更新'}
        </Btn>
        {state?.status === 'up-to-date' && (
          <span className={cx(styles.status, styles.statusOk, styles.statusSmall)} role="status">
            <IconCheck size={14} />
            已是最新版本
          </span>
        )}
        {state?.checkedAt && state.status !== 'checking' && <span className={styles.small}>上次检查 {formatShortTime(state.checkedAt, now)}</span>}
      </div>
      {disabled && cur && <span className={styles.small}>{cur.source === 'dev' ? '开发运行时不检查更新。' : '已关闭自动更新。'}</span>}
    </Section>
  )
}
