// 保存过的 GitHub Token 读不出来（装了新版本后 macOS 钥匙串不让读旧数据）：设置页和添加课程都要明确提示重新导入，
// 而不是当成"没设置"。离线：密文用一个解不开的前缀，不碰钥匙串，也不访问 GitHub。
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, nav } from './app'

test('读不出来的 Token：设置页提示重新导入，添加 HTTPS 链接时也这样说', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'token-unreadable-'))
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify({ version: 1, github: { tokenEnc: 'v9:cannot-decrypt', tokenSource: 'gh', login: 'someone', scopes: ['repo'] } })
  )
  const { app, page } = await launchApp({
    userData,
    // GitHub API 指向一个不可达的本地端口：识别课程库时不访问网络
    env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
  })
  try {
    await nav(page, '设置').click()
    await expect(page.getByText('之前保存的 Token 读不出来了')).toBeVisible()
    await expect(page.getByText('Token 需重新导入')).toBeVisible()
    await expect(page.getByText(/（之前是 @someone）/)).toBeVisible()
    await expect(page.getByRole('button', { name: '从 GitHub CLI (gh) 一键导入' })).toBeVisible()
    // 不是第一次使用：不显示"第一次使用"的横幅
    await expect(page.getByText('第一次使用')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/token-unreadable-settings.png', animations: 'disabled' })

    await nav(page, '课程管理').click()
    await page.getByRole('button', { name: '添加课程' }).first().click()
    await page.getByLabel('粘贴你的作业库链接').fill('https://github.com/someone/2026-PHY1')
    await expect(page.getByText('之前保存的 GitHub Token 读不出来了')).toBeVisible()
    await expect(page.getByText(/请到设置里重新导入 Token/)).toBeVisible()
    // 等弹窗的出现动画结束再截图
    await page.waitForFunction(() => !document.querySelector('[class*="ant-zoom"]'))
    await page.screenshot({ path: 'test-results/token-unreadable-add.png', animations: 'disabled' })
    await page.getByRole('dialog').getByRole('button', { name: /^(关闭|Close)$/ }).click()

    // 只用 SSH 的话可以直接清除读不出来的 Token
    await nav(page, '设置').click()
    await page.getByRole('alert').filter({ hasText: '之前保存的 Token 读不出来了' }).getByRole('button', { name: '清除' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '断开' }).click()
    await expect(page.getByText('之前保存的 Token 读不出来了')).toHaveCount(0)
    await expect(page.getByText('Token 需重新导入')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
