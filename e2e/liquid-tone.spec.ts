// 液态玻璃自动变色（issue #43）：玻璃后面和应用的深浅相反时，这块玻璃换另一套样子（底色、字色），字看得清；
// 一样时什么都不变；换回磨砂拿掉。离线：壁纸是本地的一张纯色 SVG
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { defaultAppearance, type WallpaperState } from '../src/shared/wallpaper'
import { launchApp, type LaunchedApp } from './app'

const id = '123e4567-e89b-12d3-a456-426614174000'
let launched: LaunchedApp | null = null
let root = ''

async function open(theme: 'light' | 'dark', fill: string, material: 'liquid' | 'frost' = 'liquid'): Promise<Page> {
  root = mkdtempSync(join(tmpdir(), 'liquid-tone-'))
  const userData = join(root, 'userData'), sourcePath = join(root, 'wall.svg')
  mkdirSync(userData)
  // 纯色加一点网格（不是完全一样的颜色）
  writeFileSync(sourcePath, `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="${fill}"/><path d="M0 500H1600M800 0V1000" stroke="#888" stroke-opacity=".2"/></svg>`)
  const a = defaultAppearance()
  a.enabled = true
  a.activeId = id
  a.theme = theme
  a.picture.scrim = 0
  a.playback.transition = 'cut'
  if (material === 'liquid') a.glass.global = { ...a.glass.global, material: 'liquid' }
  writeFileSync(join(userData, 'wallpapers.json'), JSON.stringify({ version: 1, appearance: a, items: [{ id, name: 'wall', kind: 'image', entry: 'wall.svg', sourcePath, addedAt: '2026-11-10T00:00:00Z', hidden: false, favorite: false, properties: [], values: {} }] } satisfies WallpaperState))
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  await expect(launched.page.locator('html')).toHaveAttribute('data-wallpaper', 'true')
  await expect.poll(() => launched!.page.locator('.wallpaper-media img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  return launched.page
}

test.afterEach(async () => {
  try {
    if (launched) await launched.app.close()
  } finally {
    launched = null
    if (root) rmSync(root, { recursive: true, force: true })
  }
})

/** 一个元素的字色有多亮（0–1） */
const luma = (page: Page, selector: string): Promise<number> =>
  page.evaluate((s) => {
    const m = getComputedStyle(document.querySelector(s)!).color.match(/[\d.]+/g)!.map(Number)
    return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255
  }, selector)
const tone = (page: Page, k: string): Promise<string | null> => page.locator(`[data-glass=${k}]`).getAttribute('data-glass-tone')
const HEADER_TITLE = '[data-glass=header] h1'
const NAV_LABEL = '[data-glass=rail] button:not([aria-current]) span:last-child'

test('浅色主题、深色壁纸：导航栏、顶栏变成深色的样子，字变浅、看得清；换回磨砂拿掉', async () => {
  const page = await open('light', '#0b1020')
  await expect.poll(() => tone(page, 'rail'), { timeout: 15_000 }).toBe('dark')
  await expect.poll(() => tone(page, 'header')).toBe('dark')
  expect(await luma(page, NAV_LABEL)).toBeGreaterThan(0.6)
  expect(await luma(page, HEADER_TITLE)).toBeGreaterThan(0.8)
  // 底色换成深色的那一套
  const bg = await page.locator('[data-glass=rail]').evaluate((n) => getComputedStyle(n).backgroundColor)
  expect(bg).toMatch(/^rgba\(\s*\d{1,2},/)
  // 换深浅时里面的东西淡入；减少动态效果时是 0
  await expect(page.locator('[data-glass=rail] > *').first()).toHaveCSS('animation-name', 'liquid-tone-in')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('[data-glass=rail] > *').first()).toHaveCSS('animation-duration', '0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // 换回磨砂：不再变色
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  await page.getByRole('combobox', { name: '材质', exact: true }).click()
  await page.locator('.ant-select-dropdown:visible').getByText('磨砂', { exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-liquid', '')
  await expect.poll(() => tone(page, 'rail')).toBeNull()
  await expect.poll(() => tone(page, 'header')).toBeNull()
  expect(await luma(page, HEADER_TITLE)).toBeLessThan(0.3)
})

test('深色主题、很亮的壁纸：变成浅色的样子，字变深', async () => {
  const page = await open('dark', '#f6f3ec')
  await expect.poll(() => tone(page, 'header'), { timeout: 15_000 }).toBe('light')
  await expect.poll(() => tone(page, 'rail')).toBe('light')
  expect(await luma(page, HEADER_TITLE)).toBeLessThan(0.3)
  expect(await luma(page, NAV_LABEL)).toBeLessThan(0.45)
})

test('壁纸的深浅和应用一样：什么都不变（不写 data-glass-tone）', async () => {
  const page = await open('light', '#f6f3ec')
  // 量过几次了（每 2 秒一次）
  await page.waitForTimeout(4500)
  expect(await tone(page, 'rail')).toBeNull()
  expect(await tone(page, 'header')).toBeNull()
  expect(await luma(page, HEADER_TITLE)).toBeLessThan(0.3)
  // 鼠标停在导航栏上：底色加深（不透明度变大），移开恢复（issue #43 作者补充的）
  const alpha = (): Promise<number> => page.locator('[data-glass=rail]').evaluate((n) => Number(getComputedStyle(n).backgroundColor.match(/([\d.]+)\)$/)?.[1] ?? 1))
  const before = await alpha()
  const box = (await page.locator('[data-glass=rail]').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 160)
  await expect.poll(alpha).toBeGreaterThan(before + 0.25)
  await page.mouse.move(box.x + box.width + 300, box.y + 300)
  await expect.poll(alpha).toBeCloseTo(before, 2)
})
