// 应用菜单（src/main/appMenu.ts，#45）：没有放大 / 缩小（⌘= ⌘- 留给 Markdown 编辑器的表格），编辑菜单（⌘C ⌘V ⌘Z 靠它）、应用菜单、窗口菜单照旧，
// 重新载入、开发者工具只在开发时有，没有 Electron 默认的「帮助」
import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it } from 'vitest'
import { appMenuTemplate } from '../src/main/appMenu'

/** 所有的项（连同子菜单里的）的 role */
const roles = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [...(i.role ? [i.role] : []), ...(Array.isArray(i.submenu) ? roles(i.submenu) : [])])
/** 所有写了的快捷键 */
const accelerators = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [...(i.accelerator ? [String(i.accelerator)] : []), ...(Array.isArray(i.submenu) ? accelerators(i.submenu) : [])])

describe('应用菜单', () => {
  it('macOS、安装包：应用菜单、文件、编辑、显示（只有全屏）、窗口；没有放大缩小、重新载入、开发者工具、帮助', () => {
    const menu = appMenuTemplate(false, true)
    expect(roles(menu)).toEqual(['appMenu', 'fileMenu', 'editMenu', 'togglefullscreen', 'windowMenu'])
    expect(menu.map((i) => i.label ?? i.role)).toEqual(['appMenu', 'fileMenu', 'editMenu', 'View', 'windowMenu'])
    expect(accelerators(menu)).toEqual([])
  })

  it('开发时多了重新载入、开发者工具；还是没有放大缩小', () => {
    const r = roles(appMenuTemplate(true, true))
    expect(r).toEqual(['appMenu', 'fileMenu', 'editMenu', 'reload', 'forceReload', 'toggleDevTools', 'togglefullscreen', 'windowMenu'])
    for (const zoom of ['zoomIn', 'zoomOut', 'resetZoom', 'viewMenu', 'help']) expect(r).not.toContain(zoom)
  })

  it('Windows：没有 macOS 的应用菜单，别的一样', () => {
    expect(roles(appMenuTemplate(false, false))).toEqual(['fileMenu', 'editMenu', 'togglefullscreen', 'windowMenu'])
  })
})
