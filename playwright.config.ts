import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  // 每个测试启动自己的应用、用自己的临时数据目录，可以并行：用一半的 CPU 核（18 核的机器上 9 个，全部跑完约 1 分钟；一个一个跑要 5 分钟）。
  // 要一个一个跑（排查问题时）：npx playwright test --workers=1
  workers: '50%',
  reporter: [['list']],
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  outputDir: 'test-results'
})
