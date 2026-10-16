// 真实 GitHub 端到端流程：只写私有测试仓库 Kevinnb66699/homework-app-test，课程库为 2026-PHY1（只读 fetch）。
// 运行：E2E_GITHUB=1 npx playwright test e2e/github-flow.spec.ts（需要已登录 gh CLI）
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchApp, type LaunchedApp } from './app'

const TEST_REPO = 'https://github.com/Kevinnb66699/homework-app-test.git'
const UPSTREAM = 'https://github.com/SpringSense-Innovation-Institute/2026-PHY1.git'
const COURSE_ID = 'Kevinnb66699__homework-app-test'
const DIR = 'assignment-04'
const RUN = Date.now().toString(36)
const MD = `E2E-${RUN}.md`
// 1x1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

/** gh api 偶尔会瞬时失败，重试几次 */
function gh(path: string, jq: string): string {
  for (let i = 0; ; i++) {
    try {
      return execFileSync('gh', ['api', path, '--jq', jq], { encoding: 'utf8' }).trim()
    } catch (err) {
      if (i >= 3) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500)
    }
  }
}
const repoDir = (): string => join(launched.userData, 'repos', COURSE_ID)
const mdOnDisk = (): string => readFileSync(join(repoDir(), DIR, MD), 'utf8')
const editor = (): ReturnType<Page['locator']> => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()

test.skip(!process.env.E2E_GITHUB, '设置 E2E_GITHUB=1 才运行真实 GitHub 流程')
test.describe.configure({ mode: 'serial' })

let launched: LaunchedApp
let page: Page
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/flow-${name}.png` })

test.beforeAll(async () => {
  const userData = process.env.E2E_USER_DATA ?? mkdtempSync(join(tmpdir(), 'ssh-flow-'))
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text()))
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('连接 GitHub（从 gh CLI 导入）', async () => {
  await page.getByRole('menuitem', { name: '设置' }).click()
  await page.getByRole('button', { name: /从 GitHub CLI/ }).click()
  await expect(page.getByText('Kevinnb66699').first()).toBeVisible()
  await shot('01-settings')
})

test('添加课程：HTTPS 测试仓库 + 手动填写课程库', async () => {
  await page.getByRole('menuitem', { name: '课程管理' }).click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByPlaceholder(/github.com\/你的用户名/).fill(TEST_REPO)
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.getByText(/不是 fork/)).toBeVisible()
  await page.getByPlaceholder(/例如 https:\/\/github.com\/SpringSense/).fill(UPSTREAM)
  await shot('02-add-inspect')
  await page.getByRole('button', { name: '开始添加' }).click()
  await expect(page.getByText(/已添加，发现 \d+ 个作业/)).toBeVisible({ timeout: 120_000 })
  await shot('03-add-done')
  await page.getByRole('button', { name: '完成' }).click()
  await shot('04-courses')
})

test('看板显示作业', async () => {
  await page.getByRole('menuitem', { name: '作业看板' }).click()
  await expect(page.getByText(/assignment-04|万有引力/).first()).toBeVisible()
  await shot('05-dashboard')
})

test('打开作业、新建 md、输入内容、粘贴图片、保存', async () => {
  await page.getByText(/assignment-04|万有引力/).first().click()
  await expect(page.getByText('文件', { exact: true })).toBeVisible()
  await page.locator('button:has(.anticon-file-add)').click()
  await page.getByPlaceholder('例如 我的答案.md').fill(MD)
  await page.getByRole('button', { name: '确定' }).click()
  await expect(editor()).toBeVisible()
  await editor().click()
  await page.keyboard.type(`端到端测试 v1 ${RUN}`)
  await page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const file = new File([bin], 'image.png', { type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(file)
    const el = Array.from(document.querySelectorAll<HTMLElement>('.vditor-ir .vditor-reset')).find((e) => e.offsetParent !== null)!
    el.focus()
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, PNG)
  await expect(page.locator('.vditor-ir img[src^="hwfile://"]').filter({ visible: true }).first()).toBeVisible()
  const loaded = await page.locator('.vditor-ir img[src^="hwfile://"]').filter({ visible: true }).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
  expect(loaded).toBe(true)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => (existsSync(join(repoDir(), DIR, MD)) ? mdOnDisk() : '')).toContain(`v1 ${RUN}`)
  const md = mdOnDisk()
  const img = /!\[[^\]]*\]\((assets\/[^)]+)\)/.exec(md)
  expect(img, md).not.toBeNull()
  expect(existsSync(join(repoDir(), DIR, decodeURI(img![1])))).toBe(true)
  await shot('06-editor')
})

test('提交并推送 v1，GitHub 上可见', async () => {
  await expect(page.getByText(MD).last()).toBeVisible()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 60_000 })
  await shot('07-submitted')
  const files = gh('repos/Kevinnb66699/homework-app-test/commits/main', '[.files[].filename] | join(",")')
  expect(files).toContain(`${DIR}/${MD}`)
  expect(files).toContain(`${DIR}/assets/`)
})

test('修改为 v2 并提交', async () => {
  await editor().click()
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.type(`第二版 v2 ${RUN}`)
  await page.keyboard.press('Meta+S')
  await expect.poll(mdOnDisk).toContain(`v2 ${RUN}`)
  await expect(page.getByRole('button', { name: /提交并推送/ })).toBeEnabled()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 60_000 })
  const content = gh(`repos/Kevinnb66699/homework-app-test/contents/${DIR}/${encodeURIComponent(MD)}`, '.content | @base64d')
  expect(content).toContain(`v2 ${RUN}`)
})

test('版本历史：恢复到 v1（成为未提交改动）', async () => {
  await page.locator('.ant-tree').getByText(MD).click({ button: 'right' })
  await page.getByText('查看版本历史').click()
  const modal = page.locator('.ant-modal').filter({ hasText: '版本历史' })
  await expect(modal).toBeVisible()
  await shot('08-history-modal')
  // 版本列表：当前（工作区）、v2、v1 —— 选最后一个（最早的提交）
  await modal.getByText(/^提交 /).last().click()
  await modal.getByRole('button', { name: '恢复到此版本' }).click()
  await page.locator('.ant-popconfirm').getByRole('button', { name: '恢复' }).click()
  await expect.poll(mdOnDisk).not.toContain(`v2 ${RUN}`)
  expect(mdOnDisk()).toContain(`v1 ${RUN}`)
  await modal.locator('.ant-modal-footer').getByRole('button', { name: '关闭' }).click()
  await shot('09-restored')
})

test('丢弃恢复产生的改动', async () => {
  await page.locator('button:has(.anticon-undo)').first().click()
  await page.locator('.ant-modal-confirm').getByRole('button', { name: /丢弃|确定/ }).click()
  await expect.poll(mdOnDisk).toContain(`v2 ${RUN}`)
})

test('撤回 v2 提交并推送', async () => {
  await page.getByRole('tab', { name: '历史' }).click()
  await page.getByRole('button', { name: /撤回此次提交/ }).first().click()
  await page.getByRole('button', { name: '撤回', exact: true }).click()
  await expect.poll(mdOnDisk, { timeout: 60_000 }).not.toContain(`v2 ${RUN}`)
  await shot('10-reverted')
  await expect
    .poll(() => gh('repos/Kevinnb66699/homework-app-test/commits/main', '.commit.message'), { timeout: 30_000 })
    .toMatch(/^撤回提交/)
  const content = gh(`repos/Kevinnb66699/homework-app-test/contents/${DIR}/${encodeURIComponent(MD)}`, '.content | @base64d')
  expect(content).toContain(`v1 ${RUN}`)
  expect(content).not.toContain(`v2 ${RUN}`)
})
