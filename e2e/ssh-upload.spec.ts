// 真实上传 SSH 公钥（会在 GitHub 账号上新增一把公钥，测完由用户自己删除）。
// 运行：E2E_GITHUB_UPLOAD=1 npx playwright test e2e/ssh-upload.spec.ts（gh Token 需有 admin:public_key）
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp } from './app'

test.skip(!process.env.E2E_GITHUB_UPLOAD, '设置 E2E_GITHUB_UPLOAD=1 才运行（会修改 GitHub 账号设置）')

test('生成应用专用密钥 → 上传到 GitHub → 用它测试连接', async () => {
  const { app, page } = await launchApp({ userData: mkdtempSync(join(tmpdir(), 'ssh-upload-')), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  await page.getByRole('menuitem', { name: '设置' }).click()
  await page.getByRole('button', { name: /从 GitHub CLI/ }).click()
  await expect(page.getByText('Kevinnb66699').first()).toBeVisible()
  await page.getByText('生成应用专用密钥', { exact: true }).click()
  await expect(page.getByText(/ssh-ed25519 AAAA\S+ springsense-homework@/).first()).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: '上传到 GitHub' }).click()
  await expect(page.locator('.ant-alert-success')).toBeVisible({ timeout: 20_000 })
  console.log('[upload]', await page.locator('.ant-alert-success').innerText())
  await page.getByRole('button', { name: '测试连接' }).click()
  await expect(page.getByText(/已以 Kevinnb66699 身份连接 GitHub/)).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: 'test-results/ssh-upload.png' })
  await app.close()
})
