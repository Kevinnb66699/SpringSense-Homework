/*
 * 菜单栏图标（macOS 的模板图：只用黑色和透明度，系统按菜单栏的深浅色自动换颜色）。现在是占位图（一个钟），以后换成设计好的图稿：
 * 1. 画 16×16 和 32×32（@2x）两张 PNG，只用黑色 + 透明度，四周留 1px 左右的空
 * 2. 转成 data URL：`base64 -i trayTemplate.png`，前面加上 data:image/png;base64,，替换下面两个字符串
 * 图片直接写在代码里：热更新包、asar 里都不用另外找图片文件。
 */
export const TRAY_ICON_1X =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAu0lEQVR42rWTsQ3DMAwEr3CRETyAi4yRQTyEiwwQwIWHyQAuXGQIFR4jhUoVSYpXIBAiHAPOAyz0Ih98ioI/oAUmIABJEcS1W8U9EFU0A6NiFheV4xa/gAXoxF0UiFuU09fajkpoCv6hyGiUE62dSS12RtgK5E6Sar4I8skPAig3lETSsGoCa2X6o2o2Ba66e34ON+DkCXgWsue7pj94Frwhljirg+oQvWe0cJ/RWyRrxV2kQ1b5kM+0G28My0aJZFCA8gAAAABJRU5ErkJggg=='

export const TRAY_ICON_2X =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABe0lEQVR42u2XIW7DQBBFHwgwLAwwDPQhCgoNAgt9gB6gwCBSoYGP0EP0EAYFPsCCHCCwICAglaW1NJqu7R03kVZVR1pi/Z35npn9Owv/ZrMnoAE64ARc/Tr5b43H3NQ2QAU4EXBpOb9n89vgBdAbAuvVex+rbA98KYdDqlugBHKBzf23VpXm6n3s1wS/CCdnoAayiL2Zx57F/ouFRKH+3E2kcQcc/dpN+HEqE0VMw/Uq+HYCWwtcPYHZKhL9UmNWKu1zjA8Ce1jIqCxHNUfARfyVlYDOlpsTGdnt2Q0JZOp0BMWqEYA2olktBPA+R3wTAnQCUN6BQCnwXQggU5TfgUCuSvzDpHphJDBowXPEntkYVgJVQPs/gce1BKwlGOwloP3D+gio42IJrE042gPwpsRmLIupCa3HMCS77+ISO1qPoVWI5qT3VZUgSoisUmyxKCm2XkaWjERfRpbrOLYvTNexZSCJ8WMeSJIYyZIYSpMYy5N4mCTxNPvb9g18dhrMIsYW3AAAAABJRU5ErkJggg=='
