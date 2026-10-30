import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, nativeImage } from 'electron'

/** 运行时 Dock 图标的文件名：放在 src/renderer/public/ 里，构建时复制到 out/renderer/（跟着热更新发布） */
export const DOCK_ICON = 'dock-icon.png'

/*
 * 应用运行时的 Dock 图标（macOS）。现在没有图稿、不带这个文件，什么都不做，Dock 里还是安装包自带的图标。换图标：
 * 1. 1024×1024 的 PNG 存成 src/renderer/public/dock-icon.png
 * 2. macOS 26 不会给运行时设置的图标自动加圆角：图稿要自己画好圆角方形，四周留透明边（和系统图标一样，约 100px）
 * 3. 应用内左上角的 logo 是另一个文件：src/renderer/src/ui/AppLogo.tsx
 * Finder、启动台、安装盘、通知里的图标在安装包里，要等下一个安装包（electron-builder.yml 的 mac.icon / win.icon）。
 * rendererDir：out/renderer（构建好的界面所在的文件夹）。返回是否换了图标。
 */
export function applyDockIcon(rendererDir: string): boolean {
  const file = join(rendererDir, DOCK_ICON)
  if (process.platform !== 'darwin' || !app.dock || !existsSync(file)) return false
  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) return false
  app.dock.setIcon(image)
  return true
}
