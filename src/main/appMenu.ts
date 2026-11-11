// 应用菜单（macOS 屏幕顶上的菜单栏；Windows 上窗口里的菜单栏）。不设置时 Electron 用它默认的那一套，里面的「显示」菜单有
// 放大 ⌘+ / 缩小 ⌘- / 实际大小 ⌘0、重新载入 ⌘R / ⇧⌘R、开发者工具：⌘= ⌘- 在 Markdown 编辑器的表格里是插入行、删除行（#45），
// 表格外面按到了整个界面就跟着放大缩小；安装包里按 ⌘R 会重新载入界面。这里换成自己的一套（用户定的）：
// - 应用菜单、编辑菜单（撤销、重做、剪切、拷贝、粘贴、粘贴并匹配样式、全选——macOS 上 ⌘C ⌘V ⌘Z 这些要有菜单项才起作用）、窗口菜单照旧（Electron 的 role）；
// - 文件菜单照旧（只有「关闭窗口」⌘W）；
// - 显示菜单只留「进入全屏」，去掉放大 / 缩小 / 实际大小；重新载入、开发者工具只在开发时有（没打包的应用，E2E 测试也算）；
// - 不要 Electron 默认的「帮助」菜单（里面是 Electron 官网的链接）。
// 只用 Electron 的类型，不引 electron 本身（单元测试直接调 appMenuTemplate）
import type { MenuItemConstructorOptions } from 'electron'

/** dev：开发时（没打包）；mac：macOS 上 */
export function appMenuTemplate(dev: boolean, mac: boolean): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions[] = [
    ...(dev ? ([{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }] as MenuItemConstructorOptions[]) : []),
    { role: 'togglefullscreen' }
  ]
  const app: MenuItemConstructorOptions[] = mac ? [{ role: 'appMenu' }] : []
  return [...app, { role: 'fileMenu' }, { role: 'editMenu' }, { label: 'View', submenu: view }, { role: 'windowMenu' }]
}
