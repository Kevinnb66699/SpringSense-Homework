import { githubAvatarUrl } from '@shared/githubUrl'
import { useAvatarImage } from '../../hooks/useAvatarImage'
import { cx } from '../../ui/format'
import styles from './Plaza.module.css'

/** GitHub 头像（按 2 倍屏取图）：加载出来之前、加载不出来（离线）时是首字母，加载出来淡入 */
export default function PlazaAvatar({ login, size = 20 }: { login: string; size?: number }): React.JSX.Element {
  const avatar = useAvatarImage(githubAvatarUrl(login, size * 2))
  return (
    <span className={styles.avatar} style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }} aria-hidden="true">
      {login.slice(0, 1).toUpperCase()}
      {avatar.src && (
        <img
          className={cx(styles.avatarImg, avatar.loaded && styles.avatarLoaded)}
          src={avatar.src}
          alt=""
          draggable={false}
          onLoad={avatar.onLoad}
          onError={avatar.onError}
        />
      )}
    </span>
  )
}
