// 文件栏（离线）：有改动的文件夹第一次打开时收起（从课程卡片点开的文件只展开它所在的文件夹）、手动刷新有反馈、右键在文件夹里 / 空白处新建、
// 右键「添加到 .gitignore」（规则写在仓库根目录的 .gitignore，和作业一起提交）、Finder 的 .DS_Store 不出现在提交面板里。
// 本地裸仓库扮演 GitHub 上的作业库 / 课程库，GitHub API 由本地桩扮演；「在别的程序里新建的文件」直接写到磁盘上。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-TREE.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-TREE.git'

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-tree-'))
const gitconfig = join(root, 'gitconfig')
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

const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } })
const row = (name: string): Locator => page.getByRole('treeitem', { name, exact: true })
const toast = (text: string | RegExp): Locator => page.locator('.ss-toast').filter({ hasText: text })
const inRepo = (rel: string): string => join(repo, rel)
/** 现在打开着的右键菜单 */
const openMenus = (): Locator => page.locator('.ant-dropdown:not(.ant-dropdown-hidden)')
const menuItem = (name: string): Locator => openMenus().getByRole('menuitem', { name, exact: true })

test.beforeAll(async () => {
  const upstream = join(root, 'upstream.git')
  const origin = join(root, 'origin.git')
  const work = join(root, 'teacher')
  writeFileSync(
    gitconfig,
    `[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${origin}"]\n\tinsteadOf = ${STUDENT_URL}\n[url "${upstream}"]\n\tinsteadOf = ${TEACHER_URL}\n`
  )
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
  // 打开作业之前 data 文件夹里就有没提交的新文件
  writeFileSync(inRepo('assignment-01/data/草稿.md'), '草稿\n')
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await expect(row('data')).toBeVisible()
})

test.afterAll(async () => {
  await launched?.app.close()
  githubStub?.close()
})

test('有改动的文件夹第一次打开时是收起的，名字后面有橙点', async () => {
  await expect(row('data')).toHaveAttribute('aria-expanded', 'false')
  await expect(row('data')).toHaveAttribute('aria-description', '里面有改动')
  await expect(row('草稿.md')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/file-tree-1-collapsed.png', animations: 'disabled' })
})

test('点「刷新文件列表」：转圈、不能再点，读完提示「文件列表已刷新」，别的程序新建的文件出现', async () => {
  writeFileSync(inRepo('assignment-01/新文件.py'), 'print(1)\n')
  writeFileSync(inRepo('assignment-01/data/out.txt'), 'hi\n')
  const button = page.getByRole('button', { name: '刷新文件列表' })
  await button.click()
  await expect(button).toBeDisabled()
  await expect(button.locator('svg')).toHaveAttribute('class', /spinning/)
  await page.screenshot({ path: 'test-results/file-tree-2-refreshing.png', animations: 'disabled' })
  await expect(toast('文件列表已刷新')).toBeVisible()
  await expect(button).toBeEnabled()
  // 刷新时焦点留在按钮上（不掉到 body，文件栏里照常能 ⌘V 粘贴）
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('刷新文件列表')
  await expect(button.locator('svg')).not.toHaveAttribute('class', /spinning/)
  await expect(row('新文件.py')).toHaveAttribute('aria-description', '新文件')
  // 收起的文件夹里的也读进来了
  await row('data').click()
  await expect(row('out.txt')).toHaveAttribute('aria-description', '新文件')
})

test('右键文件夹「新建文件」：只打开一个菜单，建在这个文件夹里并打开', async () => {
  await row('data').click({ button: 'right' })
  await expect(openMenus()).toHaveCount(1)
  await expect(menuItem('新建文件夹')).toBeVisible()
  await expect(openMenus()).toHaveCSS('opacity', '1')
  await page.screenshot({ path: 'test-results/file-tree-3-folder-menu.png', animations: 'disabled' })
  await menuItem('新建文件').click()
  const modal = page.locator('.ant-modal').filter({ hasText: '新建文件' })
  await expect(modal.getByText('位置：assignment-01/data/')).toBeVisible()
  await modal.getByRole('textbox').fill('笔记.md')
  await modal.getByRole('button', { name: '确定' }).click()
  await expect(modal).toHaveCount(0)
  expect(existsSync(inRepo('assignment-01/data/笔记.md'))).toBe(true)
  await expect(row('笔记.md')).toHaveAttribute('aria-description', '新文件')
  await expect(page.getByRole('tab', { name: '笔记.md' })).toHaveAttribute('aria-selected', 'true')
  // 文件行的右键菜单没有新建
  await row('README.md').click({ button: 'right' })
  await expect(openMenus()).toHaveCount(1)
  await expect(menuItem('重命名')).toBeVisible()
  await expect(menuItem('新建文件')).toHaveCount(0)
  // 在打开的菜单里再右键：不会换成空白处的「新建」菜单
  await menuItem('重命名').click({ button: 'right' })
  await expect(openMenus()).toHaveCount(1)
  await expect(menuItem('重命名')).toBeVisible()
  await expect(menuItem('新建文件')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)
})

test('右键空白处、作业文件夹那一行：新建在作业文件夹里', async () => {
  const scroll = page.getByRole('tree', { name: 'assignment-01 的文件' }).locator('xpath=..')
  const box = (await scroll.boundingBox())!
  await scroll.click({ button: 'right', position: { x: 24, y: box.height - 12 } })
  await expect(openMenus()).toHaveCount(1)
  await menuItem('新建文件夹').click()
  const modal = page.locator('.ant-modal').filter({ hasText: '新建文件夹' })
  await expect(modal.getByText('位置：assignment-01/')).toBeVisible()
  await modal.getByRole('textbox').fill('figures')
  await modal.getByRole('textbox').press('Enter')
  await expect(modal).toHaveCount(0)
  expect(statSync(inRepo('assignment-01/figures')).isDirectory()).toBe(true)
  await expect(row('figures')).toBeVisible()

  await page.getByRole('tree', { name: 'assignment-01 的文件' }).getByText('assignment-01', { exact: true }).click({ button: 'right' })
  await expect(openMenus()).toHaveCount(1)
  await expect(menuItem('新建文件')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)
})

test('右键「添加到 .gitignore」：文件不再是新文件；提交过的不能加；下次提交带上 .gitignore，.DS_Store 不提交', async () => {
  await row('README.md').click({ button: 'right' })
  await menuItem('添加到 .gitignore').click()
  await expect(toast('「README.md」已经提交过了，加到 .gitignore 也不会把它从作业库里去掉')).toBeVisible()
  await expect(openMenus()).toHaveCount(0)

  await expect(page.getByRole('checkbox', { name: '选择 assignment-01/新文件.py' })).toBeVisible()
  await row('新文件.py').click({ button: 'right' })
  await menuItem('添加到 .gitignore').click()
  await expect(toast('已把「新文件.py」添加到 .gitignore，提交作业时会一起提交这条规则')).toBeVisible()
  await expect(row('新文件.py')).not.toHaveAttribute('aria-description', /.+/)
  expect(readFileSync(inRepo('.gitignore'), 'utf8')).toBe('*.log\n/assignment-01/新文件.py\n')
  // 提交面板：新文件.py 没了，仓库根目录的 .gitignore 默认勾选，并说明会一起提交
  await expect(page.getByRole('checkbox', { name: '选择 assignment-01/新文件.py' })).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: '选择 .gitignore' })).toBeChecked()
  await expect(page.getByText('忽略规则，会和作业一起提交')).toBeVisible()

  // Finder 放进来的 .DS_Store：刷新后也不出现在提交面板里
  writeFileSync(inRepo('assignment-01/.DS_Store'), 'x')
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await expect(toast('文件列表已刷新').first()).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '选择 assignment-01/.DS_Store' })).toHaveCount(0)
  await page.screenshot({ path: 'test-results/file-tree-4-submit-rules.png', animations: 'disabled' })

  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 30_000 })
  // .gitignore 在作业前面单独提交（撤回作业时不连规则一起撤回），一起推送
  const files = git(repo, '-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort()
  expect(files).toEqual(['assignment-01/data/out.txt', 'assignment-01/data/笔记.md', 'assignment-01/data/草稿.md'])
  expect(git(repo, 'show', '--name-only', '--format=%s', 'HEAD~1').trim()).toBe('更新忽略规则（.gitignore）\n\n.gitignore')
  expect(git(repo, 'show', 'HEAD:.gitignore')).toBe('*.log\n/assignment-01/新文件.py\n.DS_Store\n')
  expect(git(repo, 'status', '--porcelain', '--untracked-files=all')).toBe('')
})

test('从课程卡片点开文件夹里改过的文件：展开它所在的文件夹，别的有改动的文件夹照样收起', async () => {
  writeFileSync(inRepo('assignment-01/data/新草稿.md'), '草稿\n')
  writeFileSync(inRepo('assignment-01/figures/图.txt'), 'x\n')
  await nav(page, '课程管理').click()
  const card = page.getByRole('article', { name: '2026-TREE' })
  // 文件是直接写到磁盘上的：同步一下，卡片重新读改动
  await card.getByRole('button', { name: '立即同步' }).click()
  await expect(card.getByText(/有 2 个文件改了还没提交/)).toBeVisible({ timeout: 30_000 })
  await card.getByRole('button', { name: '查看是哪些' }).click()
  await card.getByRole('button', { name: /^assignment-01\/data\/新草稿\.md/ }).click()
  await expect(page.getByRole('tab', { name: '新草稿.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(row('data')).toHaveAttribute('aria-expanded', 'true')
  await expect(row('新草稿.md')).toBeVisible()
  await expect(row('figures')).toHaveAttribute('aria-expanded', 'false')
  await expect(row('figures')).toHaveAttribute('aria-description', '里面有改动')
})
