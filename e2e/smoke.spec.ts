import { expect, test } from '@playwright/test'
import { launchApp } from './app'

test('app starts and shows the dashboard', async () => {
  const { app, page } = await launchApp({ env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await expect(page.locator('#root')).not.toBeEmpty()
  await page.screenshot({ path: 'test-results/smoke-dashboard.png' })
  expect(errors).toEqual([])
  await app.close()
})
