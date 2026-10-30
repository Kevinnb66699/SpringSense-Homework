// 运行时 Dock 图标：带了 dock-icon.png 才换，没带（现在）什么都不做
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTempDir, removeDir } from './helpers/fixtures'

const setIcon = vi.fn()
const createFromPath = vi.fn((_path: string): { isEmpty(): boolean } => ({ isEmpty: () => false }))
vi.mock('electron', () => ({ app: { dock: { setIcon: (img: unknown) => setIcon(img) } }, nativeImage: { createFromPath: (p: string) => createFromPath(p) } }))

let dir: string
beforeEach(() => {
  dir = makeTempDir('dock-icon-')
  setIcon.mockClear()
  createFromPath.mockClear()
})
afterEach(() => removeDir(dir))

describe('applyDockIcon', () => {
  it.runIf(process.platform === 'darwin')('没有图标文件：不换', async () => {
    const { applyDockIcon } = await import('../src/main/dockIcon')
    expect(applyDockIcon(dir)).toBe(false)
    expect(createFromPath).not.toHaveBeenCalled()
    expect(setIcon).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'darwin')('有 dock-icon.png：设成 Dock 图标', async () => {
    const { applyDockIcon, DOCK_ICON } = await import('../src/main/dockIcon')
    writeFileSync(join(dir, DOCK_ICON), 'png')
    expect(applyDockIcon(dir)).toBe(true)
    expect(createFromPath).toHaveBeenCalledWith(join(dir, DOCK_ICON))
    expect(setIcon).toHaveBeenCalledTimes(1)
  })

  it.runIf(process.platform === 'darwin')('图片读不出来：不换', async () => {
    const { applyDockIcon, DOCK_ICON } = await import('../src/main/dockIcon')
    writeFileSync(join(dir, DOCK_ICON), 'not a png')
    createFromPath.mockReturnValueOnce({ isEmpty: () => true })
    expect(applyDockIcon(dir)).toBe(false)
    expect(setIcon).not.toHaveBeenCalled()
  })
})
