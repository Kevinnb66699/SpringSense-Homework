import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { wallpaperEngine } from '../scripts/wallpaper-engine.mjs'
import { isWallpaperBlobNavigation } from '../src/main/wallpaper/navigation'
import { WALLPAPER_PLAYER_PATH } from '../src/shared/wallpaper'

const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const player = `sswallpaper://${id}/${WALLPAPER_PLAYER_PATH}/index.html`

describe('isolated wallpaper player', () => {
  it('only allows blob navigation within the matching player origin', () => {
    expect(isWallpaperBlobNavigation(`blob:sswallpaper://${id}/test`, player)).toBe(true)
    expect(isWallpaperBlobNavigation(`blob:sswallpaper://${other}/test`, player)).toBe(false)
    expect(isWallpaperBlobNavigation(`blob:sswallpaper://${id}/test`, `sswallpaper://${id}/index.html`)).toBe(false)
    expect(isWallpaperBlobNavigation(`blob:sswallpaper://${id}/test`, 'file:///app/index.html')).toBe(false)
    expect(isWallpaperBlobNavigation('blob:https://example.com/test', player)).toBe(false)
    expect(isWallpaperBlobNavigation('blob:sswallpaper://[/test', player)).toBe(false)
  })

  it('keeps opaque frame protection outside the isolated protocol and injects the bridge for local HTML', () => {
    const source = 'function strict(cfg){return cfg.webSandbox!=="legacy"} function same(url){return new URL(url,location.href).origin===location.origin}'
    const adapted = wallpaperEngine(source)
    for (const protocol of ['https:', 'sswallpaper:']) {
      const context = vm.createContext({ location: { protocol, href: 'https://example.com', origin: 'https://example.com' }, URL })
      vm.runInContext(adapted, context)
      expect(vm.runInContext('strict({})', context)).toBe(protocol !== 'sswallpaper:')
      expect(vm.runInContext('same("https://example.com/index.html")', context)).toBe(protocol !== 'sswallpaper:')
    }
    // Check the actual pinned dependency too, so upgrades fail visibly.
    const actual = readFileSync(join(__dirname, '../node_modules/webwallgl/webwallgl.global.min.js'), 'utf8')
    expect(wallpaperEngine(actual)).toContain('location.protocol !== "sswallpaper:"')
    expect(() => wallpaperEngine('different engine')).toThrow('needs review')
  })
})
