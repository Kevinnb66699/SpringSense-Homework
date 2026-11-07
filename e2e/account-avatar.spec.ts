// 导航栏左下角、设置里 GitHub 账号卡片上的 GitHub 头像（github.com/用户名.png）：加载出来淡入图片，加载中、离线（或找不到这个账号）时显示用户名首字母；减少动态效果时不淡入。
// 离线：对 github.com 的请求由 Playwright 拦下（中断或返回一张本地图片），不访问网络；GitHub API 指向不可达的地址。
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, type LaunchedApp } from './app'

const LOGIN = 'e2e-avatar'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

let launched: LaunchedApp

test.beforeAll(async () => {
  const userData = join(mkdtempSync(join(tmpdir(), 'ssh-avatar-')), 'userData')
  mkdirSync(userData, { recursive: true })
  // 已经连接了 Token（测试里明文保存，SPRINGSENSE_PLAIN_SECRETS=1）
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify({ version: 1, github: { tokenEnc: 'plain:' + Buffer.from('ghp_e2e_avatar').toString('base64'), tokenSource: 'manual', login: LOGIN, scopes: ['repo'] } })
  )
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('离线时显示首字母，网络恢复后再试；加载出来之前也显示首字母；头像能加载时显示图片（不能拖走）', async () => {
  const { app, page } = launched
  const account = page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: `GitHub 账号 ${LOGIN}` })
  const requested: string[] = []
  await app.context().route('https://github.com/**', (route) => {
    requested.push(route.request().url())
    return route.abort('internetdisconnected')
  })
  await page.reload()
  await expect(account).toBeVisible()
  await expect(account.locator('img')).toHaveCount(0)
  await expect(account).toContainText('E')
  expect(requested).toContain(`https://github.com/${LOGIN}.png?size=64`)

  // 网络恢复（不刷新页面）：自动再试一次，头像显示出来
  await app.context().unroute('https://github.com/**')
  await app.context().route('https://github.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  const img = account.locator('img')
  await expect(img).toHaveCSS('opacity', '1')

  // 网络很慢：图片加载出来之前，看到的是首字母（图片在上面但不显示）
  await app.context().unroute('https://github.com/**')
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await app.context().route('https://github.com/**', async (route) => {
    await held
    await route.fulfill({ status: 200, contentType: 'image/png', body: PNG })
  })
  // 图片卡着不回来时页面的 load 事件也会等它，只等到页面开始加载
  await page.reload({ waitUntil: 'commit' })
  await expect(img).toHaveAttribute('src', `https://github.com/${LOGIN}.png?size=64`)
  await expect(img).toHaveCSS('opacity', '0')
  await expect(account).toContainText('E')
  release()
  await expect(img).toHaveCSS('opacity', '1')
  await expect(img).toHaveAttribute('draggable', 'false')
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
})

test('设置里的 GitHub 账号卡片也显示头像：离线时是首字母，加载出来淡入；减少动态效果时不淡入', async () => {
  const { app, page } = launched
  await app.context().unroute('https://github.com/**')
  await app.context().route('https://github.com/**', (route) => route.abort('internetdisconnected'))
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '设置', exact: true }).click()
  const name = page.getByText(`已连接 @${LOGIN}`, { exact: true })
  await expect(name).toBeVisible()
  const card = page.locator('div').filter({ has: name }).filter({ has: page.getByRole('button', { name: '断开' }) }).last()
  await expect(card.locator('img')).toHaveCount(0)
  await expect(card).toContainText('E')

  // 网络恢复：卡片上的头像（40px，按 2 倍屏取 80）淡入
  await app.context().unroute('https://github.com/**')
  await app.context().route('https://github.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  const img = card.locator('img')
  await expect(img).toHaveAttribute('src', `https://github.com/${LOGIN}.png?size=80`)
  await expect(img).toHaveCSS('opacity', '1')
  await expect(img).toHaveAttribute('draggable', 'false')
  expect(await img.evaluate((el) => getComputedStyle(el).transitionDuration)).not.toBe('0s')
  const rail = page.getByRole('navigation', { name: '主导航' }).locator('img')

  // 减少动态效果：两处的头像都直接出现
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await img.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s')
    expect(await rail.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})
