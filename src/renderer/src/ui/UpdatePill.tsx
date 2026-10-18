import { IconArrowRight, IconSparkles } from './icons'
import styles from './UpdatePill.module.css'

export interface UpdatePillProps {
  /** ready：新版本已下载好，重启即可使用；installer：这个版本需要下载新的安装包 */
  kind: 'ready' | 'installer'
  version: string
  onClick(): void
}

/** 顶栏右侧的更新提示（放在全局刷新左边） */
export default function UpdatePill({ kind, version, onClick }: UpdatePillProps): React.JSX.Element {
  const label = kind === 'ready' ? '重启以更新' : '下载新安装包'
  return (
    <button
      type="button"
      className={styles.pill}
      title={kind === 'ready' ? `新版本 ${version} 已下载好，重启后生效` : `新版本 ${version} 需要重新安装`}
      onClick={onClick}
    >
      <IconSparkles size={14} className={styles.icon} />
      <span className={styles.version}>新版本 {version}</span>
      <span className={styles.sep} aria-hidden="true" />
      <span className={styles.action}>{label}</span>
      <IconArrowRight size={13} className={styles.icon} />
    </button>
  )
}
