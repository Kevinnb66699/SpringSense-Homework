// 课程卡片上「还没交上去的改动」（离线）：用本地裸仓库扮演课程库 / 作业库（课程直接写进配置，不走添加流程）。
// 覆盖：卡片说清楚几个文件没提交、几次提交没推送且老师看不到 → 「查看是哪些」列出文件和状态、没推送的提交
//      → 点文件在作业里打开（已删除的打开版本历史）→「去推送」到作业的「提交」里重试推送 → 合并进来的老师的提交不算没推送
//      → 同步冲突中只列我的文件、提示先去解决 → 手动合并完成后，合并提交里写的答案算没推送，推送之后才不提。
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
  // 这门课有我的提交没推送：任何一个作业的「提交」里都提示；没推送的是作业 1 的提交，这里不说是这个作业的
  await expect(page.getByText('有 1 次提交还没推送到 GitHub')).toBeVisible()
  await expect(page.getByText(/这门课还有这次提交不在这个作业里，只在这台电脑上、老师还看不到；点「重试推送」会一起上传。/)).toBeVisible()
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

  // 刚才打开着作业 1：点「作业看板」先回到它，再回看板
  await nav(page, '作业看板').click()
  await page.getByRole('button', { name: '返回看板' }).click()
  await page.getByText('作业 3').first().click()
  await expect(page.getByTitle('作业 3（assignment-03）')).toBeVisible()
  await expect(page.getByText(/提交还没推送到 GitHub/)).toHaveCount(0)
})

test('同步冲突：冲突中只列我的文件；手动合并完成后，合并里写的答案还没推送，推送之后才不提', async () => {
  // 老师也发了一份 assignment-01/答案.md（和我已经推送的那份冲突），顺带改了作业 1 的说明、发布了作业 4
  await fx.teacherCommit(
    {
      'assignment-01/答案.md': '老师给的答题模板\n',
      'assignment-01/README.md': '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n\n补充说明\n',
      'assignment-04/README.md': '# 作业 4\n\n截止时间：2099 年 4 月 1 日 21:00\n'
    },
    'Teacher update'
  )
  await nav(page, '课程管理').click()
  await card().getByRole('button', { name: '立即同步' }).click()
  await expect(card().getByRole('button', { name: '去解决' })).toBeVisible({ timeout: 30_000 })
  // 合并带进来的老师的两个文件不算我改的；「查看是哪些」在整句话后面
  await expect(card()).toContainText('有 3 个文件改了还没提交；还有被自动暂存、尚未恢复的修改查看是哪些')
  await card().getByRole('button', { name: '查看是哪些' }).click()
  const files = card().getByRole('region', { name: '改了还没提交的文件' })
  await expect(files.getByText('3 个')).toBeVisible()
  await expect(files.getByRole('button', { name: /^assignment-01\/答案\.md\s*有冲突$/ })).toBeVisible()
  await expect(files.getByText('assignment-01/README.md')).toHaveCount(0)
  await expect(files.getByText('assignment-04/README.md')).toHaveCount(0)
  await expect(files.getByText(/这门课有冲突还没解决，先点右上角的「去解决」，处理完才能提交。/)).toBeVisible()
  await expect(files.getByText(/提交并推送/)).toHaveCount(0)
  await shot('04-conflict')

  // 手动合并：两边都不要原样，写成新的内容
  await card().getByRole('button', { name: '去解决' }).click()
  await page.getByRole('button', { name: '手动编辑' }).click()
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('第一版，按老师的模板重新整理\n')
  await page.getByRole('button', { name: '保存并标记为已解决' }).click()
  await page.getByRole('button', { name: '完成合并' }).click()
  await expect(page.getByText('合并完成', { exact: true })).toBeVisible()
  // 完成后自动回到课程管理（等它回去，再点导航会和返回撞在一起）
  await expect(page.getByRole('banner').getByRole('heading', { name: '解决冲突' })).toHaveCount(0)

  // 合并提交里的答案只在这台电脑上：卡片、列表、作业的「提交」里都说没推送
  await expect(card()).toContainText('有 4 个文件改了还没提交；1 次提交还没推送到 GitHub，老师还看不到')
  await card().getByRole('button', { name: '查看是哪些' }).click()
  const commits = card().getByRole('region', { name: '还没推送的提交' })
  await expect(commits.getByText(/合并课程库更新/)).toBeVisible()
  await shot('05-resolved-unpushed')
  await commits.getByRole('button', { name: /去推送/ }).click()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(page.getByText('有 1 次提交还没推送到 GitHub')).toBeVisible()
  await page.getByRole('button', { name: '重试推送' }).click()
  await expect(page.getByText('有 1 次提交还没推送到 GitHub')).toHaveCount(0, { timeout: 30_000 })
  expect(await git(fx.originBare, ['show', 'main:assignment-01/答案.md'])).toBe('第一版，按老师的模板重新整理\n')

  await nav(page, '课程管理').click()
  await expect(card()).toContainText('有 4 个文件改了还没提交')
  await expect(card()).not.toContainText('还没推送')
})
