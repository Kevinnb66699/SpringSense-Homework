import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '@shared/api'
import type { AppEvent } from '@shared/types'

// 主进程关闭窗口前发来 save-all-request(id)，跑完所有已注册的保存函数后回复 save-all-result
const saveAllHandlers = new Set<() => Promise<boolean>>()
ipcRenderer.on('save-all-request', async (_e, id: number) => {
  let ok = false
  try {
    // 没有注册保存函数却被要求保存，说明状态不一致，按失败处理
    ok = saveAllHandlers.size > 0 && (await Promise.all([...saveAllHandlers].map((h) => h()))).every((r) => r === true)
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
  setUnsaved: (unsaved) => ipcRenderer.send('unsaved-state', unsaved === true),
  onSaveAllRequest(handler) {
    saveAllHandlers.add(handler)
    return () => {
      saveAllHandlers.delete(handler)
    }
  }
}

contextBridge.exposeInMainWorld('bridge', bridge)
