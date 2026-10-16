// 真实 GitHub SSH 流程：使用 ~/.ssh/id_ed25519，只写私有测试仓库 Kevinnb66699/homework-app-test。
// 运行：E2E_GITHUB=1 npx playwright test e2e/ssh-flow.spec.ts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchApp, type LaunchedApp } from './app'

const SSH_REPO = 'git@github.com:Kevinnb66699/homework-app-test.git'
const SSH_UPSTREAM = 'git@github.com:SpringSense-Innovation-Institute/2026-PHY1.git'
const COURSE_ID = 'Kevinnb66699__homework-app-test'
const DIR = 'assignment-03'
const RUN = Date.now().toString(36)
const FILE = `ssh-${RUN}.md`

test.skip(!process.env.E2E_GITHUB, '设置 E2E_GITHUB=1 才运行真实 GitHub 流程')
test.describe.configure({ mode: 'serial' })

let launched: LaunchedApp
let page: Page
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/ssh-${name}.png` })
const gh = (path: string, jq: string): string => execFileSync('gh', ['api', path, '--jq', jq], { encoding: 'utf8' }).trim()

test.beforeAll(async () => {
  launched = await launchApp({ userData: mkdtempSync(join(tmpdir(), 'ssh-sshflow-')), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('设置：GitHub Token + 选择已有 SSH 密钥 + 测试连接', async () => {
  await page.getByRole('menuitem', { name: '设置' }).click()
  await page.getByRole('button', { name: /从 GitHub CLI/ }).click()
  await expect(page.getByText('Kevinnb66699').first()).toBeVisible()
  await page.getByText('使用已有密钥', { exact: true }).click()
  await page.locator('.ant-select').filter({ hasText: /选择 ~\/.ssh/ }).click()
  await page.locator('.ant-select-item-option').filter({ hasText: /^id_ed25519 · / }).click()
  await expect(page.getByText(/ssh-ed25519 AAAA/).first()).toBeVisible()
  await page.getByRole('button', { name: '测试连接' }).click()
  await expect(page.getByText(/已以 Kevinnb66699 身份连接 GitHub/)).toBeVisible({ timeout: 30_000 })
  await shot('01-ssh-test')
})

test('上传公钥：Token 没有 admin:public_key 时给出手动添加的兜底', async () => {
  const scopes = execFileSync('gh', ['auth', 'status'], { encoding: 'utf8' })
  test.skip(scopes.includes('admin:public_key'), '已有上传权限时不在这里测（会真的改账号设置）')
  await page.getByRole('button', { name: '上传到 GitHub' }).click()
  await expect(page.getByText(/没有上传公钥的权限/)).toBeVisible()
  await expect(page.getByRole('button', { name: '打开 GitHub SSH 设置页' })).toBeVisible()
  await shot('02-upload-fallback')
})

test('用 SSH 链接添加课程', async () => {
  await page.getByRole('menuitem', { name: '课程管理' }).click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByPlaceholder(/github.com\/你的用户名/).fill(SSH_REPO)
  await expect(page.getByText(/SSH/).first()).toBeVisible()
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.getByText(/不是 fork/)).toBeVisible()
  await page.getByPlaceholder(/例如 https:\/\/github.com\/SpringSense/).fill(SSH_UPSTREAM)
  await page.getByRole('button', { name: '开始添加' }).click()
  await expect(page.getByText(/已添加，发现 \d+ 个作业/)).toBeVisible({ timeout: 120_000 })
  await page.getByRole('button', { name: '完成' }).click()
  const remotes = execFileSync('git', ['-C', join(launched.userData, 'repos', COURSE_ID), 'remote', '-v'], { encoding: 'utf8' })
  expect(remotes).toContain(SSH_REPO)
  expect(remotes).toContain(SSH_UPSTREAM)
  await shot('03-courses')
})

test('SSH 推送：新建文件提交，再删除并提交', async () => {
  await page.getByRole('menuitem', { name: '作业看板' }).click()
  await page.getByRole('tab', { name: /历史作业/ }).click()
  await page.getByText(DIR).first().click()
  await page.locator('button:has(.anticon-file-add)').click()
  await page.getByPlaceholder('例如 我的答案.md').fill(FILE)
  await page.getByRole('button', { name: '确定' }).click()
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await editor.click()
  await page.keyboard.type(`ssh push ${RUN}`)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => existsSync(join(launched.userData, 'repos', COURSE_ID, DIR, FILE))).toBe(true)
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 60_000 })
  expect(gh('repos/Kevinnb66699/homework-app-test/commits/main', '[.files[].filename] | join(",")')).toContain(`${DIR}/${FILE}`)

  // 删除（移到废纸篓）后提交删除
  await page.locator('.ant-tree').getByText(FILE).click({ button: 'right' })
  await page.getByText('删除（移到废纸篓）').click()
  await page.locator('.ant-modal-confirm').getByRole('button', { name: '移到废纸篓' }).click()
  await expect(page.getByText(FILE).last()).toBeVisible()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 60_000 })
  expect(gh('repos/Kevinnb66699/homework-app-test/commits/main', '[.files[] | "\\(.status):\\(.filename)"] | join(",")')).toContain(`removed:${DIR}/${FILE}`)
  await shot('04-deleted-submitted')
})
