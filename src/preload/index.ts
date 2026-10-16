import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '@shared/api'
import type { AppEvent } from '@shared/types'

const bridge: Bridge = {
  invoke: (channel, ...args) => ipcRenderer.invoke('api', channel, ...args),
  onEvent(listener) {
    const handler = (_e: Electron.IpcRendererEvent, event: AppEvent): void => listener(event)
    ipcRenderer.on('app-event', handler)
    return () => ipcRenderer.removeListener('app-event', handler)
  },
  pathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('bridge', bridge)
