/*
 * 菜单栏图标（macOS 的模板图：只用黑色和透明度，系统按菜单栏的深浅色自动换颜色）。
 * 图稿是设计稿「H · 菜单栏图标」选定的 A · 嫩芽：design/handoff/menubar/A-sprout/（SVG + 16px / 32px PNG），
 * 由 design/tools/menubar_icons.py 生成。改图后重新生成，再把两张 PNG 转成 data URL 换掉下面两个字符串：
 * `base64 -i trayTemplate.png`，前面加上 data:image/png;base64,
 * 图片直接写在代码里：热更新包、asar 里都不用另外找图片文件。
 */
export const TRAY_ICON_1X =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAw0lEQVR42sXTMUoDURDG8R8mWgU8QsAUYmeqlILptfIAOYeNuYKtgoVFbhDIAdKLpcVCbiCBaCVr8xaGsOv6FsEPhvcY5vszb5jHP+kQAzjoYL7BG8a5xh4eUaY4zQU8BPMO/RzzdTCXWNQVneCoAfASzB84qyu6T609YxTy42D+xFVTmxehcIvLlL9NuTXO2966CpB3PKX79LfDOsYyQL7Sma0J5njtCqh01waoW4YZhmGwFQg2aS4/qthbmhjFn3/Lb/LMNDsiZ+kqAAAAAElFTkSuQmCC'

export const TRAY_ICON_2X =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABV0lEQVR42u2WsUsDMRSHvxZRUFARKWIXOwl1Ewc30UlBujgWOjs7Oji4KC4u7oI4ufkPOLgouKmdFOpWdBWK1Za4RAjh7t31YlLE/iDD5fLe93u5F3Iw0D/TNLBoTuQDgSeBA6ABVEJXXQVeAaXHTijwKHBugH9GLQR8AriJgCtgJUTlcXAFTPk2cCbAH3zDtwS4AvZ9woeBFwH+Bcz5NLCdUP1J2kRLeiuLPRqoC/BnYDxtonUjsA7sATMJMcsC/A0o91LJGPBhJWnpBhqJiTmKgTeAhSzf8zIm4R0wG7H+MWLthcuZ3xS29AkoGGsL1vt7YMO1o3PArWDiGhiy5q70TZf7rWNVBt4FE7vWsxetCSZaIQwAzOstVwnDu1aBU6DZLwOmShEnJXO3u0i55srTZ/0JA4dAJ0Xj2e86Ota5B9r6ZyOLPoULLPUOHAPdDPCujh1I1Dc/uLM3QnZNQwAAAABJRU5ErkJggg=='
