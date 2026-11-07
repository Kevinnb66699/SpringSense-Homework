// 文件预览（离线）：PDF（内置阅读器）、图片、视频（需要 Range 请求才能拖动进度）通过 hwfile:// 协议显示。
// GitHub API 由本地桩扮演（SPRINGSENSE_GITHUB_API_BASE），不访问 api.github.com。
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, pdfLoaded, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-PREVIEW.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-PREVIEW.git'

const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 28 Tf 40 90 Td (Hello PDF preview) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-preview-'))
const gitconfig = join(root, 'gitconfig')
let launched: LaunchedApp
let page: Page
let hasVideo = true
let githubStub: Server
/** 应用发给 GitHub API 桩的请求 */
const githubCalls: string[] = []

/** GitHub API 桩：GET /repos/:owner/:repo 返回一个不是 fork 的仓库，其它 404 */
async function startGithubStub(): Promise<string> {
  githubStub = createServer((req, res) => {
    githubCalls.push(`${req.method} ${req.url}`)
    const m = /^\/repos\/([^/]+)\/([^/?]+)$/.exec(req.url ?? '')
    res.setHeader('content-type', 'application/json')
    if (req.method !== 'GET' || !m) {
      res.statusCode = 404
      return res.end('{"message":"Not Found"}')
    }
    res.end(JSON.stringify({ name: m[2], owner: { login: m[1] }, private: true, fork: false, default_branch: 'main' }))
  })
  await new Promise<void>((r) => githubStub.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(githubStub.address() as AddressInfo).port}`
}

test.beforeAll(async () => {
  const upstream = join(root, 'upstream.git')
  const origin = join(root, 'origin.git')
  const work = join(root, 'teacher')
  writeFileSync(
    gitconfig,
    `[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${origin}"]\n\tinsteadOf = ${STUDENT_URL}\n[url "${upstream}"]\n\tinsteadOf = ${TEACHER_URL}\n`
  )
  const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } })
  git(root, 'init', '-q', '--bare', '-b', 'main', upstream)
  git(root, 'init', '-q', '-b', 'main', work)
  const dir = join(work, 'assignment-01')
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'README.md'), '# 作业 1\n\n截止时间：2099 年 1 月 1 日\n\n![](assets/pic.png)\n')
  writeFileSync(join(dir, '讲义 1.pdf'), PDF)
  writeFileSync(join(dir, 'assets', 'pic.png'), PNG)
  try {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=160x120:rate=10', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(dir, '演示.mp4')])
  } catch {
    hasVideo = false
  }
  git(work, 'add', '-A')
  git(work, 'commit', '-qm', 'Publish assignment 01')
  git(work, 'push', '-q', upstream, 'HEAD:main')
  git(root, 'clone', '-q', '--bare', upstream, origin)

  const githubApi = await startGithubStub()
  launched = await launchApp({
    userData: join(root, 'userData'),
    env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: githubApi }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 桩说"不是 fork"，所以出现的是这句（真实 GitHub 上找不到这个仓库时是"找不到这个仓库"）
  await addCourseViaUi(page, STUDENT_URL, TEACHER_URL, /这个仓库不是 fork/)
  expect(githubCalls).toEqual(['GET /repos/e2e-student/2026-PREVIEW'])
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await expect(page.getByText('文件', { exact: true })).toBeVisible()
})

test.afterAll(async () => {
  await launched?.app.close()
  githubStub?.close()
})

test('README 中的相对路径图片显示出来', async () => {
  // 作业 README 默认以只读预览打开
  const img = page.locator('.vditor-reset img').filter({ visible: true }).first()
  await expect(img).toBeVisible()
  expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
})

test('PDF 在内置阅读器中显示', async () => {
  await page.getByRole('treeitem', { name: '讲义 1.pdf', exact: true }).click()
  const frame = page.locator('iframe[title="讲义 1.pdf"]')
  await expect(frame).toBeVisible()
  // 阅读器真的装进了文档（#31：以前只有工具栏，页面一片空白）
  await expect.poll(() => pdfLoaded(launched.app, 'hwfile://repo/')).toBe(true)
  await page.waitForTimeout(2500)
  await page.screenshot({ path: 'test-results/preview-pdf.png' })
})

test('视频可以播放和拖动进度', async () => {
  test.skip(!hasVideo, '没有 ffmpeg，跳过')
  await page.getByRole('treeitem', { name: '演示.mp4', exact: true }).click()
  const video = page.locator('video').filter({ visible: true }).first()
  await expect(video).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1)
  const seeked = await video.evaluate(
    (v: HTMLVideoElement) =>
      new Promise<number>((resolve) => {
        v.addEventListener('seeked', () => resolve(v.currentTime), { once: true })
        v.currentTime = 3
        setTimeout(() => resolve(-1), 5000)
      })
  )
  expect(seeked).toBeGreaterThan(2)
})

test('未保存的编辑内容在「提交并推送」时会先自动保存再提交', async () => {
  await page.getByRole('button', { name: '新建文件', exact: true }).click()
  await page.getByPlaceholder('例如 我的答案.md').fill('未保存就提交.md')
  await page.getByRole('button', { name: '确定' }).click()
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await editor.click()
  await page.keyboard.type('这段文字没有按 ⌘S 保存')
  // 不保存，直接提交
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 30_000 })
  const pushed = execFileSync('git', ['--git-dir', join(root, 'origin.git'), 'show', 'main:assignment-01/未保存就提交.md'], { encoding: 'utf8' })
  expect(pushed).toContain('这段文字没有按 ⌘S 保存')
})
