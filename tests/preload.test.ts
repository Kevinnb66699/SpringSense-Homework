// preload：未保存状态上报与"全部保存"请求的往返
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bridge } from '@shared/api'

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

async function loadPreload(): Promise<{ bridge: Bridge; ipcRenderer: EventEmitter & Record<'send' | 'invoke', ReturnType<typeof vi.fn>> }> {
  vi.resetModules()
  const ipcRenderer = Object.assign(new EventEmitter(), { send: vi.fn(), invoke: vi.fn() })
  let bridge: Bridge | undefined
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld: (_key: string, value: Bridge) => (bridge = value) },
    ipcRenderer,
    // 测试里的「File」带着 path 字段，和 Finder 拖进来的文件一样有本地路径；没有的（截图）返回 ''
    webUtils: { getPathForFile: (f: { path?: string }) => f.path ?? '' }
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

  it('setUnsavedFiles 把没保存的文件报给主进程（AI 工具不改、不提交它们）；不是数组的当没有', async () => {
    const { bridge, ipcRenderer } = await loadPreload()
    bridge.setUnsavedFiles([{ courseId: 'me__hw', path: 'a1/x.md' }])
    bridge.setUnsavedFiles(null as never)
    expect(ipcRenderer.send.mock.calls).toEqual([
      ['unsaved-files', [{ courseId: 'me__hw', path: 'a1/x.md' }]],
      ['unsaved-files', []]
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

  it('importFiles：用 webUtils 取本地路径，走专用通道交给主进程，没有路径的不交', async () => {
    const { bridge, ipcRenderer } = await loadPreload()
    ipcRenderer.invoke.mockResolvedValue({ ok: true, value: { items: [], skipped: [] } })
    const files = [{ path: '/Users/me/Desktop/答案.md' }, { name: 'image.png' }, { path: '/Users/me/资料' }] as unknown as File[]
    expect(await bridge.importFiles('c1', 'assignment-01/data', files, 'assignment-01')).toEqual({ ok: true, value: { items: [], skipped: [] } })
    expect(ipcRenderer.invoke.mock.calls).toEqual([['import-files', 'c1', 'assignment-01/data', ['/Users/me/Desktop/答案.md', '/Users/me/资料'], 'assignment-01']])
  })
})
