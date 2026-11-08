// IPC 通道（src/main/ipc.ts）：只接受主页面；拖进来的文件只能走 preload 的专用通道，通用的 'api' 通道没有按路径复制的接口
import { afterEach, describe, expect, it, vi } from 'vitest'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

async function loadIpc(): Promise<{ ipc: typeof import('../src/main/ipc'); handlers: Map<string, Handler> }> {
  vi.resetModules()
  const handlers = new Map<string, Handler>()
  vi.doMock('electron', () => ({ ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } }))
  return { ipc: await import('../src/main/ipc'), handlers }
}

const mainFrame = {}
const fromMain = { sender: { mainFrame }, senderFrame: mainFrame }
const fromSubframe = { sender: { mainFrame }, senderFrame: {} }

afterEach(() => {
  vi.doUnmock('electron')
  vi.restoreAllMocks()
})

describe('IPC 通道', () => {
  it('import-files：把主页面传来的参数交给复制函数，结果包成 { ok, value }；出错时 { ok: false, error }', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ipc, handlers } = await loadIpc()
    const importPaths = vi.fn(async (_c: string, _d: string, paths: string[]) => {
      if (!paths.length) throw new Error('没有文件')
      return { items: [{ path: 'assignment-01/a.md', type: 'file' }], skipped: [] }
    })
    ipc.registerFileImport(importPaths)
    const handle = handlers.get('import-files')!
    // 最后一个参数：作业文件夹（复制进来的记到它的撤销历史里）
    expect(await handle(fromMain, 'c1', 'assignment-01/data', ['/Users/me/a.md'], 'assignment-01')).toEqual({
      ok: true,
      value: { items: [{ path: 'assignment-01/a.md', type: 'file' }], skipped: [] }
    })
    expect(importPaths).toHaveBeenCalledWith('c1', 'assignment-01/data', ['/Users/me/a.md'], 'assignment-01')
    expect(await handle(fromMain, 'c1', 'assignment-01', [], 'assignment-01')).toMatchObject({ ok: false, error: '没有文件' })

    // 壁纸等子 frame、参数不对：不调用
    importPaths.mockClear()
    expect(await handle(fromSubframe, 'c1', 'assignment-01', ['/Users/me/a.md'], 'assignment-01')).toMatchObject({ ok: false, error: '仅允许应用主页面调用接口' })
    for (const args of [[1, 'd', [], 'd'], ['c1', null, [], 'd'], ['c1', 'd', '/etc/passwd', 'd'], ['c1', 'd', [1], 'd'], ['c1', 'd', []], ['c1', 'd', [], 1]])
      expect(await handle(fromMain, ...args)).toMatchObject({ ok: false, error: '无效的调用' })
    expect(importPaths).not.toHaveBeenCalled()
  })

  it("通用的 'api' 通道照常工作，但没有按路径复制的接口", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { ipc, handlers } = await loadIpc()
    const api = { files: { tree: vi.fn(async (id: string) => ({ id })), importData: vi.fn(async () => ({ items: [], skipped: [] })) } }
    ipc.registerApi(api as never)
    const handle = handlers.get('api')!
    expect(await handle(fromMain, 'files.tree', 'c1')).toEqual({ ok: true, value: { id: 'c1' } })
    expect(await handle(fromMain, 'files.importPaths', 'c1', 'assignment-01', ['/Users/me/.ssh/id_ed25519'])).toMatchObject({
      ok: false,
      error: '未知接口 files.importPaths'
    })
    expect(await handle(fromSubframe, 'files.tree', 'c1')).toMatchObject({ ok: false, error: '仅允许应用主页面调用接口' })
    expect(await handle(fromMain, 42)).toMatchObject({ ok: false, error: '无效的调用' })
    expect(api.files.tree).toHaveBeenCalledTimes(1)
  })
})
