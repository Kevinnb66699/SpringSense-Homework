// 冲突解决的端到端流程（离线）：用本地裸仓库扮演"课程库/作业库"，通过 git 的 url.insteadOf 让应用以为它们在 GitHub 上。
// 覆盖：添加课程（手动课程库）、提交、老师更新导致 merge 冲突 → 保留我的 → 完成合并；
//      未提交修改导致 stash 冲突（启动时自动刷新触发）→ 采用更新后的版本 → 恢复修改。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchApp, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-TEST.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-TEST.git'
const COURSE_ID = 'e2e-student__2026-TEST'
const README = 'assignment-02/README.md'

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-conflict-'))
const userData = join(root, 'userData')
const upstreamBare = join(root, 'upstream.git')
const originBare = join(root, 'origin.git')
const teacherWork = join(root, 'teacher')
const gitconfig = join(root, 'gitconfig')
const repo = join(userData, 'repos', COURSE_ID)

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } })

function teacherWrites(file: string, content: string, message: string): void {
  mkdirSync(join(teacherWork, file, '..'), { recursive: true })
  writeFileSync(join(teacherWork, file), content)
  git(teacherWork, 'add', '-A')
  git(teacherWork, 'commit', '-qm', message)
  git(teacherWork, 'push', '-q', 'origin', 'HEAD:main')
}

let launched: LaunchedApp
let page: Page
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/conflict-${name}.png` })

async function start(autoRefresh: boolean): Promise<void> {
  launched = await launchApp({
    userData,
    env: { GIT_CONFIG_GLOBAL: gitconfig, ...(autoRefresh ? {} : { SPRINGSENSE_NO_AUTO_REFRESH: '1' }) }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
}

test.beforeAll(async () => {
  writeFileSync(
    gitconfig,
    `[user]\n\tname = E2E Student\n\temail = e2e@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${originBare}"]\n\tinsteadOf = ${STUDENT_URL}\n[url "${upstreamBare}"]\n\tinsteadOf = ${TEACHER_URL}\n`
  )
  git(root, 'init', '-q', '--bare', '-b', 'main', upstreamBare)
  git(root, 'init', '-q', '-b', 'main', teacherWork)
  git(teacherWork, 'remote', 'add', 'origin', upstreamBare)
  teacherWrites(README, '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：原题目\n', 'Publish assignment 02')
  git(root, 'clone', '-q', '--bare', upstreamBare, originBare)
  await start(false)
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('添加课程（非 fork，手动填写课程库）', async () => {
  await page.getByRole('menuitem', { name: '课程管理' }).click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByPlaceholder(/github.com\/你的用户名/).fill(STUDENT_URL)
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByPlaceholder(/例如 https:\/\/github.com\/SpringSense/).fill(TEACHER_URL)
  await page.getByRole('button', { name: '开始添加' }).click()
  await expect(page.getByText(/已添加，发现 \d+ 个作业/)).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: '完成' }).click()
})

test('学生改了老师的 README 并提交', async () => {
  await page.getByRole('menuitem', { name: '作业看板' }).click()
  await page.getByText('assignment-02').first().click()
  await expect(page.getByText('文件', { exact: true })).toBeVisible()
  writeFileSync(join(repo, README), '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：学生的答案写在这里\n')
  await page.locator('button:has(.anticon-reload)').nth(1).click() // 文件树刷新（第 1 个是顶栏全局刷新）
  await page.getByRole('tab', { name: '提交' }).click()
  await expect(page.locator('.ant-checkbox-wrapper').filter({ hasText: /全选/ })).toBeVisible()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 30_000 })
})

test('老师更新同一行 → 刷新 → merge 冲突 → 保留我的 → 完成合并', async () => {
  teacherWrites(README, '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：老师修订后的题目\n', 'Update assignment 02')
  teacherWrites('assignment-03/README.md', '# 作业 3\n\n截止时间：2099 年 2 月 1 日\n', 'Publish assignment 03')
  await page.getByRole('menuitem', { name: '作业看板' }).click()
  await page.getByRole('button', { name: /刷新/ }).first().click()
  await expect(page.getByRole('button', { name: '去解决' })).toBeVisible({ timeout: 30_000 })
  await shot('01-banner')
  await page.getByRole('button', { name: '去解决' }).click()
  await expect(page.getByText(/拉取 .* 课程库更新时，有 1 个文件/)).toBeVisible()
  await shot('02-merge-conflict')
  await page.getByRole('button', { name: '保留我的' }).click()
  await page.getByRole('button', { name: '完成合并' }).click()
  await expect(page.getByText('合并完成')).toBeVisible()
  expect(readFileSync(join(repo, README), 'utf8')).toContain('学生的答案')
  expect(existsSync(join(repo, 'assignment-03/README.md'))).toBe(true)
  expect(git(repo, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
  expect(git(repo, 'status', '--porcelain')).toBe('')
})

test('已提交的答案 + 未提交修改 + 老师又改同一行 → 重启自动刷新 → 先 merge 冲突，再 stash 冲突', async () => {
  await launched.app.close()
  writeFileSync(join(repo, README), '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：学生还没提交的新答案\n')
  writeFileSync(join(repo, 'assignment-02/notes.md'), '未提交的笔记\n')
  teacherWrites(README, '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：老师第二次修订\n', 'Update assignment 02 again')
  await start(true)
  await expect(page.getByRole('button', { name: '去解决' })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: '去解决' }).click()
  // 第一步：已提交的答案与老师的修订冲突（未提交的修改此时被安全暂存）
  await expect(page.getByText(/拉取 .* 课程库更新时，有 1 个文件/)).toBeVisible()
  await page.getByRole('button', { name: '采用课程库的' }).click()
  await page.getByRole('button', { name: '完成合并' }).click()
  // 第二步：恢复未提交的修改时与更新后的版本冲突
  await expect(page.locator('.ant-alert').getByText(/恢复你之前未提交的修改时/)).toBeVisible()
  await expect(page.getByRole('button', { name: /放弃这次合并/ })).toHaveCount(0)
  await shot('03-stash-conflict')
  await page.getByRole('button', { name: '保留我未提交的修改' }).click()
  await page.getByRole('button', { name: '完成合并' }).click()
  await expect(page.getByText('已恢复你的修改')).toBeVisible()
  expect(readFileSync(join(repo, README), 'utf8')).toContain('学生还没提交的新答案')
  expect(readFileSync(join(repo, 'assignment-02/notes.md'), 'utf8')).toBe('未提交的笔记\n')
  expect(git(repo, 'stash', 'list')).toBe('')
  expect(git(repo, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([' M assignment-02/README.md', '?? assignment-02/notes.md'])
  expect(git(repo, 'show', 'HEAD:' + README)).toContain('老师第二次修订')
  await shot('04-resolved')
})
