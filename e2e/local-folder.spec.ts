// 课程的本地存放位置（离线）：用电脑上已有的仓库添加课程、移除时不删你的文件夹、下载到自己选的文件夹、改默认存放目录、把已有课程换成你的仓库。
// 本地裸仓库扮演 GitHub 上的作业库 / 课程库（url.insteadOf），GitHub API 指向不可达的地址；选择文件夹的系统对话框在测试里换成固定路径。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchApp, nav, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-TEST.git'
const STUDENT_SSH = 'git@github.com:e2e-student/2026-TEST.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-TEST.git'

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'local-folder-'))
const userData = join(root, 'userData')
const upstreamBare = join(root, 'upstream.git')
const originBare = join(root, 'origin.git')
const teacherWork = join(root, 'teacher')
const gitconfig = join(root, 'gitconfig')
/** 用户自己在终端里 clone 的作业库 */
const myParent = join(root, 'my-homework')
const myRepo = join(myParent, '2026-TEST')

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } }).trim()

let launched: LaunchedApp
let page: Page

/** 下一次「选择文件夹」对话框直接返回 folder */
async function pickNext(folder: string): Promise<void> {
  await launched.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
  }, folder)
}

test.beforeAll(async () => {
  writeFileSync(
    gitconfig,
    `[user]\n\tname = E2E Student\n\temail = e2e@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${originBare}"]\n\tinsteadOf = ${STUDENT_URL}\n\tinsteadOf = ${STUDENT_SSH}\n[url "${upstreamBare}"]\n\tinsteadOf = ${TEACHER_URL}\n`
  )
  git(root, 'init', '-q', '--bare', '-b', 'main', upstreamBare)
  git(root, 'init', '-q', '-b', 'main', teacherWork)
  git(teacherWork, 'remote', 'add', 'origin', upstreamBare)
  mkdirSync(join(teacherWork, 'assignment-01'), { recursive: true })
  writeFileSync(join(teacherWork, 'assignment-01', 'README.md'), '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n')
  git(teacherWork, 'add', '-A')
  git(teacherWork, 'commit', '-qm', 'Publish assignment 01')
  git(teacherWork, 'push', '-q', 'origin', 'HEAD:main')
  git(root, 'clone', '-q', '--bare', upstreamBare, originBare)
  // 用户自己的仓库：SSH 地址的 origin，还有一个没提交的草稿
  mkdirSync(myParent)
  git(myParent, 'clone', '-q', STUDENT_URL, myRepo)
  git(myRepo, 'remote', 'set-url', 'origin', STUDENT_SSH)
  writeFileSync(join(myRepo, 'draft.md'), '还没写完\n')

  launched = await launchApp({ userData, env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('用电脑上已有的仓库添加课程：不下载、不改它的 origin，草稿还在', async () => {
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByLabel('粘贴你的作业库链接').fill(STUDENT_URL)
  await page.getByRole('button', { name: /^下一步/ }).click()
  await page.getByLabel('课程库链接').fill(TEACHER_URL)
  // 选上一级文件夹也认得出里面的仓库
  await pickNext(myParent)
  await page.getByRole('button', { name: '选择文件夹…' }).click()
  await expect(page.getByText(/用你电脑上已有的这个仓库（分支 main，1 个未提交的修改会保留）/)).toBeVisible()
  await page.screenshot({ path: 'test-results/local-folder-1-plan.png', animations: 'disabled' })
  await page.getByRole('button', { name: '开始下载' }).click()
  await page.getByText(/已添加，发现 \d+ 个作业/).waitFor({ timeout: 60_000 })
  await expect(page.getByText('使用你的仓库')).toBeVisible()
  await page.getByRole('button', { name: '完成' }).click()

  await expect(page.getByText('你的仓库', { exact: true })).toBeVisible()
  expect(git(myRepo, 'config', '--get', 'remote.origin.url')).toBe(STUDENT_SSH)
  expect(git(myRepo, 'config', '--get', 'remote.upstream.url')).toBe(TEACHER_URL)
  expect(existsSync(join(myRepo, 'draft.md'))).toBe(true)
  expect(existsSync(join(userData, 'repos', 'e2e-student__2026-TEST'))).toBe(false)
  await page.screenshot({ path: 'test-results/local-folder-2-card.png', animations: 'disabled' })
})

test('移除用你自己文件夹的课程：不提供删除，文件夹原样保留', async () => {
  // 打开着它的作业时去移除：之后点「作业看板」是看板主页，不会回到已经没了的作业（#50）
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: 'assignment-01' }).first().click()
  await expect(page.getByRole('button', { name: '返回看板' })).toBeVisible()
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: /移除/ }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(/用的是你自己的文件夹/)).toBeVisible()
  await expect(dialog.getByText('同时把本地副本移到废纸篓')).toHaveCount(0)
  await dialog.getByRole('button', { name: '移除课程' }).click()
  await expect(page.getByText('你的仓库', { exact: true })).toHaveCount(0)
  await nav(page, '作业看板').click()
  await expect(page.getByRole('banner').getByRole('heading', { name: '作业看板', exact: true })).toBeVisible()
  await nav(page, '课程管理').click()
  expect(existsSync(join(myRepo, '.git'))).toBe(true)
  expect(existsSync(join(myRepo, 'draft.md'))).toBe(true)
})

test('选一个普通文件夹：下载到里面以仓库名命名的子文件夹；选错的文件夹不能开始', async () => {
  const picked = join(root, 'picked')
  mkdirSync(picked)
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByLabel('粘贴你的作业库链接').fill(STUDENT_URL)
  await page.getByRole('button', { name: /^下一步/ }).click()
  await page.getByLabel('课程库链接').fill(TEACHER_URL)
  // 别的仓库（老师的工作区）：报错，不能开始下载
  await pickNext(teacherWork)
  await page.getByRole('button', { name: '选择文件夹…' }).click()
  await expect(page.getByRole('alert').filter({ hasText: '另一个仓库' })).toBeVisible()
  await expect(page.getByRole('button', { name: '开始下载' })).toBeDisabled()
  await expect(page.getByText(/选的文件夹不能用/)).toBeVisible()
  // 「用默认位置」清掉错误
  await page.getByRole('button', { name: '用默认位置' }).click()
  await expect(page.getByRole('alert').filter({ hasText: '另一个仓库' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '开始下载' })).toBeEnabled()

  await pickNext(picked)
  await page.getByRole('button', { name: '选择文件夹…' }).click()
  await expect(page.getByText('会下载到这个文件夹。')).toBeVisible()
  await page.getByRole('button', { name: '开始下载' }).click()
  await page.getByText(/已添加，发现 \d+ 个作业/).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: '完成' }).click()
  expect(existsSync(join(picked, '2026-TEST', '.git'))).toBe(true)
  expect(existsSync(join(picked, '2026-TEST', '2026-TEST'))).toBe(false)
  expect(existsSync(join(userData, 'repos', 'e2e-student__2026-TEST'))).toBe(false)

  // 移除（不删文件夹），给后面的测试腾地方
  await page.getByRole('button', { name: /移除/ }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: '移除课程' }).click()
  await expect(page.getByRole('heading', { name: '2026-TEST' })).toHaveCount(0)
})

test('改默认存放目录：之后添加的课程放在那里；可以改回来', async () => {
  const dest = join(root, 'all-courses')
  mkdirSync(dest)
  await nav(page, '设置').click()
  const section = page.getByRole('region', { name: '存储位置' })
  await pickNext(dest)
  await section.getByRole('button', { name: '更改默认位置…' }).click()
  await expect(section.getByText(dest.replace(/^\/Users\/[^/]+/, '~'))).toBeVisible()
  await expect(section.getByRole('button', { name: '改回应用自带的位置' })).toBeVisible()

  // 默认位置添加一门课，再把它换成你的仓库
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByLabel('粘贴你的作业库链接').fill(STUDENT_URL)
  await page.getByRole('button', { name: /^下一步/ }).click()
  await page.getByLabel('课程库链接').fill(TEACHER_URL)
  await expect(page.getByText('默认位置')).toBeVisible()
  await page.getByRole('button', { name: '开始下载' }).click()
  await page.getByText(/已添加，发现 \d+ 个作业/).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: '完成' }).click()
  expect(existsSync(join(dest, 'e2e-student__2026-TEST', '.git'))).toBe(true)

  await nav(page, '设置').click()
  await section.getByRole('button', { name: '改回应用自带的位置' }).click()
  await expect(section.getByRole('button', { name: '改回应用自带的位置' })).toHaveCount(0)
})

test('把已添加的课程换成你电脑上已有的仓库（不搬文件，原来的文件夹还在）', async () => {
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: /编辑/ }).first().click()
  const dialog = page.getByRole('dialog')
  await pickNext(myRepo)
  await dialog.getByRole('button', { name: '换成已有文件夹…' }).click()
  await expect(dialog.getByText(/原来的文件夹不动/)).toBeVisible()
  await dialog.getByRole('button', { name: '改用这个文件夹' }).click()
  await expect(page.getByText(/已改为使用你的文件夹/)).toBeVisible()
  await expect(page.getByText('你的仓库', { exact: true })).toBeVisible()
  expect(existsSync(join(root, 'all-courses', 'e2e-student__2026-TEST', '.git'))).toBe(true)
  expect(git(myRepo, 'config', '--get', 'remote.origin.url')).toBe(STUDENT_SSH)
  await page.screenshot({ path: 'test-results/local-folder-3-relocated.png', animations: 'disabled' })
})
