import { useEffect, useState } from 'react'
import AppLogo from './AppLogo'
import { cx } from './format'
import { IconBoard, IconGithub, IconLibrary, IconNote, IconSettings, IconPicture } from './icons'
import styles from './AppLayout.module.css'

/** 和程序的路由一致：/ 作业看板、/memos 备忘录、/courses 课程管理、/settings 设置 */
export type NavKey = '/' | '/memos' | '/courses' | '/appearance' | '/settings'

const NAV: { key: NavKey; label: string; icon: React.ReactNode }[] = [
  { key: '/', label: '作业看板', icon: <IconBoard size={20} /> },
  { key: '/memos', label: '备忘录', icon: <IconNote size={20} /> },
  { key: '/courses', label: '课程管理', icon: <IconLibrary size={20} /> },
  { key: '/appearance', label: '外观壁纸', icon: <IconPicture size={20} /> },
  { key: '/settings', label: '设置', icon: <IconSettings size={20} /> }
]

export interface AppLayoutProps {
  /** 当前高亮的导航项；工作区算在「作业看板」下，冲突页传 null */
  navKey: NavKey | null
  /** 顶栏标题 */
  title: React.ReactNode
  /** 已连接的 GitHub 账号；null = 未连接（头像位置显示虚线圈，点了去设置） */
  /** avatarUrl：头像，加载不出来（离线、找不到这个账号）时显示用户名首字母；via：通过 Token 还是 SSH 密钥连接（只影响悬停说明） */
  github: { login: string; avatarUrl?: string | null; via?: 'token' | 'ssh' } | null
  /** 顶栏右侧，一般放 <RefreshButton /> */
  headerExtra?: React.ReactNode
  /** 0–1：全局刷新进行中时，在顶栏底部画一条细进度线；不刷新时传 null */
  progress?: number | null
  /** 工作区、冲突页自己管理内边距和滚动 */
  fullBleed?: boolean
  /** 页面自定义顶栏左侧内容的挂载点（工作区：返回、课程、标题…）；customHeader 时不显示 title */
  headerSlotRef?: React.Ref<HTMLDivElement>
  /** 页面自定义顶栏右侧按钮的挂载点，排在 headerExtra 左边；里面有东西时顶栏算挤，右侧按顺序收起（容器查询，见 AppLayout.module.css） */
  headerExtraSlotRef?: React.Ref<HTMLDivElement>
  customHeader?: boolean
  onNavigate(key: NavKey): void
  children: React.ReactNode
}

/** 应用外壳：左侧 72px 图标导航栏 + 56px 顶栏 + 内容区 */
export default function AppLayout({
  navKey,
  title,
  github,
  headerExtra,
  progress,
  fullBleed = false,
  headerSlotRef,
  headerExtraSlotRef,
  customHeader = false,
  onNavigate,
  children
}: AppLayoutProps): React.JSX.Element {
  // 加载失败的头像地址：换了账号（地址变了）自动重新加载；网络恢复、回到这个窗口时再试一次
  const [brokenAvatar, setBrokenAvatar] = useState<string | null>(null)
  // 已经加载出来的头像地址：加载出来之前先显示首字母
  const [loadedAvatar, setLoadedAvatar] = useState<string | null>(null)
  useEffect(() => {
    const retry = (): void => setBrokenAvatar(null)
    window.addEventListener('online', retry)
    window.addEventListener('focus', retry)
    return () => {
      window.removeEventListener('online', retry)
      window.removeEventListener('focus', retry)
    }
  }, [])
  const avatarUrl = github?.avatarUrl && github.avatarUrl !== brokenAvatar ? github.avatarUrl : null
  return (
    <div className={styles.app} data-wallpaper-shell>
      <nav className={styles.rail} data-glass="rail" aria-label="主导航">
        <AppLogo className={styles.logo} />
        {NAV.map((item) => {
          const on = item.key === navKey
          return (
            <button
              key={item.key}
              type="button"
              className={cx(styles.navItem, on && styles.navActive)}
              aria-current={on ? 'page' : undefined}
              onClick={() => onNavigate(item.key)}
            >
              <span className={styles.navPill}>{item.icon}</span>
              <span className={styles.navLabel}>{item.label}</span>
            </button>
          )
        })}
        <div className={styles.grow} />
        <button
          type="button"
          className={cx(styles.account, !github && styles.accountMissing)}
          title={github ? `${github.login}${github.via === 'ssh' ? ' · 通过 SSH 密钥连接' : ''}` : '未连接 GitHub，去设置'}
          aria-label={github ? `GitHub 账号 ${github.login}` : '未连接 GitHub'}
          onClick={() => onNavigate('/settings')}
        >
          {github ? (
            <span className={styles.avatar} aria-hidden="true">
              {github.login.slice(0, 1).toUpperCase()}
              {avatarUrl && (
                <img
                  className={cx(styles.avatarImg, avatarUrl === loadedAvatar && styles.avatarLoaded)}
                  src={avatarUrl}
                  alt=""
                  draggable={false}
                  onLoad={() => setLoadedAvatar(avatarUrl)}
                  onError={() => setBrokenAvatar(avatarUrl)}
                />
              )}
            </span>
          ) : (
            <span className={styles.avatarEmpty} aria-hidden="true">
              <IconGithub size={16} />
            </span>
          )}
          <span className={styles.accountName}>{github ? github.login : '未连接'}</span>
        </button>
      </nav>

      <div className={styles.main}>
        <header className={styles.header} data-glass="header">
          {!customHeader && <h1 className={styles.title}>{title}</h1>}
          <div ref={headerSlotRef} className={cx(styles.headerSlot, !customHeader && styles.slotEmpty)} />
          <div className={styles.headerExtra}>
            <div ref={headerExtraSlotRef} className={styles.headerExtraSlot} />
            {headerExtra}
          </div>
          {progress != null && (
            <span className={styles.progress} style={{ width: `${Math.max(6, Math.min(100, progress * 100))}%` }} aria-hidden="true" />
          )}
        </header>
        <main className={cx(styles.content, fullBleed && styles.fullBleed)} data-glass="content">{children}</main>
      </div>
    </div>
  )
}
