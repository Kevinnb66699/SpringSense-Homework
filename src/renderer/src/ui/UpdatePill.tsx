import { cx } from './format'
import { IconArrowRight, IconSparkles } from './icons'
import styles from './UpdatePill.module.css'

export interface UpdatePillProps {
  /** ready：新版本已下载好，重启即可使用；installer：这个版本需要下载新的安装包 */
  kind: 'ready' | 'installer'
  version: string
  onClick(): void
}

/** 顶栏右侧的更新提示（放在全局刷新左边）；顶栏挤时只留图标和版本号（容器查询，见 AppLayout.module.css） */
export default function UpdatePill({ kind, version, onClick }: UpdatePillProps): React.JSX.Element {
  const label = kind === 'ready' ? '重启以更新' : '下载新安装包'
  // 顶栏挤时文字会收起（见 CSS），名字固定写全；data-update-pill：顶栏据此知道显示着更新提示（见 AppLayout.module.css）
  return (
    <button
      type="button"
      data-update-pill
      className={styles.pill}
      aria-label={`新版本 ${version} ${label}`}
      title={kind === 'ready' ? `新版本 ${version} 已下载好，点击立即重启并更新` : `新版本 ${version} 需要重新安装`}
      onClick={onClick}
    >
      <IconSparkles size={14} className={styles.icon} />
      <span className={styles.version}>
        <span className={styles.versionWord}>新版本 </span>
        {version}
      </span>
      <span className={styles.sep} aria-hidden="true" />
      <span className={styles.action}>{label}</span>
      <IconArrowRight size={13} className={cx(styles.icon, styles.arrow)} />
    </button>
  )
}
