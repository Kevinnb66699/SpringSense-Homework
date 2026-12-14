// 打包版的热更新：本地更新服务器 → 检查更新 → 下载并校验 → 重启后运行新版本（不访问线上的更新服务）。
// 运行（安装包版本是 package.json 的 version，热更新版本要比它大，用 ~/.springsense-homework 里的真实私钥签名）：
//   npm run dist:mac
//   node scripts/release-hot.mjs --version <比安装包大的版本，如 0.2.11> --dry-run --no-build --out .tmp/hot
//   E2E_EXECUTABLE="release/mac-arm64/SpringSense Homework.app/Contents/MacOS/SpringSense Homework" E2E_HOT_DIR=.tmp/hot \
//     npx playwright test e2e/hot-update.spec.ts
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, nav } from './app'

const HOT_DIR = process.env.E2E_HOT_DIR ? resolve(process.env.E2E_HOT_DIR) : ''

test.skip(!process.env.E2E_EXECUTABLE || !HOT_DIR, '需要打包好的应用（E2E_EXECUTABLE）和热更新包目录（E2E_HOT_DIR）')

/** 安装包版本（npm run dist:mac 用的 package.json）和热更新包的版本 */
const SHELL_VERSION = (JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version
const HOT_MANIFEST = HOT_DIR
  ? (JSON.parse((JSON.parse(readFileSync(join(HOT_DIR, 'latest.json'), 'utf8')) as { manifest: string }).manifest) as { version: string; bundle: { path: string } })
  : null
const HOT_VERSION = HOT_MANIFEST?.version ?? ''
const re = (v: string): string => v.replace(/\./g, '\\.')

let server: Server
let base = ''
const requests: string[] = []

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '').replace(/^\/updates\//, ''))
    requests.push(path)
    const file = join(HOT_DIR, path)
    if (path.includes('..') || !existsSync(file)) return void res.writeHead(404).end()
    const body = readFileSync(file)
    res.writeHead(200, { 'content-length': body.length }).end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/updates/`
})

test.afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
})

test('检查更新 → 下载好新版本 → 重启后运行新版本，内置 git 照常可用', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'hot-update-'))
  const env = { SPRINGSENSE_UPDATE_URL: base, SPRINGSENSE_NO_AUTO_REFRESH: '1' }

  // 第一次启动：安装包自带的代码
  const first = await launchApp({ userData, env })
  await nav(first.page, '设置').click()
  await expect(first.page.getByText(`当前版本 ${SHELL_VERSION}（安装包自带）`)).toBeVisible()
  await first.page.getByRole('button', { name: '检查更新' }).click()
  await expect(first.page.getByText(`新版本 ${HOT_VERSION} 已下载好`)).toBeVisible({ timeout: 60_000 })
  await expect(first.page.getByRole('button', { name: new RegExp(`新版本 ${re(HOT_VERSION)}.*重启以更新`) })).toBeVisible()
  expect(requests).toContain('latest.json')
  // 更新包的路径照 latest.json 里写的（bundles/<版本>-<哈希>.ssb）
  expect(requests).toContain(HOT_MANIFEST?.bundle.path)
  await first.page.screenshot({ path: 'test-results/hot-update-1-ready.png' })
  await first.app.close()

  // 重启：启动器校验后加载 userData/hot/<热更新版本>
  const second = await launchApp({ userData, env })
  await nav(second.page, '设置').click()
  await expect(second.page.getByText(`当前版本 ${HOT_VERSION}（在线更新）`)).toBeVisible()
  await expect(second.page.getByText(`· 安装包 ${SHELL_VERSION}`, { exact: false })).toBeVisible()
  // 新版本里的应用代码能找到安装包里的内置 git
  await expect(second.page.getByRole('radio', { name: /内置 Git.*\d+\.\d+\.\d+/ })).toHaveCount(1)
  // 界面显示后，这个版本被确认为可用
  await expect.poll(() => JSON.parse(readFileSync(join(userData, 'hot', 'state.json'), 'utf8')) as unknown).toMatchObject({
    active: HOT_VERSION,
    pending: null,
    booting: null
  })
  await second.page.getByRole('button', { name: '检查更新' }).click()
  await expect(second.page.getByText('已是最新版本')).toBeVisible({ timeout: 30_000 })
  await expect(second.page.getByRole('button', { name: /重启以更新/ })).toHaveCount(0)
  await second.page.screenshot({ path: 'test-results/hot-update-2-running.png' })
  await second.app.close()
})
