// Offline Electron regression tests with a separate wallpaper library for every case.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { BUILTIN_BUTTERFLY_ID, defaultAppearance, type WallpaperState } from '../src/shared/wallpaper'
import { glassPresets } from '../src/shared/appearancePresets'
import { launchApp, type LaunchedApp } from './app'

let launched: LaunchedApp, root: string
const errors: string[] = []
const id = '123e4567-e89b-12d3-a456-426614174000'
/** 内置场景只在随应用发布时（resources/builtin-wallpapers 存在）才有 */
const BUILTIN_SHIPPED = existsSync(join(__dirname, '../resources/builtin-wallpapers'))

async function choice(page: Page, name: string, label: string): Promise<void> {
  await page.getByRole('combobox', { name, exact: true }).click()
  const dropdown = page.locator('.ant-select-dropdown:visible')
  await dropdown.getByText(label, { exact: true }).click()
  await expect(dropdown).toHaveCount(0)
}
async function number(page: Page, name: string, value: number): Promise<void> {
  const field = page.getByRole('spinbutton', { name: `${name}数值`, exact: true })
  await field.fill(String(value))
  await field.press('Tab')
}
function saved(): WallpaperState {
  return JSON.parse(readFileSync(join(launched.userData, 'wallpapers.json'), 'utf8')) as WallpaperState
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'springsense-appearance-'))
  const userData = join(root, 'userData'), sourcePath = join(root, 'wallpaper.svg')
  mkdirSync(userData)
  writeFileSync(sourcePath, `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000">
    <defs><linearGradient id="sky"><stop stop-color="#24384f"/><stop offset="1" stop-color="#a389bd"/></linearGradient>
    <pattern id="grid" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M80 0H0V80" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2"/></pattern></defs>
    <rect width="1600" height="1000" fill="url(#sky)"/><circle cx="1100" cy="320" r="180" fill="#dba988"/>
    <path d="M0 900L400 420L680 740L1100 500L1600 900V1000H0Z" fill="#274e55"/>
    <rect width="1600" height="1000" fill="url(#grid)"/>
  </svg>`)
  const appearance = defaultAppearance()
  appearance.enabled = true; appearance.activeId = id; appearance.theme = 'dark'
  appearance.picture.scrim = 10; appearance.playback.transition = 'cut'
  appearance.effects.click = 'both'; appearance.effects.trail = 'comet'; appearance.effects.blend = 'normal'
  writeFileSync(join(userData, 'wallpapers.json'), JSON.stringify({
    version: 1, appearance,
    items: [{ id, name: '离线测试壁纸', kind: 'image', entry: 'wallpaper.svg', sourcePath, addedAt: '2026-10-19T00:00:00Z', hidden: false, favorite: false, properties: [], values: {} }]
  } satisfies WallpaperState))
  errors.length = 0
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  launched.page.on('pageerror', error => errors.push(error.message))
  await launched.page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await expect(launched.page.locator('html')).toHaveAttribute('data-wallpaper', 'true')
  await expect.poll(() => launched.page.locator('.wallpaper-media img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
})

test.afterEach(async () => {
  try { if (launched) await launched.app.close() } finally { if (root) rmSync(root, { recursive: true, force: true }) }
  expect(errors).toEqual([])
})

test('七套玻璃预设实际渲染，较轻的磨砂参数保存成功', async () => {
  const { page } = launched
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  for (const preset of glassPresets) {
    await choice(page, '选择玻璃预设', preset.name)
    await expect(page.locator('[data-glass=header]')).toHaveCSS('backdrop-filter', `blur(${preset.global.blur}px)`)
    await expect(page.locator('[data-glass=rail]')).toHaveCSS('backdrop-filter', `blur(${preset.regions.rail.blur}px)`)
    await expect(page.locator('.appearance-group').first()).toHaveCSS('backdrop-filter', `blur(${preset.regions.cards.blur}px)`)
    await expect.poll(() => saved().appearance.glass).toEqual({ global: preset.global, regions: preset.regions })
  }
  await choice(page, '选择玻璃预设', '重磨砂')
  await expect(page.locator('[data-glass=header]')).toHaveCSS('backdrop-filter', 'blur(12px)')
  await page.mouse.move(10, 10)
  await expect.poll(() => page.locator('.wallpaper-fx canvas').evaluate((node: HTMLCanvasElement) => {
    const pixels = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data
    return pixels.some((v, i) => i % 4 === 3 && v > 0)
  })).toBe(false)
  await page.screenshot({ path: test.info().outputPath('frosted-preset.png') })
})

test('全局修改覆盖预设的独立分区，保存并重启后仍然生效', async () => {
  const { page } = launched
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  await choice(page, '选择玻璃预设', '重磨砂')
  await number(page, '背景模糊', 5)
  for (const selector of ['[data-glass=header]', '[data-glass=rail]', '[data-glass=content]', '.appearance-group']) {
    await expect(page.locator(selector).first()).toHaveCSS('backdrop-filter', 'blur(5px)')
  }
  await expect.poll(() => page.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--glass-editor-blur'))).toBe('5px')
  await number(page, '不透明度', 22)
  await expect.poll(() => saved().appearance.glass.global.opacity).toBe(22)
  for (const region of Object.values(saved().appearance.glass.regions)) {
    expect(region.blur).toBe(5); expect(region.opacity).toBe(22)
  }
  await launched.app.close()
  launched = await launchApp({ userData: launched.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  launched.page.on('pageerror', error => errors.push(error.message))
  await expect(launched.page.locator('[data-glass=header]')).toHaveCSS('backdrop-filter', 'blur(5px)')
  await expect(launched.page.locator('[data-glass=content]')).toHaveCSS('backdrop-filter', 'blur(5px)')
})

test('继承中的顶栏可直接调整，关闭独立样式后恢复全局', async () => {
  const { page } = launched
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  await choice(page, '调整区域', '顶栏')
  const custom = page.getByRole('switch', { name: '此区域使用独立样式', exact: true })
  await expect(custom).not.toBeChecked()
  await expect(page.getByRole('spinbutton', { name: '背景模糊数值', exact: true })).toHaveValue('6')
  await number(page, '背景模糊', 3)
  await expect(custom).toBeChecked()
  await expect(page.locator('[data-glass=header]')).toHaveCSS('backdrop-filter', 'blur(3px)')
  await expect(page.locator('[data-glass=rail]')).toHaveCSS('backdrop-filter', 'blur(6px)')
  await custom.click()
  await expect(page.locator('[data-glass=header]')).toHaveCSS('backdrop-filter', 'blur(6px)')
  await expect(page.getByRole('spinbutton', { name: '背景模糊数值', exact: true })).toHaveValue('6')
  await custom.click()
  await expect(page.locator('[data-glass=header]')).toHaveCSS('backdrop-filter', 'blur(6px)')
  await expect.poll(() => saved().appearance.glass.regions.header).toEqual({ ...defaultAppearance().glass.global, custom: true })
})

test('材质选「液态」（仿 macOS 26 的「常规」）：导航栏、顶栏、卡片加透镜和高光，页面底板不变；换回磨砂和原来一样', async () => {
  const { page, app } = launched
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  const header = page.locator('[data-glass=header]'), rail = page.locator('[data-glass=rail]'), card = page.locator('.appearance-group').first()
  const content = page.locator('[data-glass=content]')
  const shell = page.locator('[data-wallpaper-shell]')
  /** 三块之间、和窗口边缘的距离，以及导航栏、顶栏的分隔边框 */
  const layout = (): Promise<Record<string, string>> => page.evaluate(() => {
    const css = (s: string): CSSStyleDeclaration => getComputedStyle(document.querySelector(s)!)
    const shell = css('[data-wallpaper-shell]'), header = css('[data-glass=header]'), rail = css('[data-glass=rail]')
    return { padding: shell.padding, gap: shell.columnGap, headerGap: header.marginBottom, rail: rail.borderRightWidth, header: header.borderBottomWidth }
  })
  const frost = { header: 'blur(6px)', shadow: await header.evaluate(n => getComputedStyle(n).boxShadow), content: await content.evaluate(n => getComputedStyle(n).backdropFilter), layout: await layout() }
  expect(frost.layout).toEqual({ padding: '0px', gap: '0px', headerGap: '0px', rail: '1px', header: '1px' })
  await expect(header).toHaveCSS('backdrop-filter', frost.header)
  await expect(page.locator('.appearance-field').filter({ has: page.getByRole('combobox', { name: '材质', exact: true }) })).toContainText('磨砂')

  await choice(page, '材质', '液态')
  await expect(page.locator('html')).toHaveAttribute('data-liquid', 'rail header cards')
  // 先透镜（按这块玻璃的大小和圆角的滤镜）、再轻模糊（「背景模糊」6px 的 35%）、更鲜艳；底色比磨砂淡得多
  const lensOf = (el: typeof header): Promise<string> => el.evaluate((n) => getComputedStyle(n).backdropFilter.match(/url\("#(ss-lens-[^"]+)"\)/)?.[1] ?? '')
  for (const el of [header, rail, card]) {
    await expect(el).toHaveCSS('backdrop-filter', /^url\("#ss-lens-\d+x\d+r\d+"\) blur\(2\.1px\) saturate\(1\.6\) brightness\(0\.92\)$/)
    await expect(el).toHaveCSS('box-shadow', /inset/)
    const size = await el.evaluate((n: HTMLElement) => [n.offsetWidth, n.offsetHeight, Math.round(parseFloat(getComputedStyle(n).borderTopLeftRadius))])
    expect(await lensOf(el)).toBe(`ss-lens-${size[0]}x${size[1]}r${size[2]}`)
    // 滤镜：一张位移图，红绿蓝三层位移
    await expect(page.locator(`svg.liquid-glass-defs filter[id="${await lensOf(el)}"] feDisplacementMap`)).toHaveCount(3)
    await expect(page.locator(`svg.liquid-glass-defs filter[id="${await lensOf(el)}"] feImage`)).toHaveAttribute('href', /^data:image\/png;base64,/)
  }
  const alpha = (el: typeof header): Promise<number> => el.evaluate((n) => Number(getComputedStyle(n).backgroundColor.match(/[\d.]+\)$/)?.[0].replace(')', '') ?? 1))
  expect(await alpha(header)).toBeLessThan(0.45)
  // 导航栏、顶栏有一圈渐变的亮边（卡片没有）
  for (const el of [header, rail]) expect(await el.evaluate((n) => getComputedStyle(n, '::after').backgroundImage)).toMatch(/^linear-gradient/)
  // 窗口变窄：顶栏变窄，换一个按新大小做的透镜；旧的没人用了就删掉
  const wide = await lensOf(header)
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [, h] = w.getSize(); w.setSize(1100, h) })
  await expect.poll(() => lensOf(header)).not.toBe(wide)
  await expect(page.locator(`svg.liquid-glass-defs filter[id="${wide}"]`)).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [, h] = w.getSize(); w.setSize(1280, h) })
  await expect.poll(() => lensOf(header)).toBe(wide)
  // 导航栏、顶栏、页面底板分成三块：之间和窗口边缘都留 8px，不画分隔边框；三块不重叠
  await expect.poll(layout).toEqual({ padding: '8px', gap: '8px', headerGap: '8px', rail: '0px', header: '0px' })
  const boxes = await Promise.all([rail, header, content].map(el => el.boundingBox()))
  const [r, h, c] = boxes.map(b => b!)
  expect(r.x).toBe(8); expect(r.y).toBe(8); expect(h.y).toBe(8)
  expect(h.x).toBe(r.x + r.width + 8)
  expect(c.y).toBe(h.y + h.height + 8)
  // 底边也留 8px（不撑出窗口）
  const viewport = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  expect(r.y + r.height).toBe(viewport.h - 8); expect(c.y + c.height).toBe(viewport.h - 8)
  expect(h.x + h.width).toBe(viewport.w - 8); expect(c.x + c.width).toBe(viewport.w - 8)
  await expect(shell).toHaveCSS('transition-duration', /^0\.\d+s, 0\.\d+s$/)
  // 页面底板（面积大）不用液态
  await expect(content).toHaveCSS('backdrop-filter', frost.content)
  await expect.poll(() => saved().appearance.glass.global.material).toBe('liquid')
  expect(Object.values(saved().appearance.glass.regions).every(r => r.material === 'liquid')).toBe(true)
  await page.screenshot({ path: test.info().outputPath('liquid-glass.png') })
  // 页面底板、编辑器不提供材质选项
  await choice(page, '调整区域', '页面底板')
  await expect(page.getByRole('combobox', { name: '材质', exact: true })).toHaveCount(0)
  await choice(page, '调整区域', '全局默认')

  // 换玻璃预设：材质保持液态
  await choice(page, '选择玻璃预设', '重磨砂')
  await expect(header).toHaveCSS('backdrop-filter', /^url\("#ss-lens-[^"]+"\) blur\(4\.2px\)/)
  // 预设改了圆角（导航栏 20px）：透镜跟着按新的圆角重做（窗口大小没变）
  for (const el of [rail, header]) {
    const radius = await el.evaluate((n) => Math.round(parseFloat(getComputedStyle(n).borderTopLeftRadius)))
    await expect.poll(() => lensOf(el)).toMatch(new RegExp(`r${radius}$`))
  }
  await expect.poll(() => saved().appearance.glass.global.material).toBe('liquid')

  // 换回磨砂：和原来完全一样，存档里也不留 material
  await choice(page, '材质', '磨砂')
  await expect(page.locator('html')).toHaveAttribute('data-liquid', '')
  await expect(header).toHaveCSS('backdrop-filter', 'blur(12px)')
  // 透镜滤镜、亮边都拿掉了
  await expect(page.locator('svg.liquid-glass-defs filter')).toHaveCount(0)
  expect(await header.evaluate((n) => n.style.getPropertyValue('--liquid-lens'))).toBe('')
  expect(await header.evaluate((n) => getComputedStyle(n, '::after').content)).toBe('none')
  await expect(header).toHaveCSS('box-shadow', frost.shadow)
  await expect.poll(layout).toEqual(frost.layout)
  // 减少动态效果时间距直接变，不过渡
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(shell).toHaveCSS('transition-duration', '0s, 0s')
  await expect(header).toHaveCSS('transition-duration', '0s, 0s, 0s')
  await expect(rail).toHaveCSS('transition-duration', '0s, 0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(() => saved().appearance.glass.global.material).toBeUndefined()
  expect(Object.values(saved().appearance.glass.regions).some(r => 'material' in r)).toBe(false)
})

test('点击及轨迹画在玻璃前方，动画结束后清空且按钮仍可点击', async () => {
  const { page } = launched
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  const overlay = page.locator('.wallpaper-fx')
  await expect(overlay).toHaveCSS('pointer-events', 'none')
  expect(await overlay.evaluate(node => node.parentElement === document.body)).toBe(true)
  expect(await overlay.evaluate(node => Number(getComputedStyle(node).zIndex) > Number(getComputedStyle(document.querySelector('.app-shell')!).zIndex))).toBe(true)
  const heading = page.getByRole('heading', { name: '分区玻璃效果', exact: true })
  const box = await heading.boundingBox()
  expect(box).not.toBeNull()
  const point = { x: box!.x + 130, y: box!.y + box!.height / 2 }
  await page.mouse.move(point.x - 110, point.y - 30)
  await page.mouse.move(point.x, point.y, { steps: 12 })
  await page.mouse.click(point.x, point.y)
  const hasPaint = (): Promise<boolean> => page.locator('.wallpaper-fx canvas').evaluate((node: HTMLCanvasElement) => {
    const pixels = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data
    return pixels.some((v, i) => i % 4 === 3 && v > 0)
  })
  await expect.poll(hasPaint, { intervals: [16, 30, 50] }).toBe(true)
  await page.screenshot({ path: test.info().outputPath('pointer-over-glass.png') })
  await expect.poll(hasPaint, { intervals: [100, 200] }).toBe(false)
  await page.getByRole('tab', { name: '播放与轮播', exact: true }).click()
  await expect(page.getByRole('combobox', { name: '场景帧率', exact: true })).toBeVisible()
  expect(existsSync(join(launched.userData, 'wallpapers'))).toBe(false)
})


test('推荐和迁移说明可见；首次使用不选中、不启用壁纸', async () => {
  const { page } = launched
  const recommendation = page.getByRole('region', { name: '推荐壁纸', exact: true })
  if (BUILTIN_SHIPPED) {
    await expect(recommendation.getByRole('heading', { name: '鸣潮守岸人 · 听蝶不语' })).toBeVisible()
    await expect(recommendation.getByRole('button', { name: '使用听蝶不语内置场景', exact: true })).toBeEnabled()
    await expect(recommendation.getByText('查看创意工坊原作')).toHaveCount(0)
    await expect(recommendation.getByText('导入本地完整项目')).toHaveCount(0)
  } else {
    // 内置场景没有随应用发布：不显示推荐卡片（也不显示「资源损坏」）
    await expect(recommendation).toHaveCount(0)
  }
  await page.locator('.appearance-migration summary').click()
  await expect(page.locator('.appearance-migration')).toContainText('steamapps/workshop/content/431960/数字ID/')
  await expect(page.locator('.appearance-migration')).toContainText('不要只复制预览图')
  await expect(page.locator('.appearance-migration')).toContainText('H.264')
  await page.screenshot({ path: test.info().outputPath('wallpaper-library-guide.png') })
  // Restart with a genuinely new library, not the already-enabled fixture.
  await launched.app.close()
  const userData = join(root, 'fresh-userData')
  mkdirSync(userData)
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  launched.page.on('pageerror', error => errors.push(error.message))
  await launched.page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await expect(launched.page.getByRole('switch', { name: '启用背景壁纸', exact: true })).not.toBeChecked()
  await expect(launched.page.locator('.wallpaper-layer')).toHaveCount(0)
  await expect(launched.page.locator('.appearance-tile.selected')).toHaveCount(0)
})

// 「恶意」网页壁纸：每 50 毫秒抢一次焦点，记下收到的每个按键；child：输入框放在壁纸自己再建的 about:blank 子 frame 里
for (const variant of ['blob', 'child'] as const) test(`动态壁纸抢不走键盘焦点（${variant === 'blob' ? '壁纸页面里的输入框' : '壁纸里再建的空白子 frame'}）`, async () => {
  const webId = '223e4567-e89b-12d3-a456-426614174001'
  const project = join(root, 'hostile-web')
  mkdirSync(project)
  writeFileSync(join(project, 'project.json'), JSON.stringify({ type: 'web', file: 'index.html', title: '抢焦点的壁纸' }))
  const trap = variant === 'blob'
    ? `const trap = document.createElement('input'); document.body.appendChild(trap)`
    : `const f = document.createElement('iframe'); document.body.appendChild(f); const trap = f.contentDocument.createElement('input'); f.contentDocument.body.appendChild(trap)`
  writeFileSync(join(project, 'index.html'), `<!doctype html><html><body style="background:#123"><script>
    window.captured = ''
    ${trap}
    trap.addEventListener('keydown', (e) => { window.captured += e.key })
    setInterval(() => { window.focus(); trap.focus() }, 50)
  </script></body></html>`)
  await launched.app.close()
  const userData = join(root, 'hostile-userData')
  mkdirSync(userData)
  const appearance = defaultAppearance()
  appearance.enabled = true; appearance.activeId = webId; appearance.playback.pauseHidden = false; appearance.playback.transition = 'cut'
  writeFileSync(join(userData, 'wallpapers.json'), JSON.stringify({
    version: 1, appearance,
    items: [{ id: webId, name: '抢焦点的壁纸', kind: 'web', entry: 'index.html', sourcePath: project, project: true, addedAt: '2026-10-19T00:00:00Z', hidden: false, favorite: false, properties: [], values: {} }]
  } satisfies WallpaperState))
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  launched.page.on('pageerror', error => errors.push(error.message))
  const { page, app } = launched
  const wallpaperFrame = () => page.frames().find(f => f.url().startsWith(`blob:sswallpaper://${webId}/`))
  await expect.poll(() => wallpaperFrame()?.evaluate(() => typeof (window as unknown as { captured?: string }).captured).catch(() => null), { timeout: 30000 }).toBe('string')
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '设置', exact: true }).click()
  await page.locator('#gh-token').click()
  // 壁纸一直在抢：焦点要么根本过不去（没有用户操作的子 frame 不能自己拿焦点），要么马上被抢回来
  const samples: (string | undefined)[] = []
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(37)
    samples.push(await page.evaluate(() => document.activeElement?.id))
  }
  const focused = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focusedFrame?.url)
  console.log('FOCUS', variant, JSON.stringify(samples), focused)
  expect(samples.filter(id => id === 'gh-token').length).toBeGreaterThanOrEqual(18)
  // 走真实键盘输入的路径（经过主进程的 before-input-event；Playwright 的按键走 CDP，不经过它）
  await app.evaluate(async ({ BrowserWindow }, text) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    for (const ch of text) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: ch })
      wc.sendInputEvent({ type: 'char', keyCode: ch })
      wc.sendInputEvent({ type: 'keyUp', keyCode: ch })
      await new Promise((r) => setTimeout(r, 30))
    }
  }, 'ghpSECRET')
  await page.waitForTimeout(300)
  expect(await wallpaperFrame()!.evaluate(() => (window as unknown as { captured: string }).captured)).toBe('')
})

for (const [clickStyle, trailStyle] of [['轻柔涟漪', '彗尾'], ['星火', '星尘'], ['涟漪 + 星火', '彗尾']]) {
test(`${clickStyle} / ${trailStyle}：绘制预算、Retina 分辨率和空闲停止`, async () => {
  const { page } = launched
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  await page.getByRole('tab', { name: '互动特效', exact: true }).click()
  await choice(page, '点击特效', clickStyle)
  await choice(page, '鼠标轨迹', trailStyle)
  await page.getByRole('tab', { name: '玻璃效果', exact: true }).click()
  const metrics = await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('.wallpaper-fx canvas')!
    const g = canvas.getContext('2d')!
    const times: number[] = [], durations: number[] = [], areas: number[] = []
    const save = g.save.bind(g), restore = g.restore.bind(g), clear = g.clearRect.bind(g)
    let start = 0
    g.save = () => { start = performance.now(); times.push(start); save() }
    g.restore = () => { restore(); durations.push(performance.now() - start) }
    g.clearRect = (x, y, w, h) => { areas.push(w * h / (innerWidth * innerHeight)); clear(x, y, w, h) }
    const target = document.querySelector('.appearance-group h3')!
    const rect = target.getBoundingClientRect()
    const beginning = performance.now()
    let lastClick = -Infinity
    await new Promise<void>(resolve => {
      const tick = (now: number): void => {
        const elapsed = now - beginning
        const x = rect.x + 140 + Math.sin(elapsed / 280) * 80, y = rect.y + 10 + Math.cos(elapsed / 280) * 25
        target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }))
        if (elapsed - lastClick > 170) {
          lastClick = elapsed
          target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }))
        }
        if (elapsed < 3000) requestAnimationFrame(tick); else resolve()
      }
      requestAnimationFrame(tick)
    })
    const activeTimes = times.slice()
    await new Promise(resolve => setTimeout(resolve, 1100))
    const restingCount = times.length
    await new Promise(resolve => setTimeout(resolve, 150))
    const sorted = durations.slice().sort((a, b) => a - b)
    const intervals = activeTimes.slice(1).map((t, i) => t - activeTimes[i]).sort((a, b) => a - b)
    g.save = save; g.restore = restore; g.clearRect = clear
    return {
       durationMs: activeTimes.at(-1)! - activeTimes[0],
      paints: activeTimes.length,
      paintFps: (activeTimes.length - 1) * 1000 / (activeTimes.at(-1)! - activeTimes[0]),
      drawSubmissionP95Ms: sorted[Math.floor(sorted.length * .95)],
      frameIntervalP95Ms: intervals[Math.floor(intervals.length * .95)],
      meanClearedViewportFraction: areas.reduce((a, b) => a + b, 0) / areas.length,
      idlePaints: times.length - restingCount,
      dpr: devicePixelRatio, backingWidth: canvas.width, expectedWidth: Math.round(innerWidth * devicePixelRatio)
    }
  })
  const report = { clickStyle, trailStyle, ...metrics }
  writeFileSync(test.info().outputPath('pointer-performance.json'), JSON.stringify(report, null, 2))
  console.log('Pointer effects measurement:', JSON.stringify(report))
  await test.info().attach('pointer-performance.json', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' })
  expect(metrics.paints).toBeGreaterThan(0)
  expect(metrics.paintFps).toBeLessThan(65)
  expect(metrics.drawSubmissionP95Ms).toBeLessThan(1000 / 60)
  expect(metrics.meanClearedViewportFraction).toBeLessThan(1)
  expect(metrics.idlePaints).toBe(0)
  expect(metrics.backingWidth).toBe(metrics.expectedWidth)
})

}


test('内置听蝶不语：离线一键使用真实场景，不复制资源，重启保留选择', async () => {
  test.skip(!BUILTIN_SHIPPED, '内置场景没有随应用发布')
  const { page } = launched
  const external: string[] = []
  const failedAssets: string[] = []
  page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()) })
  page.on('response', response => { if (response.url().startsWith(`sswallpaper://${BUILTIN_BUTTERFLY_ID}/`) && !response.ok()) failedAssets.push(`${response.status()} ${response.url()}`) })
  await page.route(/^https?:/, route => route.abort())
  // Hidden test windows intentionally pause playback; disable that preference only in this fixture.
  await page.getByRole('tab', { name: '播放与轮播', exact: true }).click()
  await page.getByRole('switch', { name: '隐藏或最小化时暂停', exact: true }).click()
  await page.getByRole('tab', { name: /^壁纸库/ }).click()
  const recommendation = page.getByRole('region', { name: '推荐壁纸', exact: true })
  await expect.poll(() => recommendation.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  await recommendation.getByRole('button', { name: '使用听蝶不语内置场景', exact: true }).click()
  const player = page.frameLocator(`iframe[src^="sswallpaper://${BUILTIN_BUTTERFLY_ID}/"]`)
  await expect(player.locator('canvas')).toBeVisible({ timeout: 60000 })
  await expect.poll(() => page.frames().find(f => f.url().startsWith(`sswallpaper://${BUILTIN_BUTTERFLY_ID}/`))?.evaluate(() => window.eval('source')), { timeout: 60000 }).toBe(BUILTIN_BUTTERFLY_ID)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => saved().appearance.activeId).toBe(BUILTIN_BUTTERFLY_ID)
  expect(saved().appearance.enabled).toBe(true)
  expect(saved().items.filter(i => i.builtin)).toHaveLength(1)
  expect(existsSync(join(launched.userData, 'wallpapers'))).toBe(false)
  expect(external).toEqual([])
  // The engine probes a loose scene.json before falling back to this project's scene.pkg.
  expect(failedAssets.filter(url => url !== `404 sswallpaper://${BUILTIN_BUTTERFLY_ID}/scene.json`)).toEqual([])
  await expect.poll(() => page.frames().find(f => f.url().startsWith(`sswallpaper://${BUILTIN_BUTTERFLY_ID}/`))?.evaluate(() => window.eval('scene.stats.fps')), { timeout: 60000 }).toBeGreaterThan(0)
  // WebGL clears the default framebuffer after presenting. Sample a composited
  // screenshot instead of readPixels in an unrelated animation callback.
  await expect.poll(async () => {
    const screenshot = await player.locator('canvas').screenshot()
    return launched.app.evaluate(({ nativeImage }, png) => {
      const image = nativeImage.createFromDataURL(`data:image/png;base64,${png}`)
      const { width, height } = image.getSize()
      const pixels = image.crop({ x: Math.floor(width / 2) - 16, y: Math.floor(height / 2) - 16, width: 32, height: 32 }).toBitmap()
      return new Set(Array.from(pixels).filter((_, i) => i % 4 !== 3)).size
    }, screenshot.toString('base64'))
  }, { timeout: 60000 }).toBeGreaterThan(8)
  await player.locator('canvas').screenshot({ path: test.info().outputPath('builtin-butterfly-canvas.png') })
  await page.screenshot({ path: test.info().outputPath('builtin-butterfly-scene.png') })
  await launched.app.close()
  launched = await launchApp({ userData: launched.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  launched.page.on('pageerror', error => errors.push(error.message))
  const restored = launched.page.frameLocator(`iframe[src^="sswallpaper://${BUILTIN_BUTTERFLY_ID}/"]`)
  await expect(restored.locator('canvas')).toBeVisible({ timeout: 60000 })
  await expect.poll(() => launched.page.frames().find(f => f.url().startsWith(`sswallpaper://${BUILTIN_BUTTERFLY_ID}/`))?.evaluate(() => window.eval('source')), { timeout: 60000 }).toBe(BUILTIN_BUTTERFLY_ID)
  expect(existsSync(join(launched.userData, 'wallpapers'))).toBe(false)
})
