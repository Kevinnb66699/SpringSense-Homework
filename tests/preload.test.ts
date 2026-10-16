// preload：未保存状态上报与"全部保存"请求的往返
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bridge } from '@shared/api'

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

async function loadPreload(): Promise<{ bridge: Bridge; ipcRenderer: EventEmitter & { send: ReturnType<typeof vi.fn> } }> {
  vi.resetModules()
  const ipcRenderer = Object.assign(new EventEmitter(), { send: vi.fn(), invoke: vi.fn() })
  let bridge: Bridge | undefined
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld: (_key: string, value: Bridge) => (bridge = value) },
    ipcRenderer,
    webUtils: { getPathForFile: () => '' }
  }))
  await import('../src/preload/index')
  return { bridge: bridge!, ipcRenderer }
}

afterEach(() => {
  vi.doUnmock('electron')
})

describe('preload bridge', () => {
  it('setUnsaved 上报给主进程', async () => {
    const { bridge, ipcRenderer } = await loadPreload()
    bridge.setUnsaved(true)
    bridge.setUnsaved(false)
    expect(ipcRenderer.send.mock.calls).toEqual([
      ['unsaved-state', true],
      ['unsaved-state', false]
    ])
  })

  it('save-all-request：运行已注册的保存函数并回复结果', async () => {
    const { bridge, ipcRenderer } = await loadPreload()
    const request = async (id: number): Promise<unknown> => {
      ipcRenderer.send.mockClear()
      ipcRenderer.emit('save-all-request', {}, id)
      await flush()
      return ipcRenderer.send.mock.calls
    }

    // 没有注册保存函数 = 没有未保存的内容
    expect(await request(1)).toEqual([['save-all-result', { id: 1, ok: true }]])

    const off = bridge.onSaveAllRequest(async () => true)
    expect(await request(2)).toEqual([['save-all-result', { id: 2, ok: true }]])

    const offFailing = bridge.onSaveAllRequest(async () => false)
    expect(await request(3)).toEqual([['save-all-result', { id: 3, ok: false }]])
    offFailing()

    const offThrowing = bridge.onSaveAllRequest(async () => {
      throw new Error('disk full')
    })
    expect(await request(4)).toEqual([['save-all-result', { id: 4, ok: false }]])
    offThrowing()

    expect(await request(5)).toEqual([['save-all-result', { id: 5, ok: true }]])
    off()
    expect(await request(6)).toEqual([['save-all-result', { id: 6, ok: true }]])
  })
})
