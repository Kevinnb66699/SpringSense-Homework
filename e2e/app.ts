import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

export interface LaunchedApp {
  app: ElectronApplication
  page: Page
  userData: string
}

/** 用独立的临时数据目录启动构建好的应用（先 npm run build） */
export async function launchApp(opts: { userData?: string; env?: Record<string, string> } = {}): Promise<LaunchedApp> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'ssh-e2e-'))
  // E2E_EXECUTABLE 指向打包后的应用（如 release/mac-arm64/SpringSense Homework.app/Contents/MacOS/SpringSense Homework）时测试安装包
  const executablePath = process.env.E2E_EXECUTABLE
  const app = await electron.launch({
    // E2E_MAIN 指向另一份构建产物的 main/index.js（并行开发时各自 build 到自己的 outDir）
    ...(executablePath ? { executablePath, args: [] } : { args: [process.env.E2E_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')] }),
    env: {
      ...process.env,
      SPRINGSENSE_USER_DATA: userData,
      SPRINGSENSE_PLAIN_SECRETS: '1',
      ...opts.env
    } as Record<string, string>
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page, userData }
}
