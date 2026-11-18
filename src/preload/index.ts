import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '@shared/api'
import type { AppEvent } from '@shared/types'

// 主进程关闭窗口前发来 save-all-request(id)，跑完所有已注册的保存函数后回复 save-all-result
const saveAllHandlers = new Set<() => Promise<boolean>>()
ipcRenderer.on('save-all-request', async (_e, id: number) => {
  let ok = false
  try {
    // 没有注册保存函数 = 没有未保存的内容（例如离开页面时的自动保存在对话框弹出期间已经完成）
    ok = (await Promise.all([...saveAllHandlers].map((h) => h()))).every((r) => r === true)
  } catch {
    ok = false
  }
  ipcRenderer.send('save-all-result', { id, ok })
})

const bridge: Bridge = {
  invoke: (channel, ...args) => ipcRenderer.invoke('api', channel, ...args),
  onEvent(listener) {
    const handler = (_e: Electron.IpcRendererEvent, event: AppEvent): void => listener(event)
    ipcRenderer.on('app-event', handler)
    return () => ipcRenderer.removeListener('app-event', handler)
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  // 专用通道，通用的 'api' 通道没有按路径复制的接口；没有本地路径的 File（getPathForFile 返回 ''）不交给主进程
  importFiles: (courseId, destDir, files, dir) =>
    ipcRenderer.invoke('import-files', courseId, destDir, Array.from(files, (f) => webUtils.getPathForFile(f)).filter(Boolean), dir),
  setUnsaved: (unsaved) => ipcRenderer.send('unsaved-state', unsaved === true),
  setUnsavedFiles: (files) => ipcRenderer.send('unsaved-files', Array.isArray(files) ? files : []),
  onSaveAllRequest(handler) {
    saveAllHandlers.add(handler)
    return () => {
      saveAllHandlers.delete(handler)
    }
  }
}

contextBridge.exposeInMainWorld('bridge', bridge)
