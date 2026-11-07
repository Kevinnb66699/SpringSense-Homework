// 「复制」按钮（#30，离线）：设置里 SSH 公钥的「复制」、错误详情里的「复制」真的把文字放进系统剪贴板（以前写剪贴板的权限被拒、却照样显示「已复制」）；
// 写不进去时显示「复制失败」，剪贴板不变；变成「已复制」/「复制失败」时的颜色过渡跟着「减少动态效果」。
// 会动到系统剪贴板：开始前记下原来的内容，结束后放回去（只有这个文件碰系统剪贴板）
import { rmSync } from 'node:fs'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('clipboard-e2e-')
let launched: LaunchedApp
let app: ElectronApplication
let page: Page

const readClip = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
/** 每次点之前先放一个哨兵：剪贴板里原来就有的文字不会让测试碰巧通过 */
const setClip = (text: string): Promise<void> => app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text)

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root)
  await cloneFixtureCourse(ctx, fixture)
  // 课程库没了：刷新时同步失败，有「查看详情」（错误详情弹窗，带 git 原始输出）
  rmSync(fixture.upstreamBare, { recursive: true, force: true })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  app = launched.app
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 记下系统剪贴板原来的内容（结束时放回去）
  await app.evaluate(async ({ clipboard }) => {
    const g = globalThis as Record<string, unknown>
    g.__savedClipText = await clipboard.readText()
    g.__savedClipItems = await clipboard.read()
  })
  // 测试时窗口是隐藏的、不在前台：navigator.clipboard.writeText 要求页面有焦点（真实使用时点按钮的那一刻窗口就在前台）
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
})

test.afterAll(async () => {
  await app
    ?.evaluate(async ({ clipboard }) => {
      const g = globalThis as Record<string, unknown>
      const items = g.__savedClipItems as Awaited<ReturnType<typeof clipboard.read>> | undefined
      try {
        if (items?.length) await clipboard.write(items)
        else clipboard.clear()
      } catch {
        await clipboard.writeText(String(g.__savedClipText ?? ''))
      }
    })
    .catch((e) => console.log('[clipboard] 没能放回原来的内容', e))
  await launched?.app.close()
  removeDir(root)
})

test('设置里 SSH 公钥的「复制」：剪贴板里就是这把公钥；颜色过渡跟着「减少动态效果」', async () => {
  await nav(page, '设置').click()
  await page.getByText('生成应用专用密钥', { exact: true }).click()
  const key = page.locator('code').filter({ hasText: /^ssh-ed25519 / })
  await expect(key).toBeVisible({ timeout: 30_000 })
  const pub = (await key.textContent())!
  expect(pub).toMatch(/^ssh-ed25519 AAAA\S+ springsense-homework@/)
  const region = page.getByRole('region', { name: 'SSH 密钥' })

  await setClip('SENTINEL-SSH')
  await region.getByRole('button', { name: '复制', exact: true }).click()
  await expect(region.getByRole('button', { name: '已复制', exact: true })).toBeVisible()
  await expect.poll(readClip).toBe(pub)
  // 过一会儿回到「复制」
  await expect(region.getByRole('button', { name: '复制', exact: true })).toBeVisible()

  const duration = (): Promise<string> => region.getByRole('button', { name: '复制', exact: true }).evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(await duration()).not.toMatch(/^0s(, 0s)*$/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect.poll(duration).toMatch(/^0s(, 0s)*$/)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('错误详情的「复制」：剪贴板里是标题、课程、git 命令和原始输出', async () => {
  await nav(page, '作业看板').click()
  await page.getByRole('banner').getByRole('button', { name: /^刷新/ }).click()
  await page.getByRole('button', { name: '查看详情' }).first().click({ timeout: 60_000 })
  const dialog = page.getByRole('dialog').filter({ hasText: '技术详情' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /技术详情/ }).click()
  // 弹窗里显示的内容：标题；技术详情里一行一个：git 命令、原始输出的每一行、最后是时间和 Git 版本
  const title = (await dialog.getByRole('heading').textContent())!
  await expect(dialog.getByText(/^\$ git fetch/)).toBeVisible()
  const tech = await dialog.getByText(/^\$ git fetch/).locator('..').evaluate((el) => [...el.children].map((c) => c.textContent ?? ''))
  expect(tech.length).toBeGreaterThan(2)

  await setClip('SENTINEL-ERR')
  await dialog.getByRole('button', { name: '复制', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '已复制', exact: true })).toBeVisible()
  await expect.poll(readClip).not.toBe('SENTINEL-ERR')
  const clip = await readClip()
  // 和弹窗里显示的一模一样：标题、课程，空一行，命令和 git 的原始输出，空一行，时间和 Git 版本
  const course = clip.split('\n')[1]
  expect(course).toContain('2026-TEST')
  expect(clip).toBe([title, course, '', ...tech.slice(0, -1), '', tech.at(-1)].join('\n'))
  // 颜色过渡跟着「减少动态效果」
  const duration = (): Promise<string> => dialog.getByRole('button', { name: /复制/ }).evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(await duration()).not.toMatch(/^0s(, 0s)*$/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect.poll(duration).toMatch(/^0s(, 0s)*$/)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(dialog).toHaveCount(0)
})

test('写不进剪贴板时显示「复制失败」，不再假装「已复制」；剪贴板不变', async () => {
  // 模拟写剪贴板的权限被拒（#30 以前的样子）
  await app.evaluate(({ session }) => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
  })
  await nav(page, '设置').click()
  const region = page.getByRole('region', { name: 'SSH 密钥' })
  await setClip('SENTINEL-DENIED')
  await region.getByRole('button', { name: '复制', exact: true }).click()
  await expect(region.getByRole('button', { name: '复制失败', exact: true })).toBeVisible()
  await expect(region.getByRole('button', { name: '已复制', exact: true })).toHaveCount(0)
  expect(await readClip()).toBe('SENTINEL-DENIED')
  // 过一会儿回到「复制」
  await expect(region.getByRole('button', { name: '复制', exact: true })).toBeVisible()
})
