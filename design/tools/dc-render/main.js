// 截图用的空白 Electron 窗口（shoot.spec.ts 里逐个加载画板）
const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => {
  app.dock?.hide()
  const win = new BrowserWindow({ show: false, width: 1280, height: 800 })
  void win.loadURL('about:blank')
})
