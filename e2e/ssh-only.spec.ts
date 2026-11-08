// 只配 SSH 密钥、不连接 GitHub 账号（无 Token）的完整流程。只写私有测试仓库 Kevinnb66699/homework-app-test。
// 运行：E2E_GITHUB=1 npx playwright test e2e/ssh-only.spec.ts（需要 ~/.ssh/id_ed25519 已添加到 GitHub）
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, type LaunchedApp } from './app'

const SSH_REPO = 'git@github.com:Kevinnb66699/homework-app-test.git'
const SSH_UPSTREAM = 'git@github.com:SpringSense-Innovation-Institute/2026-PHY1.git'
// 用户真实的作业库：只走到"确认课程库"这一步看识别结果，不下载
const REAL_FORK = 'git@github.com:Kevinnb66699/2026-Math1.git'
const FILE = `ssh-only-${Date.now().toString(36)}.md`

test.skip(!process.env.E2E_GITHUB, '设置 E2E_GITHUB=1 才运行真实 GitHub 流程')
test.describe.configure({ mode: 'serial' })

let launched: LaunchedApp
let page: Page
const gh = (path: string, jq: string): string => execFileSync('gh', ['api', path, '--jq', jq], { encoding: 'utf8' }).trim()
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/ssh-only-${name}.png` })

test.beforeAll(async () => {
  launched = await launchApp({ userData: mkdtempSync(join(tmpdir(), 'ssh-only-')), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('只选 SSH 密钥：测通后就算已连接 GitHub', async () => {
  await expect(page.getByRole('button', { name: '未连接 GitHub' })).toBeVisible()
  await nav(page, '设置').click()
  await page.getByText('使用已有密钥', { exact: true }).click()
  await page.locator('.ant-select').filter({ hasText: /选择 ~\/.ssh/ }).click()
  await page.locator('.ant-select-item-option').filter({ hasText: /^id_ed25519 · / }).click()
  // 选好密钥后自动测试连接
  await expect(page.getByText(/已以 Kevinnb66699 身份连接 GitHub/).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('已通过 SSH 密钥连接 @Kevinnb66699')).toBeVisible()
  await expect(page.getByRole('button', { name: 'GitHub 账号 Kevinnb66699' })).toBeVisible()
  await shot('01-settings')
})

test('用 SSH 链接添加第一门课（手动填写课程库）', async () => {
  await addCourseViaUi(page, SSH_REPO, SSH_UPSTREAM, false)
})

test('第二门课：没有 Token 也能识别出老师组织下的同名课程库', async () => {
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  // 没有 Token：示例是 SSH 链接
  await expect(page.getByLabel('粘贴你的作业库链接')).toHaveAttribute('placeholder', /^git@github\.com:你的用户名\//)
  await page.getByLabel('粘贴你的作业库链接').fill(REAL_FORK)
  await page.getByRole('button', { name: /^下一步/ }).click()
  await expect(page.getByText(/找到了老师组织下的同名课程库/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('SpringSense-Innovation-Institute/2026-Math1')).toBeVisible()
  await shot('02-same-name')
  // 不下载真实作业库：关掉弹窗
  await page.getByRole('dialog').getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await expect(page.getByText(/找到了老师组织下的同名课程库/)).toBeHidden()
})

test('只用 SSH 提交推送，再删除并提交', async () => {
  await nav(page, '作业看板').click()
  await page.getByRole('radio', { name: /历史作业/ }).click()
  await page.getByText('assignment-03').first().click()
  await page.getByRole('button', { name: '新建文件', exact: true }).click()
  await page.getByPlaceholder('例如 我的答案.md').fill(FILE)
  await page.getByRole('button', { name: '确定' }).click()
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await editor.click()
  await page.keyboard.type('只用 SSH 提交')
  await page.keyboard.press('Meta+S')
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 60_000 })
  expect(gh('repos/Kevinnb66699/homework-app-test/commits/main', '[.files[].filename] | join(",")')).toContain(`assignment-03/${FILE}`)

  await page.getByRole('treeitem', { name: FILE, exact: true }).click({ button: 'right' })
  await page.getByText('删除（移到废纸篓）').click()
  await expect(page.locator('.ss-toast').filter({ hasText: '已移到废纸篓' })).toBeVisible()
  await expect(page.getByRole('button', { name: /提交并推送/ })).toBeEnabled()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 60_000 })
})
