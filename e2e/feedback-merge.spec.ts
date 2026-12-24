// 刷新时也合并作业库（离线）：本地裸仓库扮演课程库 / 作业库（课程直接写进配置，不走添加流程），「老师」直接往学生的作业库推评语、批注。
// 覆盖：老师推了 assignment-01/feedback.md → 点「刷新」→ 照样弹出「老师给了新的评语」、能查看 → 「打开作业」后文件栏里就有 feedback.md（合并到了本地）；
//      你没提交的修改和老师的批注是同一个文件：定时刷新先不合并，课程卡片上说「作业库有 1 个新提交」（淡入，减少动态效果时不动）→ 「立即同步」合并，你的修改还在（换成「已同步」也淡入）；
//      编辑器里有没保存的修改时点「刷新」：先保存再合并，老师的批注合并进来、编辑器里显示合并后的内容，之后再保存也盖不掉批注；
//      最后不开终端，直接在课程的仓库里跑 git pull：两边都有新提交时直接合并（这门课的仓库里设了 pull.rebase=false），不报分叉、不问要不要变基。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, type CourseFixture } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const TEACHER = { GIT_AUTHOR_NAME: 'M RY', GIT_AUTHOR_EMAIL: 'mry@school.example', GIT_COMMITTER_NAME: 'M RY', GIT_COMMITTER_EMAIL: 'mry@school.example' }
const STUDENT = { GIT_AUTHOR_NAME: 'Test Student', GIT_AUTHOR_EMAIL: 'student@example.com', GIT_COMMITTER_NAME: 'Test Student', GIT_COMMITTER_EMAIL: 'student@example.com' }
const MINUTE_MS = 200
const ANSWER = 'assignment-01/answer.md'
const CODE = 'assignment-01/solution.py'
const lines = (change: Record<number, string> = {}): string => Array.from({ length: 6 }, (_, i) => change[i] ?? `第 ${i + 1} 行`).join('\n') + '\n'
const code = (change: Record<number, string> = {}): string => Array.from({ length: 6 }, (_, i) => change[i] ?? `x${i + 1} = ${i + 1}`).join('\n') + '\n'

let root = ''
let fx: CourseFixture
let course: Course
let launched: LaunchedApp | null = null
let page: Page
let userData = ''
/** 应用和终端里的 git 用的全局配置（空的：没有 pull.rebase，不受这台电脑上的配置影响） */
let gitconfig = ''

const card = (): ReturnType<Page['getByRole']> => page.getByRole('article', { name: '2026-TEST' })
const hwCard = (dir: string): ReturnType<Page['locator']> => page.locator('article').filter({ hasText: dir })
const prompt = (): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: '老师给了新的评语' })
const viewer = (): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: /^老师的评语 · / })
const row = (name: string): ReturnType<Page['getByRole']> => page.getByRole('treeitem', { name, exact: true })
const waiting = (): ReturnType<Page['locator']> => card().getByText('作业库有 1 个新提交', { exact: true })
const lastRefreshAt = (): string | null => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).lastRefreshAt ?? null
const section = (): ReturnType<Page['getByRole']> => page.getByRole('region', { name: '自动刷新' })

/** 终端里的 git（电脑上装的那个），用空的全局配置 */
const terminalGit = (args: string[], env: Record<string, string> = {}): string =>
  execFileSync('git', args, {
    cwd: course.localPath,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no', ...env }
  })

/** 老师直接往学生的作业库推一次提交 */
async function teacherPushes(file: string, content: string, message: string): Promise<void> {
  const work = join(root, 'remote', 'grader')
  if (!existsSync(work)) await git(root, ['clone', fx.originBare, work])
  else await git(work, ['pull', '--no-rebase', 'origin', 'main'], TEACHER)
  mkdirSync(join(work, file, '..'), { recursive: true })
  writeFileSync(join(work, file), content)
  await git(work, ['add', '-A'])
  await git(work, ['commit', '-m', message], TEACHER)
  await git(work, ['push', 'origin', 'HEAD:main'])
}

/** 点顶栏的「刷新」，等这次刷新完成 */
async function refresh(): Promise<void> {
  const before = lastRefreshAt()
  await page.getByRole('banner').getByRole('button', { name: /^刷新/ }).click()
  await expect.poll(lastRefreshAt, { timeout: 30_000 }).not.toBe(before)
}

async function chooseInterval(label: RegExp, minutes: number): Promise<void> {
  await nav(page, '设置').click()
  await section().locator('.ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: label }).click()
  await expect.poll(() => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).autoRefreshMinutes).toBe(minutes)
}

test.beforeAll(async () => {
  root = makeTempDir('feedback-merge-')
  userData = join(root, 'userData')
  gitconfig = join(root, 'gitconfig')
  writeFileSync(gitconfig, '')
  const ctx = testContext(root)
  fx = await createCourseFixture(root, {
    'README.md': '# 2026-TEST\n',
    'assignment-01/README.md': '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n',
    'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n'
  })
  // 学生已经交了作业 1（推到了作业库）
  await fx.remoteStudentCommit({ [ANSWER]: lines(), [CODE]: code() }, '提交作业 1')
  course = await cloneFixtureCourse(ctx, fx)
  // 先不定时刷新（打开窗口时照常刷新一次）：点「刷新」的那一步不会和定时刷新撞上
  ctx.config.update((c) => {
    c.autoRefreshMinutes = 0
  })
  launched = await launchApp({
    userData,
    env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_AUTO_REFRESH_MINUTE_MS: String(MINUTE_MS) }
  })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 测试机没联网也照常定时刷新（整个测试本来就不访问网络）
  await launched.app.evaluate(({ net }) => {
    net.isOnline = () => true
  })
})

test.afterAll(async () => {
  await launched?.app.close()
  if (root) removeDir(root)
})

test('老师推了评语：点「刷新」后照样弹出提示、能查看；评语也合并到了本地，打开作业后文件栏里就有', async () => {
  // 打开窗口时的那次刷新做完了，第一次检查评语也记下了
  await expect.poll(lastRefreshAt, { timeout: 30_000 }).not.toBeNull()
  const file = join(userData, 'feedback.json')
  await expect.poll(() => existsSync(file) && !!JSON.parse(readFileSync(file, 'utf8')).courses?.[course.id]).toBe(true)
  await nav(page, '作业看板').click()
  await page.getByRole('radio', { name: /^历史作业/ }).click()
  await expect(hwCard('assignment-01')).toBeVisible()

  await teacherPushes('assignment-01/feedback.md', '# 评语\n\n第二题再想想。\n', 'Add assignment-01 feedback')
  await refresh()
  await expect(prompt()).toBeVisible()
  await expect(prompt().getByRole('listitem')).toContainText('feedback.md')
  await prompt().getByRole('button', { name: /^查看/ }).click()
  await expect(viewer()).toContainText('第二题再想想。')
  // 评语已经合并到了本地：说法在合并前后都对
  await expect(viewer()).toContainText('刷新时作业库的更新会合并到你的作业文件夹，合并后在文件栏里也能找到它。')
  await viewer().getByRole('button', { name: '打开作业' }).click()
  await expect(viewer()).toHaveCount(0)
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(row('feedback.md')).toBeVisible()
  await expect(row('answer.md')).toBeVisible()

  expect(readFileSync(join(course.localPath, 'assignment-01/feedback.md'), 'utf8')).toBe('# 评语\n\n第二题再想想。\n')
  expect((await git(course.localPath, ['rev-parse', 'HEAD'])).trim()).toBe((await git(fx.originBare, ['rev-parse', 'main'])).trim())
  expect((await git(course.localPath, ['status', '--porcelain', '--untracked-files=all'])).trim()).toBe('')
})

test('你没提交的修改和老师的批注是同一个文件：定时刷新先不合并，卡片上说作业库有新提交；「立即同步」合并，你的修改还在', async () => {
  await nav(page, '课程管理').click()
  await expect(card()).toBeVisible()
  // 你在第 6 行补了一句（没提交）；老师在作业库里的同一个文件第 2 行批注（提交说明里没说是评语，不弹提示）
  writeFileSync(join(course.localPath, ANSWER), lines({ 5: '我补充的' }))
  await teacherPushes(ANSWER, lines({ 1: '> 老师：这里不对' }), 'notes on line 2')

  await chooseInterval(/^每 15 分钟$/, 15)
  await nav(page, '课程管理').click()
  await expect(waiting()).toBeVisible({ timeout: 20_000 })
  // 不再定时刷新，下面不会有刷新插进来
  await chooseInterval(/^关闭$/, 0)
  await nav(page, '课程管理').click()
  await expect(waiting()).toBeVisible()
  await expect(waiting()).toHaveAttribute('title', '作业库里有新的提交（比如老师的评语），刷新时合并')
  expect(readFileSync(join(course.localPath, ANSWER), 'utf8')).toBe(lines({ 5: '我补充的' }))
  expect((await git(course.localPath, ['stash', 'list'])).trim()).toBe('')
  await page.screenshot({ path: 'test-results/feedback-merge-waiting.png', animations: 'disabled' })

  // 淡入；减少动态效果时直接出现
  await expect.poll(() => waiting().evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0.2s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect.poll(() => waiting().evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0s')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }

  // 换成别的状态时是新的元素淡入（不是同一个元素直接改了字）
  await waiting().evaluate((el) => el.setAttribute('data-was-waiting', ''))
  await card().getByRole('button', { name: '立即同步' }).click()
  const synced = card().getByText(/已同步/)
  await expect(synced).toBeVisible({ timeout: 30_000 })
  await expect(waiting()).toHaveCount(0)
  await expect(card().locator('[data-was-waiting]')).toHaveCount(0)
  expect(await synced.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0.2s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await expect.poll(() => synced.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0s')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  expect(readFileSync(join(course.localPath, ANSWER), 'utf8')).toBe(lines({ 1: '> 老师：这里不对', 5: '我补充的' }))
  expect((await git(course.localPath, ['rev-parse', 'HEAD'])).trim()).toBe((await git(fx.originBare, ['rev-parse', 'main'])).trim())
  expect((await git(course.localPath, ['stash', 'list'])).trim()).toBe('')
  await expect(card()).toContainText('有 1 个文件改了还没提交')
})

test('编辑器里有没保存的修改时点「刷新」：先保存再合并，老师的批注合并进来，之后再保存也盖不掉', async () => {
  // 交过之后又改了还没提交（上一步的修改）：在「进行中」里
  await nav(page, '作业看板').click()
  await page.getByRole('button', { name: '返回看板' }).click()
  await page.getByRole('radio', { name: /^进行中/ }).click()
  await hwCard('assignment-01').first().click()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await row('solution.py').click()
  const editor = page.locator('.cm-content').filter({ visible: true }).first()
  await expect(editor).toContainText('x6 = 6')
  // 最后一行加个注释，没保存
  await page.locator('.cm-line').filter({ hasText: 'x6 = 6' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('  # 我加的')
  await expect(page.getByText(/未保存/).first()).toBeVisible()
  // 老师在作业库里的同一个文件第 3 行批注
  await teacherPushes(CODE, code({ 2: 'x3 = 3  # 老师：这里不对' }), 'notes on solution')

  await refresh()
  const merged = code({ 2: 'x3 = 3  # 老师：这里不对', 5: 'x6 = 6  # 我加的' })
  await expect(page.getByRole('img', { name: '未保存' })).toHaveCount(0)
  await expect(editor).toContainText('# 老师：这里不对')
  await expect(editor).toContainText('# 我加的')
  expect(readFileSync(join(course.localPath, CODE), 'utf8')).toBe(merged)
  expect((await git(course.localPath, ['rev-parse', 'HEAD'])).trim()).toBe((await git(fx.originBare, ['rev-parse', 'main'])).trim())
  expect((await git(course.localPath, ['stash', 'list'])).trim()).toBe('')
  // 再按 ⌘S：没有要保存的，老师的批注还在
  await editor.click()
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForTimeout(500)
  expect(readFileSync(join(course.localPath, CODE), 'utf8')).toBe(merged)
})

test('不开终端，直接在课程的仓库里跑 git pull：两边都有新提交时直接合并，不报分叉', async () => {
  await launched!.app.close()
  launched = null
  expect(terminalGit(['config', '--local', '--get', 'pull.rebase']).trim()).toBe('false')
  // 你提交了补充的那句（还没推送），老师又在作业库里写了一份评语
  terminalGit(['commit', '-qam', '补充答案'], STUDENT)
  await teacherPushes('assignment-02/REVIEW.md', '作业 2 的批改\n', 'assignment-02 review')
  // 分叉时没设过 pull.rebase 的 git pull 会以「Need to specify how to reconcile divergent branches」失败（退出码不是 0，这里会抛错）
  terminalGit(['pull', '-q'], STUDENT)
  expect(terminalGit(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(3)
  expect(readFileSync(join(course.localPath, 'assignment-02/REVIEW.md'), 'utf8')).toBe('作业 2 的批改\n')
  expect(readFileSync(join(course.localPath, ANSWER), 'utf8')).toBe(lines({ 1: '> 老师：这里不对', 5: '我补充的' }))
})
