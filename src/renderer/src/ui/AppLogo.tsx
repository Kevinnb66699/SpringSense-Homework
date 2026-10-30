import { cx } from './format'
import { IconSprout } from './icons'
import styles from './AppLogo.module.css'

/*
 * 应用 logo（左侧导航栏最上面）。现在是强调色圆角方块里的豆芽线条图标；换新 logo 只改这个文件和旁边的 AppLogo.module.css：
 * 1. 把图稿放到 src/renderer/src/ui/assets/（SVG 最好；PNG 要 2 倍图，至少 72×72）
 * 2. 在这里 import logo from './assets/logo.svg'，把下面的 <IconSprout size={20} /> 换成 <img src={logo} alt="" draggable={false} />
 * 3. 图稿自带底色和圆角时，删掉 AppLogo.module.css 里 .mark 的 background、color、box-shadow（尺寸 36×36 不用动）
 * 运行时的 Dock 图标见 src/main/dockIcon.ts；安装包里的图标（Finder、启动台、安装盘）要等下一个安装包。
 */
export default function AppLogo({ className }: { className?: string }): React.JSX.Element {
  return (
    <div className={cx(styles.mark, className)} role="img" aria-label="SpringSense Homework">
      <IconSprout size={20} />
    </div>
  )
}
