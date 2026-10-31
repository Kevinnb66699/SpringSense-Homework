// 新版本下载好了的弹窗：主进程发出「已下载好」的状态后在看板上弹一次，「稍后」后顶栏的「重启以更新」还在；
// 同一个版本不再弹（重新打开应用也不弹），设置页里不弹；需要新安装包的版本按钮是「下载新安装包」。离线（不访问更新服务器）。
import { expect, test, type ElectronApplication } from '@playwright/test'
import { launchApp, nav } from './app'

/** 模拟更新器发出的状态（和 updater.ts 的 update-state 事件一样） */
async function sendUpdate(app: ElectronApplication, state: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ BrowserWindow }, s) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('app-event', {
        type: 'update-state',
        state: { current: { code: '0.2.16', shell: '0.2.12', source: 'hot' }, checkedAt: new Date().toISOString(), ...s }
      })
  }, state)
}

test('新版本下载好了：弹一次窗（更新内容、稍后 / 重启以更新），同一个版本不再弹，设置页里不弹', async () => {
  const { app, page, userData } = await launchApp({ env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  let second: Awaited<ReturnType<typeof launchApp>> | null = null
  try {
    await expect(page.locator('#root')).not.toBeEmpty()
    await sendUpdate(app, { status: 'ready', version: '0.2.17', notes: '改进：备忘录可以拖动排序。' })
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: '新版本 0.2.17 已下载好' })).toBeVisible()
    await expect(dialog.getByText('改进：备忘录可以拖动排序。')).toBeVisible()
    await expect(dialog.getByText(/重启后生效/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: '重启以更新' })).toBeVisible()
    // 等打开的动画结束再截图（浅色、深色各一张）
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/update-prompt-ready.png' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/update-prompt-ready-dark.png' })
    await page.emulateMedia({ colorScheme: 'light' })
    await dialog.getByRole('button', { name: '稍后' }).click()
    await expect(dialog).toHaveCount(0)
    // 顶栏的提示还在
    await expect(page.getByRole('button', { name: /新版本 0\.2\.17.*重启以更新/ })).toBeVisible()

    // 又检查了一次，还是这个版本：不再弹
    await sendUpdate(app, { status: 'checking' })
    await sendUpdate(app, { status: 'ready', version: '0.2.17', notes: '改进：备忘录可以拖动排序。' })
    await page.waitForTimeout(500)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // 设置页里下载好了更新的版本：不弹（设置页本来就显示着），回到看板也不补弹
    await nav(page, '设置').click()
    await expect(page.getByRole('banner').getByRole('heading', { name: '设置' })).toBeVisible()
    await sendUpdate(app, { status: 'ready', version: '0.2.18', notes: '修复：……' })
    await expect(page.getByText('新版本 0.2.18 已下载好')).toHaveCount(1)
    await nav(page, '作业看板').click()
    await page.waitForTimeout(500)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await app.close()

    // 重新打开应用：弹过的版本不再弹；需要新安装包的版本照样弹，按钮是「下载新安装包」
    second = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
    await expect(second.page.locator('#root')).not.toBeEmpty()
    await sendUpdate(second.app, { status: 'ready', version: '0.2.17', notes: null })
    await second.page.waitForTimeout(500)
    await expect(second.page.getByRole('dialog')).toHaveCount(0)
    await sendUpdate(second.app, { status: 'installer-required', version: '0.3.0', notes: null, installerUrl: null })
    const d2 = second.page.getByRole('dialog')
    await expect(d2.getByRole('heading', { name: '新版本 0.3.0 需要重新安装' })).toBeVisible()
    await d2.getByRole('button', { name: '下载新安装包' }).click()
    await expect(d2).toHaveCount(0)
    // 没有下载地址：去设置页看说明
    await expect(second.page.getByText('新版本 0.3.0 需要重新安装')).toBeVisible()
  } finally {
    await app.close().catch(() => {})
    await second?.app.close().catch(() => {})
  }
})
