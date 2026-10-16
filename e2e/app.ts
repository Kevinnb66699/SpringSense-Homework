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
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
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
