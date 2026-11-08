// 只跑 e2e/perf 下的测速脚本（*.perf.ts，不在 E2E 套件里）：npx playwright test --config e2e/perf/playwright.config.ts
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.perf\.ts$/,
  timeout: 300_000,
  workers: 1,
  reporter: [['list']],
  use: { trace: 'off', screenshot: 'off' },
  outputDir: '../../test-results/perf'
})
