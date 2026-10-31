// 定时自动刷新的端到端流程（离线）：本地裸仓库扮演课程库 / 作业库（git 的 url.insteadOf），GitHub API 指向不可达的本地端口。
// SPRINGSENSE_AUTO_REFRESH_MINUTE_MS 让一"分钟"只有 200 毫秒（每 15 分钟 = 3 秒、每 30 分钟 = 6 秒），不用真等。
// 覆盖：设置页默认「每 30 分钟」并显示上次 / 下次刷新的时间，顶栏「上次刷新」的提示里有下次时间；关闭后老师发了新作业也不会自动拉；
//      改成每 15 分钟马上生效（已经超过间隔就马上刷新），之后到点自动拉到新作业；离线时不刷新，顶栏和设置页说在等联网；
//      拉取失败不弹提示，只在顶栏显示（「N 门课需要处理」和弹层里也有下次时间），恢复后下一次自动好；重启后设置还在。
// 主进程的 net.isOnline 固定为 true（离线那一步再改成 false）：测试机没联网也不影响，整个测试本来就不访问网络。
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-AUTO.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-AUTO.git'
const MINUTE_MS = 200

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-auto-refresh-'))
const userData = join(root, 'userData')
const upstreamBare = join(root, 'upstream.git')
const originBare = join(root, 'origin.git')
const teacherWork = join(root, 'teacher')
const gitconfig = join(root, 'gitconfig')

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } })

function teacherPublishes(dir: string, title: string): void {
  mkdirSync(join(teacherWork, dir), { recursive: true })
  writeFileSync(join(teacherWork, dir, 'README.md'), `# ${title}\n\n截止时间：2099 年 1 月 1 日 21:00\n`)
  git(teacherWork, 'add', '-A')
  git(teacherWork, 'commit', '-qm', `Publish ${dir}`)
  git(teacherWork, 'push', '-q', 'origin', 'HEAD:main')
}

let launched: LaunchedApp
let page: Page
let unreachableGithub = ''

async function freeLocalUrl(): Promise<string> {
  const server = createServer()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  await new Promise((r) => server.close(r))
  return `http://127.0.0.1:${port}`
}

async function start(): Promise<void> {
  launched = await launchApp({
    userData,
    env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_GITHUB_API_BASE: unreachableGithub, SPRINGSENSE_AUTO_REFRESH_MINUTE_MS: String(MINUTE_MS) }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await setOnline(true)
}

async function setOnline(online: boolean): Promise<void> {
  await launched.app.evaluate(({ net }, online) => {
    net.isOnline = () => online
  }, online)
}

const section = (): ReturnType<Page['getByRole']> => page.getByRole('region', { name: '自动刷新' })
const savedMinutes = (): unknown => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).autoRefreshMinutes
const card = (title: string): ReturnType<Page['getByRole']> => page.getByRole('button', { name: title, exact: true })
/** 警告和错误的轻提示（「已保存」这种成功提示不算） */
const problemToasts = (): ReturnType<Page['locator']> => page.locator('.ss-toast-icon-error, .ss-toast-icon-warning')

async function choose(label: RegExp): Promise<void> {
  await nav(page, '设置').click()
  await section().locator('.ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: label }).click()
}

test.beforeAll(async () => {
  writeFileSync(
    gitconfig,
    `[user]\n\tname = E2E Student\n\temail = e2e@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${originBare}"]\n\tinsteadOf = ${STUDENT_URL}\n[url "${upstreamBare}"]\n\tinsteadOf = ${TEACHER_URL}\n` +
      `[url "${join(root, 'no-such-org')}/"]\n\tinsteadOf = https://github.com/SpringSense-Innovation-Institute/\n`
  )
  git(root, 'init', '-q', '--bare', '-b', 'main', upstreamBare)
  git(root, 'init', '-q', '-b', 'main', teacherWork)
  git(teacherWork, 'remote', 'add', 'origin', upstreamBare)
  teacherPublishes('assignment-01', '第一周作业')
  git(root, 'clone', '-q', '--bare', upstreamBare, originBare)
  unreachableGithub = await freeLocalUrl()
  await start()
})

test.afterAll(async () => {
  await launched?.app.close()
})

test('添加课程', async () => {
  await addCourseViaUi(page, STUDENT_URL, TEACHER_URL, /无法连接 GitHub/)
  await nav(page, '作业看板').click()
  await expect(card('第一周作业')).toBeVisible()
})

test('默认每 30 分钟：设置页显示上次和下次刷新的时间，顶栏「上次刷新」的提示里也有', async () => {
  expect(savedMinutes()).toBeUndefined()
  await nav(page, '设置').click()
  await expect(section().locator('.ant-select')).toContainText('每 30 分钟（推荐）')
  await expect(section().getByRole('status')).toHaveText(/^上次刷新 \d\d:\d\d · 下次大约 \d\d:\d\d$/)
  await expect(page.getByRole('banner').getByText(/^上次刷新 /)).toHaveAttribute('title', /^下次自动刷新 \d\d:\d\d$/)
  await section().screenshot({ path: 'test-results/auto-refresh-section.png', animations: 'disabled' })
})

test('关闭后不再自动刷新：老师发了新作业也不会自己出现', async () => {
  await choose(/^关闭$/)
  await expect(section()).toContainText('已关闭：只在打开窗口和点顶栏「刷新」时刷新。')
  await expect(section().getByRole('status')).toHaveText(/^上次刷新 \d\d:\d\d$/)
  expect(savedMinutes()).toBe(0)
  teacherPublishes('assignment-02', '第二周作业')
  await nav(page, '作业看板').click()
  // 比原来的间隔（30 "分钟" = 6 秒）还久
  await page.waitForTimeout(40 * MINUTE_MS)
  await expect(card('第二周作业')).toHaveCount(0)
  await expect(page.getByRole('banner').getByText(/^上次刷新 /)).not.toHaveAttribute('title', /.+/)
})

test('改成每 15 分钟马上生效：已经超过间隔就马上刷新，之后到点自动拉到新作业', async () => {
  await choose(/^每 15 分钟$/)
  expect(savedMinutes()).toBe(15)
  await nav(page, '作业看板').click()
  await expect(card('第二周作业')).toBeVisible({ timeout: 10_000 })
  teacherPublishes('assignment-03', '第三周作业')
  // 不点「刷新」，等下一次自动刷新（15 "分钟" = 3 秒）
  await expect(card('第三周作业')).toBeVisible({ timeout: 15_000 })
})

test('离线时不自动刷新，顶栏和设置页说在等联网（不显示一直往后挪的时间）；联网后再刷新', async () => {
  await setOnline(false)
  teacherPublishes('assignment-04', '第四周作业')
  await expect(page.getByRole('banner').getByText(/^上次刷新 /)).toHaveAttribute('title', '没联网，联网后再自动刷新', { timeout: 15_000 })
  await page.waitForTimeout(10 * MINUTE_MS)
  await expect(card('第四周作业')).toHaveCount(0)
  await nav(page, '设置').click()
  await expect(section().getByRole('status')).toHaveText(/^上次刷新 \d\d:\d\d · 没联网，联网后再自动刷新$/)
  await nav(page, '作业看板').click()
  await setOnline(true)
  await expect(card('第四周作业')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('banner').getByText(/^上次刷新 /)).toHaveAttribute('title', /^下次自动刷新 \d\d:\d\d$/)
})

test('拉取失败不弹提示，只在顶栏显示需要处理；恢复后下一次自动刷新就好了', async () => {
  const banner = page.getByRole('banner')
  renameSync(upstreamBare, `${upstreamBare}.gone`)
  try {
    const problems = banner.getByRole('button', { name: /1 门课需要处理/ })
    await expect(problems).toBeVisible({ timeout: 15_000 })
    // 有问题时也看得到什么时候再自动试一次：按钮的提示和弹层底部（弹层可能被下一次自动刷新关掉，关了就再点开）
    await expect(problems).toHaveAttribute('title', /^1 门课需要处理 · 下次自动刷新 \d\d:\d\d$/)
    await expect(async () => {
      if (!(await page.getByRole('dialog', { name: '刷新结果' }).isVisible())) await problems.click({ timeout: 1000 })
      await expect(page.getByRole('dialog', { name: '刷新结果' })).toContainText(/直到下次刷新\s*下次自动刷新 \d\d:\d\d/, { timeout: 1000 })
    }).toPass({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    // 再过两次自动刷新：一直失败也不弹提示
    await page.waitForTimeout(35 * MINUTE_MS)
    await expect(problems).toBeVisible()
    await expect(problemToasts()).toHaveCount(0)
  } finally {
    renameSync(`${upstreamBare}.gone`, upstreamBare)
  }
  await expect(banner.getByText(/^上次刷新 /)).toBeVisible({ timeout: 15_000 })
  await expect(problemToasts()).toHaveCount(0)
})

test('重启后设置还在', async () => {
  await launched.app.close()
  await start()
  await nav(page, '设置').click()
  await expect(section().locator('.ant-select')).toContainText('每 15 分钟')
  await expect(section().getByRole('status')).toHaveText(/下次大约 \d\d:\d\d$/)
})
