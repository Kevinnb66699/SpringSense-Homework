// 第一次打开时的引导放过没有（main/core/guide.ts）：记在 config.json 的 guideTourSeen（可以没有：老用户第一次用这个版本时也放一次），
// 重启后还记着、不认识的字段照样留着；SPRINGSENSE_NO_TOUR=1 时不自动放（E2E 默认），但放过没有照样记
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGuideApi } from '../src/main/api/guide'
import { ConfigStore } from '../src/main/core/config'
import { guideState, markTourSeen } from '../src/main/core/guide'
import { makeTempDir, removeDir, testContext } from './helpers/fixtures'

describe('引导放过没有', () => {
  let root: string
  beforeEach(() => {
    root = makeTempDir('guide-')
  })
  afterEach(() => removeDir(root))

  const configFile = (): string => join(root, 'userData', 'config.json')
  const onDisk = (): Record<string, unknown> => JSON.parse(readFileSync(configFile(), 'utf8'))

  it('新用户、老用户（配置里没有这一项）：还没放过，要自动放', () => {
    const ctx = testContext(root)
    expect(guideState(ctx)).toEqual({ tourSeen: false, autoTour: true })
    expect(ctx.config.get().guideTourSeen).toBeUndefined()
  })

  it('放过了：写进 config.json，重新读配置（重启应用）还记着，不再自动放；再记一次不重写', () => {
    const ctx = testContext(root)
    expect(markTourSeen(ctx)).toEqual({ tourSeen: true, autoTour: false })
    expect(onDisk().guideTourSeen).toBe(true)
    const reloaded = new ConfigStore(configFile())
    expect(reloaded.get().guideTourSeen).toBe(true)
    const before = readFileSync(configFile(), 'utf8')
    writeFileSync(configFile(), before.replace('"guideTourSeen": true', '"guideTourSeen": true, "fromLater": 1'))
    const again = testContext(root)
    expect(markTourSeen(again)).toEqual({ tourSeen: true, autoTour: false })
    // 已经记过了：没有重写文件（以后的版本写的字段原样在）
    expect(onDisk().fromLater).toBe(1)
  })

  it('旧版本写的配置里不认识的字段照样留着（热更新退回旧版本再回来）', () => {
    const ctx = testContext(root)
    ctx.config.update((c) => {
      ;(c as unknown as Record<string, unknown>).somethingNew = { a: 1 }
    })
    markTourSeen(ctx)
    expect(onDisk()).toMatchObject({ somethingNew: { a: 1 }, guideTourSeen: true })
  })

  it('不自动放（noAutoTour）：autoTour 一直是 false，放过没有照样记', () => {
    const ctx = testContext(root)
    expect(guideState(ctx, { noAutoTour: true })).toEqual({ tourSeen: false, autoTour: false })
    expect(markTourSeen(ctx, { noAutoTour: true })).toEqual({ tourSeen: true, autoTour: false })
  })

  it('接口按 SPRINGSENSE_NO_TOUR 决定要不要自动放', async () => {
    const ctx = testContext(root)
    const api = createGuideApi(ctx)
    const saved = process.env.SPRINGSENSE_NO_TOUR
    try {
      process.env.SPRINGSENSE_NO_TOUR = '1'
      expect(await api.state()).toEqual({ tourSeen: false, autoTour: false })
      process.env.SPRINGSENSE_NO_TOUR = ''
      expect(await api.state()).toEqual({ tourSeen: false, autoTour: true })
      expect(await api.markTourSeen()).toEqual({ tourSeen: true, autoTour: false })
      expect(await api.state()).toEqual({ tourSeen: true, autoTour: false })
    } finally {
      if (saved === undefined) delete process.env.SPRINGSENSE_NO_TOUR
      else process.env.SPRINGSENSE_NO_TOUR = saved
    }
  })
})
