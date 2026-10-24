// 把文件复制进文件树（离线）：从 Finder 拖到文件夹行 / 空白处、重名自动改名、在文件树里粘贴截图和拷贝的文件；
// 替身不复制、被 .gitignore 忽略的文件有提示、只读的文件复制进来能改。
// 「Finder 里的文件」用文件选择框拿到（和拖进来的一样带本地路径，preload 用 webUtils 取路径），再放进拖放 / 粘贴事件；
// 截图是没有路径的 image.png。不碰系统剪贴板。本地裸仓库扮演 GitHub 上的作业库 / 课程库，GitHub API 由本地桩扮演。
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-IMPORT.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-IMPORT.git'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-import-'))
const gitconfig = join(root, 'gitconfig')
/** 电脑上（仓库外）要拖进来的文件 */
const desk = join(root, 'Desktop')
let launched: LaunchedApp
let page: Page
let githubStub: Server
let repo = ''

/** GitHub API 桩：GET /repos/:owner/:repo 返回一个不是 fork 的仓库，其它 404 */
async function startGithubStub(): Promise<string> {
  githubStub = createServer((req, res) => {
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

/** 页面里准备好一个 DataTransfer（window.__e2eDT）：本地文件（带路径，经文件选择框）+ 没有路径的 File */
async function prepareFiles(paths: string[], blobs: { name: string; type: string; base64: string }[] = []): Promise<void> {
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.id = 'e2e-files'
    input.style.display = 'none'
    document.body.appendChild(input)
  })
  if (paths.length) await page.setInputFiles('#e2e-files', paths)
  await page.evaluate((blobs) => {
    const input = document.getElementById('e2e-files') as HTMLInputElement
    const dt = new DataTransfer()
    for (const f of Array.from(input.files ?? [])) dt.items.add(f)
    for (const b of blobs) dt.items.add(new File([Uint8Array.from(atob(b.base64), (c) => c.charCodeAt(0))], b.name, { type: b.type }))
    input.remove()
    ;(window as unknown as { __e2eDT: DataTransfer }).__e2eDT = dt
  }, blobs)
}

/** 把准备好的文件拖到 target 上：先 dragenter + dragover（hover 时检查提示），再 drop */
async function dragOver(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    const dt = (window as unknown as { __e2eDT: DataTransfer }).__e2eDT
    for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
}
async function drop(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    const dt = (window as unknown as { __e2eDT: DataTransfer }).__e2eDT
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
}

/** 在当前焦点上粘贴准备好的文件（和 ⌘V 时浏览器发出的 paste 事件一样，剪贴板内容放在 clipboardData 里） */
async function paste(): Promise<void> {
  await page.evaluate(() => {
    const dt = (window as unknown as { __e2eDT: DataTransfer }).__e2eDT
    ;(document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  })
}

const row = (name: string): Locator => page.getByRole('treeitem', { name, exact: true })
const toast = (text: string | RegExp): Locator => page.locator('.ss-toast').filter({ hasText: text })
const hint = (): Locator => page.getByText(/^松开鼠标，复制到/)
const inRepo = (rel: string): string => join(repo, rel)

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
  mkdirSync(join(work, 'assignment-01', 'data'), { recursive: true })
  writeFileSync(join(work, 'assignment-01', 'README.md'), '# 作业 1\n\n截止时间：2099 年 1 月 1 日\n')
  writeFileSync(join(work, 'assignment-01', 'data', 'input.txt'), '1 2 3\n')
  writeFileSync(join(work, '.gitignore'), '*.log\n')
  git(work, 'add', '-A')
  git(work, 'commit', '-qm', 'Publish assignment 01')
  git(work, 'push', '-q', upstream, 'HEAD:main')
  git(root, 'clone', '-q', '--bare', upstream, origin)

  mkdirSync(desk)
  writeFileSync(join(desk, '答案.md'), '# 我的答案\n')
  writeFileSync(join(desk, '实验数据.csv'), 'x,y\n1,2\n')
  // Finder 的替身：不是符号链接，是以 book\0\0\0\0mark\0\0\0\0 开头的小书签文件
  writeFileSync(join(desk, '资料 的替身'), Buffer.concat([Buffer.from('book\0\0\0\0mark\0\0\0\0', 'latin1'), Buffer.alloc(900, 7)]))
  writeFileSync(join(desk, 'run.log'), 'step 1 ok\n')
  writeFileSync(join(desk, '题目.md'), '# 题目\n')
  chmodSync(join(desk, '题目.md'), 0o444) // 只读（从压缩包、光盘来的文件常这样）

  const githubApi = await startGithubStub()
  launched = await launchApp({
    userData: join(root, 'userData'),
    env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: githubApi }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await addCourseViaUi(page, STUDENT_URL, TEACHER_URL, /这个仓库不是 fork/)
  const config = JSON.parse(readFileSync(join(root, 'userData', 'config.json'), 'utf8')) as { courses: { localPath: string }[] }
  repo = config.courses[0].localPath
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await expect(row('data')).toBeVisible()
})

test.afterAll(async () => {
  await launched?.app.close()
  githubStub?.close()
})

test('从 Finder 拖到文件夹行：复制进这个文件夹，拖着时有提示，新文件显示为未提交', async () => {
  await prepareFiles([join(desk, '答案.md')], [{ name: 'web.png', type: 'image/png', base64: PNG }])
  await dragOver(row('data'))
  await expect(hint()).toHaveText('松开鼠标，复制到「data」文件夹')
  await page.screenshot({ path: 'test-results/file-import-1-drag.png', animations: 'disabled' })
  await drop(row('data'))
  await expect(hint()).toHaveCount(0)
  await expect(toast('已复制 2 项到 assignment-01/data/')).toBeVisible()

  // 文件夹展开了，两个新文件带着「新文件」标记（U）
  for (const name of ['答案.md', 'web.png']) await expect(row(name)).toHaveAttribute('aria-description', '新文件')
  expect(readFileSync(inRepo('assignment-01/data/答案.md'), 'utf8')).toBe('# 我的答案\n')
  expect(readFileSync(inRepo('assignment-01/data/web.png'))).toEqual(Buffer.from(PNG, 'base64'))
  expect(readFileSync(join(desk, '答案.md'), 'utf8')).toBe('# 我的答案\n') // 是复制，原文件还在
  // 提交面板里能勾选它们
  for (const p of ['assignment-01/data/答案.md', 'assignment-01/data/web.png']) await expect(page.getByRole('checkbox', { name: `选择 ${p}` })).toBeVisible()
  await page.screenshot({ path: 'test-results/file-import-1-dropped.png', animations: 'disabled' })
})

test('拖到空白处 = 作业文件夹；再拖一次同名的自动改名，不覆盖', async () => {
  const tree = page.getByRole('tree', { name: 'assignment-01 的文件' })
  await prepareFiles([join(desk, '实验数据.csv')])
  await dragOver(tree)
  await expect(hint()).toHaveText('松开鼠标，复制到「assignment-01」文件夹')
  await page.screenshot({ path: 'test-results/file-import-2-drag-root.png', animations: 'disabled' })
  await drop(tree)
  await expect(toast('已复制「实验数据.csv」到 assignment-01/')).toBeVisible()
  await expect(row('实验数据.csv')).toBeVisible()

  writeFileSync(inRepo('assignment-01/实验数据.csv'), '我改过的\n')
  await prepareFiles([join(desk, '实验数据.csv')])
  await dragOver(row('README.md')) // 文件行 = 它所在的文件夹
  await expect(hint()).toHaveText('松开鼠标，复制到「assignment-01」文件夹')
  await drop(row('README.md'))
  await expect(toast('那里已经有「实验数据.csv」了，复制进来的叫「实验数据（2）.csv」')).toBeVisible()
  await expect(row('实验数据（2）.csv')).toHaveAttribute('aria-description', '新文件')
  expect(readFileSync(inRepo('assignment-01/实验数据.csv'), 'utf8')).toBe('我改过的\n')
  expect(readFileSync(inRepo('assignment-01/实验数据（2）.csv'), 'utf8')).toBe('x,y\n1,2\n')
})

test('在文件树里粘贴截图：存到选中的文件夹，按时间起名，直接打开', async () => {
  await row('data').click() // 选中文件夹（点一下会收起它）
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('data')
  await prepareFiles([], [{ name: 'image.png', type: 'image/png', base64: PNG }])
  await paste()
  const shot = page.getByRole('treeitem', { name: /^截图 \d{4}-\d\d-\d\d \d\d\.\d\d\.png$/ })
  await expect(shot).toHaveAttribute('aria-description', '新文件')
  const name = (await shot.getAttribute('aria-label'))!
  await expect(toast(`已复制「${name}」到 assignment-01/data/`)).toBeVisible()
  expect(readFileSync(inRepo(`assignment-01/data/${name}`))).toEqual(Buffer.from(PNG, 'base64'))
  // 只粘贴了一个文件：在编辑区打开（图片预览）
  await expect(page.locator(`img[alt="${name}"]`)).toBeVisible()
  await page.screenshot({ path: 'test-results/file-import-3-pasted.png', animations: 'disabled' })
})

test('粘贴在 Finder 里拷贝的文件：复制到选中文件所在的文件夹；剪贴板里没有文件时提醒', async () => {
  await row('README.md').click()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('README.md')
  await prepareFiles([join(desk, '答案.md')])
  await paste()
  await expect(toast('已复制「答案.md」到 assignment-01/')).toBeVisible()
  await expect(row('答案.md').first()).toBeVisible()
  expect(existsSync(inRepo('assignment-01/答案.md'))).toBe(true)

  await row('README.md').click()
  await prepareFiles([])
  await paste()
  await expect(toast(/剪贴板里没有文件或图片/)).toBeVisible()
})

test('点了文件夹、再点文件栏空白处粘贴：复制到作业文件夹（和拖到空白处一样），不进之前点过的文件夹', async () => {
  await row('data').click()
  const scroll = page.getByRole('tree', { name: 'assignment-01 的文件' }).locator('xpath=..')
  const box = (await scroll.boundingBox())!
  await scroll.click({ position: { x: 24, y: box.height - 12 } })
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role') ?? document.activeElement?.tagName)).not.toBe('treeitem')
  await prepareFiles([], [{ name: 'image.png', type: 'image/png', base64: PNG }])
  await paste()
  const shown = toast(/^已复制「截图 \d{4}-\d\d-\d\d \d\d\.\d\d(（\d+）)?\.png」到 assignment-01\/$/)
  await expect(shown).toBeVisible()
  const name = /「(.+)」/.exec((await shown.textContent())!)![1]
  expect(readFileSync(inRepo(`assignment-01/${name}`))).toEqual(Buffer.from(PNG, 'base64'))
})

test('替身不复制、被 .gitignore 忽略的文件单独提醒、只读的文件复制进来可以改', async () => {
  const tree = page.getByRole('tree', { name: 'assignment-01 的文件' })
  await prepareFiles([join(desk, '资料 的替身'), join(desk, 'run.log'), join(desk, '题目.md')])
  await dragOver(tree)
  await drop(tree)
  await expect(toast('已复制 2 项到 assignment-01/')).toBeVisible()
  await expect(toast(/^有 1 项没有复制：「资料 的替身」。替身、符号链接/)).toBeVisible()
  await expect(toast('有 1 个文件被 .gitignore 忽略了，提交时不会带上：「run.log」')).toBeVisible()
  await page.screenshot({ path: 'test-results/file-import-4-warnings.png', animations: 'disabled' })
  expect(existsSync(inRepo('assignment-01/资料 的替身'))).toBe(false)

  // 题目.md 是未提交的新文件，能勾选提交；run.log 没有标记，提交面板里也没有
  await expect(row('题目.md')).toHaveAttribute('aria-description', '新文件')
  await expect(row('run.log')).not.toHaveAttribute('aria-description', /.+/)
  await expect(page.getByRole('checkbox', { name: '选择 assignment-01/题目.md' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '选择 assignment-01/run.log' })).toHaveCount(0)
  // 原文件只读，复制进来的自己能写
  expect(statSync(inRepo('assignment-01/题目.md')).mode & 0o777).toBe(0o644)
})
