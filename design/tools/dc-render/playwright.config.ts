import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir: '.', timeout: 600_000, reporter: [['list']] })
