// 课程卡片上「还没交上去的改动」（离线）：用本地裸仓库扮演课程库 / 作业库（课程直接写进配置，不走添加流程）。
// 覆盖：卡片说清楚几个文件没提交、几次提交没推送且老师看不到 → 「查看是哪些」列出文件和状态、没推送的提交
//      → 点文件在作业里打开（已删除的打开版本历史）→「去推送」到作业的「提交」里重试推送 → 合并进来的老师的提交不算没推送。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal, type CourseFixture } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const STUDENT = {
  GIT_AUTHOR_NAME: 'Test Student',
  GIT_AUTHOR_EMAIL: 'student@example.com',
  GIT_COMMITTER_NAME: 'Test Student',
  GIT_COMMITTER_EMAIL: 'student@example.com'
}

let root = ''
let fx: CourseFixture
let course: Course
let launched: LaunchedApp
let page: Page
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/local-changes-${name}.png`, animations: 'disabled' })
const card = (): ReturnType<Page['locator']> => page.getByRole('article', { name: '2026-TEST' })

test.beforeAll(async () => {
  root = makeTempDir('local-changes-')
  const ctx = testContext(root)
  fx = await createCourseFixture(root, {
    'README.md': '# 2026-TEST\n',
    'assignment-01/README.md': '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n',
    'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n',
    'assignment-02/template.md': '答题模板\n'
  })
  course = await cloneFixtureCourse(ctx, fx)
  const cwd = course.localPath
  // 在终端里提交了作业 1，没推送
  writeLocal(course, { 'assignment-01/答案.md': '第一版\n' })
  await git(cwd, ['add', '-A'])
  await git(cwd, ['commit', '-m', '作业 1 第一版'], STUDENT)
  // 还没提交的：改了、新建、删除，还有一个不在作业文件夹里的
  writeLocal(course, { 'assignment-02/README.md': '# 作业 2\n\n我的思路\n', 'assignment-02/答案.md': '草稿\n', 'assignment-02/template.md': null, 'notes.txt': '随手记\n' })
  launched = await launchApp({ userData: join(root, 'userData'), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
  if (root) removeDir(root)
})

test('课程卡片：说清楚几个文件没提交、几次提交没推送，点开看是哪些', async () => {
  await nav(page, '课程管理').click()
  await expect(card().getByText('有 4 个文件改了还没提交；1 次提交还没推送到 GitHub，老师还看不到')).toBeVisible()
  await card().getByRole('button', { name: '查看是哪些' }).click()
  await expect(card().getByRole('button', { name: '收起' })).toHaveAttribute('aria-expanded', 'true')

  const files = card().getByRole('region', { name: '改了还没提交的文件' })
  await expect(files.getByText('4 个')).toBeVisible()
  await expect(files.getByRole('button', { name: /^assignment-02\/README\.md\s*已修改$/ })).toBeVisible()
  await expect(files.getByRole('button', { name: /^assignment-02\/答案\.md\s*新文件$/ })).toBeVisible()
  await expect(files.getByRole('button', { name: /^assignment-02\/template\.md\s*已删除$/ })).toBeVisible()
  // 不在作业文件夹里的文件列出来，但不能点
  await expect(files.getByText('notes.txt')).toBeVisible()
  await expect(files.getByRole('button', { name: /notes\.txt/ })).toHaveCount(0)

  const commits = card().getByRole('region', { name: '还没推送的提交' })
  await expect(commits.getByText('作业 1 第一版')).toBeVisible()
  await expect(commits.getByText(/这些提交只在这台电脑上，老师在 GitHub 上还看不到。/)).toBeVisible()
  await shot('01-expanded')
})

test('点文件：在作业里打开它；已删除的打开版本历史', async () => {
  await card().getByRole('button', { name: /^assignment-02\/答案\.md/ }).click()
  await expect(page.getByTitle('作业 2（assignment-02）')).toBeVisible()
  await expect(page.getByRole('tab', { name: '答案.md' })).toHaveAttribute('aria-selected', 'true')
  // 这门课有我的提交没推送：任何一个作业的「提交」里都提示，并说清楚
  await expect(page.getByText('有 1 次提交还没推送到 GitHub')).toBeVisible()
  await expect(page.getByText(/这次提交现在只在这台电脑上，老师还看不到。点「重试推送」上传到你的作业库。/)).toBeVisible()
  await shot('02-open-file')

  await nav(page, '课程管理').click()
  await card().getByRole('button', { name: '查看是哪些' }).click()
  await card().getByRole('button', { name: /^assignment-02\/template\.md/ }).click()
  await expect(page.getByText(/版本历史 · /)).toBeVisible()
  await page.getByRole('button', { name: '关闭版本历史' }).click()
})

test('去推送：打开提交改到的作业，在「提交」里重试推送，卡片上就不再说没推送', async () => {
  await nav(page, '课程管理').click()
  await card().getByRole('button', { name: '查看是哪些' }).click()
  await card().getByRole('button', { name: /去推送/ }).click()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await page.getByRole('button', { name: '重试推送' }).click()
  await expect(page.getByText('有 1 次提交还没推送到 GitHub')).toHaveCount(0, { timeout: 30_000 })
  expect((await git(fx.originBare, ['rev-parse', 'main'])).trim()).toBe((await git(course.localPath, ['rev-parse', 'HEAD'])).trim())

  await nav(page, '课程管理').click()
  await expect(card()).toContainText('有 4 个文件改了还没提交')
  await expect(card()).not.toContainText('还没推送')
  await card().getByRole('button', { name: '查看是哪些' }).click()
  await expect(card().getByRole('region', { name: '改了还没提交的文件' })).toBeVisible()
  await expect(card().getByRole('region', { name: '还没推送的提交' })).toHaveCount(0)
  await shot('03-pushed')
})

test('同步合并了老师的更新：老师的提交还没推送到作业库，但不算「老师还看不到」', async () => {
  await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n\n截止时间：2099 年 3 月 1 日 21:00\n' }, 'Publish 03')
  await nav(page, '课程管理').click()
  await card().getByRole('button', { name: '立即同步' }).click()
  await expect(card().getByText(/已同步/)).toBeVisible({ timeout: 30_000 })
  expect(existsSync(join(course.localPath, 'assignment-03/README.md'))).toBe(true)
  // 合并提交 + 老师的提交在本地、作业库里还没有
  expect((await git(course.localPath, ['rev-list', '--count', 'origin/main..HEAD'])).trim()).toBe('2')
  await expect(card()).toContainText('有 4 个文件改了还没提交')
  await expect(card()).not.toContainText('还没推送')

  await nav(page, '作业看板').click()
  await page.getByText('作业 3').first().click()
  await expect(page.getByTitle('作业 3（assignment-03）')).toBeVisible()
  await expect(page.getByText(/提交还没推送到 GitHub/)).toHaveCount(0)
})
