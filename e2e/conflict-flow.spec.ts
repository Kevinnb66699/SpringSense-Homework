// 冲突解决的端到端流程（离线）：用本地裸仓库扮演"课程库/作业库"，通过 git 的 url.insteadOf 让应用以为它们在 GitHub 上；
// GitHub API 指向一个不可达的本地端口（SPRINGSENSE_GITHUB_API_BASE），添加课程时识别不了 fork，手动填课程库照样完成。
// 覆盖：添加课程（手动课程库）、提交、老师更新导致 merge 冲突 → 保留我的 → 完成合并；
//      未提交修改导致 stash 冲突（启动时自动刷新触发，结果和 notice 出现在顶栏刷新弹层里）→ 采用更新后的版本 → 恢复修改；
//      推送被拒 → 查看详情里有 git 的原始输出。
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, type LaunchedApp } from './app'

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
/** 不可达的 GitHub API 地址：占一个本地端口再关掉 */
let unreachableGithub = ''
// 测试窗口常在别的窗口后面，动画会被节流停在半路：截图时快进到结束
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/conflict-${name}.png`, animations: 'disabled' })

async function freeLocalUrl(): Promise<string> {
  const server = createServer()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  await new Promise((r) => server.close(r))
  return `http://127.0.0.1:${port}`
}

async function start(autoRefresh: boolean): Promise<void> {
  launched = await launchApp({
    userData,
    env: {
      GIT_CONFIG_GLOBAL: gitconfig,
      SPRINGSENSE_GITHUB_API_BASE: unreachableGithub,
      ...(autoRefresh ? {} : { SPRINGSENSE_NO_AUTO_REFRESH: '1' })
    }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
}

test.beforeAll(async () => {
  writeFileSync(
    gitconfig,
    `[user]\n\tname = E2E Student\n\temail = e2e@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${originBare}"]\n\tinsteadOf = ${STUDENT_URL}\n[url "${upstreamBare}"]\n\tinsteadOf = ${TEACHER_URL}\n` +
      // 默认老师组织下的同名课程库：指向一个不存在的本地目录（找不到，也不访问 GitHub）
      `[url "${join(root, 'no-such-org')}/"]\n\tinsteadOf = https://github.com/SpringSense-Innovation-Institute/\n`
  )
  git(root, 'init', '-q', '--bare', '-b', 'main', upstreamBare)
  git(root, 'init', '-q', '-b', 'main', teacherWork)
  git(teacherWork, 'remote', 'add', 'origin', upstreamBare)
  teacherWrites(README, '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：原题目\n', 'Publish assignment 02')
  git(root, 'clone', '-q', '--bare', upstreamBare, originBare)
  unreachableGithub = await freeLocalUrl()
  await start(false)
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('添加课程（连不上 GitHub API，手动填写课程库）', async () => {
  // 识别结果说明请求发到了不可达的地址（默认老师组织下的同名课程库也指向不存在的本地目录，不访问 GitHub）
  // 没有 Token 时示例是 SSH 链接（HTTPS 链接要先设置 Token）
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await expect(page.getByLabel('粘贴你的作业库链接')).toHaveAttribute('placeholder', /^git@github\.com:你的用户名\//)
  await page.getByRole('dialog').getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await addCourseViaUi(page, STUDENT_URL, TEACHER_URL, /无法连接 GitHub/)
})

test('学生改了老师的 README 并提交', async () => {
  await nav(page, '作业看板').click()
  await page.getByText('assignment-02').first().click()
  await expect(page.getByText('文件', { exact: true })).toBeVisible()
  writeFileSync(join(repo, README), '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：学生的答案写在这里\n')
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await page.getByRole('tab', { name: /^提交/ }).click()
  await expect(page.locator('.ant-checkbox-wrapper').filter({ hasText: /全选/ })).toBeVisible()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 30_000 })
})

test('推送成功后「在 GitHub 上查看」打开作业文件夹，点 sha 打开这次提交（系统浏览器由桩代替）', async () => {
  await launched.app.evaluate(({ shell }) => {
    const g = globalThis as { __ssOpened?: string[] }
    g.__ssOpened = []
    shell.openExternal = (async (url: string) => void g.__ssOpened!.push(url)) as typeof shell.openExternal
  })
  const opened = (): Promise<string[]> => launched.app.evaluate(() => (globalThis as { __ssOpened?: string[] }).__ssOpened ?? [])
  await page.getByRole('button', { name: '在 GitHub 上查看', exact: true }).click()
  await expect.poll(opened).toEqual(['https://github.com/e2e-student/2026-TEST/tree/main/assignment-02'])
  const sha = git(repo, 'rev-parse', 'HEAD').trim()
  await page.getByRole('button', { name: sha.slice(0, 7), exact: true }).click()
  await expect.poll(opened).toEqual(['https://github.com/e2e-student/2026-TEST/tree/main/assignment-02', `https://github.com/e2e-student/2026-TEST/commit/${sha}`])
  // 卡片还在，「知道了」照常收起
  await page.getByRole('button', { name: '知道了', exact: true }).click()
  await expect(page.getByText(/已提交到你的作业库/)).toHaveCount(0)
})

test('老师更新同一行 → 刷新 → merge 冲突 → 保留我的 → 完成合并', async () => {
  teacherWrites(README, '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：老师修订后的题目\n', 'Update assignment 02')
  teacherWrites('assignment-03/README.md', '# 作业 3\n\n截止时间：2099 年 2 月 1 日\n', 'Publish assignment 03')
  await nav(page, '作业看板').click()
  await page.getByRole('banner').getByRole('button', { name: /^刷新/ }).click()
  await expect(page.getByRole('button', { name: '去解决' }).first()).toBeVisible({ timeout: 30_000 })
  await shot('01-banner')
  await page.getByRole('button', { name: '去解决' }).first().click()
  await expect(page.getByText(/拉取 .* 课程库更新时，有 1 个文件/)).toBeVisible()
  await shot('02-merge-conflict')
  await page.getByRole('button', { name: '保留我的', exact: true }).click()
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
  // 学生未提交的文件和老师新增的文件同名 → 合并前改名另存，结果里带 notice
  writeFileSync(join(repo, 'assignment-03/answer.md'), '我自己的答案\n')
  teacherWrites('assignment-03/answer.md', '老师给的答题模板\n', 'Add answer template')
  teacherWrites(README, '# 作业 2\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：老师第二次修订\n', 'Update assignment 02 again')
  await start(true)
  await expect(page.getByRole('button', { name: '去解决' }).first()).toBeVisible({ timeout: 30_000 })
  // 启动时的自动刷新：notice 用警告提示显示，冲突和 notice 都列在顶栏刷新按钮的弹层里
  const renamed = /你的文件已改名为 assignment-03\/answer（我的）\.md/
  const toast = page.locator('.ss-toast').filter({ hasText: renamed })
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: '关闭提示' }).click()
  await page.getByRole('banner').getByRole('button', { name: /1 门课需要处理/ }).click()
  const popover = page.getByRole('dialog', { name: '刷新结果' })
  await expect(popover.getByText(/课程库的更新和你的修改冲突（1 个文件）/)).toBeVisible()
  await expect(popover.getByText(renamed)).toBeVisible()
  // 弹出动画的第一步由脚本驱动，截图前等它播完
  await expect(page.locator('.ant-popover', { has: popover })).not.toHaveClass(/ant-zoom-big/)
  await shot('03a-refresh-popover')
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await page.getByRole('button', { name: '去解决' }).first().click()
  // 第一步：已提交的答案与老师的修订冲突（未提交的修改此时被安全暂存）
  await expect(page.getByText(/拉取 .* 课程库更新时，有 1 个文件/)).toBeVisible()
  await page.getByRole('button', { name: '采用课程库的', exact: true }).click()
  await page.getByRole('button', { name: '完成合并' }).click()
  // 第二步：恢复未提交的修改时与更新后的版本冲突
  await expect(page.getByRole('status').filter({ hasText: /恢复你之前未提交的修改时/ }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /放弃这次合并/ })).toHaveCount(0)
  await shot('03-stash-conflict')
  await page.getByRole('button', { name: '保留我的', exact: true }).click()
  await page.getByRole('button', { name: '完成合并' }).click()
  await expect(page.getByText('已恢复你的修改')).toBeVisible()
  expect(readFileSync(join(repo, README), 'utf8')).toContain('学生还没提交的新答案')
  expect(readFileSync(join(repo, 'assignment-02/notes.md'), 'utf8')).toBe('未提交的笔记\n')
  expect(git(repo, 'stash', 'list')).toBe('')
  expect(git(repo, '-c', 'core.quotePath=false', 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([
    ' M assignment-02/README.md',
    '?? assignment-02/notes.md',
    '?? assignment-03/answer（我的）.md'
  ])
  expect(readFileSync(join(repo, 'assignment-03/answer（我的）.md'), 'utf8')).toBe('我自己的答案\n')
  expect(readFileSync(join(repo, 'assignment-03/answer.md'), 'utf8')).toBe('老师给的答题模板\n')
  expect(git(repo, 'show', 'HEAD:' + README)).toContain('老师第二次修订')
  await shot('04-resolved')
})

test('推送被拒 → 查看详情：技术详情里是 git push 的原始输出', async () => {
  const hook = join(originBare, 'hooks', 'pre-receive')
  writeFileSync(hook, '#!/bin/sh\necho "E2E hook: push declined for testing" >&2\nexit 1\n')
  chmodSync(hook, 0o755)
  await nav(page, '作业看板').click()
  await page.getByText('assignment-02').first().click()
  await page.getByRole('tab', { name: /^提交/ }).click()
  await page.getByRole('button', { name: /提交并推送/ }).click()
  await expect(page.getByText(/已经提交在这台电脑上，但没能推送到 GitHub/)).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: '查看详情' }).first().click()
  const dialog = page.getByRole('dialog').filter({ hasText: '技术详情' })
  await dialog.getByRole('button', { name: /技术详情/ }).click()
  await expect(dialog.getByText('$ git push origin refs/heads/main:refs/heads/main', { exact: true })).toBeVisible()
  // 原始输出那一行（标题和说明里是翻译过的一句话）
  await expect(dialog.getByText(/^remote: E2E hook: push declined for testing/)).toBeVisible()
  await expect(dialog.getByText(/pre-receive hook declined/)).toBeVisible()
  // --progress 用回车刷新的进度只留最后一次，不会连成「Counting objects: 3% …Counting objects: 6% …」一长行
  await expect(dialog.getByText(/^Counting objects: 100% \(\d+\/\d+\), done\.$/)).toBeVisible()
  await shot('05-push-detail')
})
