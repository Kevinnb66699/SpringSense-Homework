// 老师的评语（离线）：用本地裸仓库扮演课程库 / 作业库（课程直接写进配置，不走添加流程），「老师」直接往作业库推评语。
// 两个作业都已经交了（评语一般在交了之后才来，卡片在「历史作业」里），添加课程之前老师已经给 assignment-02 写了 REVIEW.md。
// 覆盖：打开应用时已有的评语不弹（卡片上是不显眼的「评语」）→ 老师推了 assignment-01/feedback.md（带公式、表格和图片）→ 点「刷新」弹出「老师给了新的评语」
//      → 「查看」打开只读的评语窗口（公式、表格渲染出来，图片换成说明）→ 卡片从「新评语」变成「评语」→ 再刷新不再弹；
//      → 放在仓库根目录的评语（不在任何卡片上）：看板上的「老师的评语」里列着、能看；
//      → 又来一份，弹出后不看直接「知道了」→ 再刷新不再弹，但卡片上还是「新评语」→ 点卡片上的「新评语」看（同一个作业的几份评语可以切换）、「打开作业」进工作区；
//      刷新时评语也合并到了本地的文件夹（快进，git status 干净），合并之后照样认得出、看得了。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, type CourseFixture } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const TEACHER = { GIT_AUTHOR_NAME: 'M RY', GIT_AUTHOR_EMAIL: 'mry@school.example', GIT_COMMITTER_NAME: 'M RY', GIT_COMMITTER_EMAIL: 'mry@school.example' }
const FEEDBACK = ['# assignment-01 评语', '', '总体不错，注意能量守恒 $E = mc^2$。', '', '| 题号 | 得分 |', '| --- | --- |', '| 1 | 9 |', '| 2 | 8 |', '', '![评分表](rubric.png)', ''].join('\n')

let root = ''
let fx: CourseFixture
let course: Course
let launched: LaunchedApp
let page: Page
let userData = ''
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/teacher-feedback-${name}.png`, animations: 'disabled' })
const card = (dir: string): ReturnType<Page['locator']> => page.locator('article').filter({ hasText: dir })
const prompt = (): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: '老师给了新的评语' })
const viewer = (): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: /^老师的评语 · / })
/** 卡片上的「新评语」/「评语」（读屏的名字带着作业名） */
/** 点了「关闭」之后：弹窗还在、在放关闭的动画（antd 加上 *-leave，放完才拿掉），内容停在关之前的样子；放完才没了（规则 6） */
async function closesWithMotion(dialog: ReturnType<Page['getByRole']>, close: ReturnType<Page['getByRole']>, text: string): Promise<void> {
  await close.click()
  const during = (): Promise<{ leaving: boolean; text: string } | null> =>
    dialog
      .evaluate((el) => ({ leaving: /-leave/.test((el.closest('.ant-modal') ?? el).className), text: el.textContent ?? '' }), undefined, { timeout: 300 })
      .catch(() => null)
  await expect.poll(during, { message: '点了关闭马上就没了，或者没有关闭动画', timeout: 1000, intervals: [0, 10, 20, 40] }).toMatchObject({ leaving: true })
  expect((await during())?.text ?? text).toContain(text)
  await expect(dialog).toHaveCount(0)
}

const tag = (dir: string, text: '新评语' | '评语', title: string): ReturnType<Page['getByRole']> => card(dir).getByRole('button', { name: `${text}：${title}`, exact: true })

/** 老师直接往作业库推一次提交 */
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

const lastRefreshAt = (): string | null => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).lastRefreshAt ?? null

/** 点顶栏的「刷新」，等这次刷新完成（config.json 里的上次刷新时间变了） */
async function refresh(): Promise<void> {
  const before = lastRefreshAt()
  await page.getByRole('banner').getByRole('button', { name: /^刷新/ }).click()
  await expect.poll(lastRefreshAt, { timeout: 30_000 }).not.toBe(before)
}

test.beforeAll(async () => {
  root = makeTempDir('teacher-feedback-')
  userData = join(root, 'userData')
  const ctx = testContext(root)
  fx = await createCourseFixture(root, {
    'README.md': '# 2026-TEST\n',
    'assignment-01/README.md': '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n',
    'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n'
  })
  // 学生已经交了两个作业（推到了作业库）；老师已经给作业 2 写了评语
  await fx.remoteStudentCommit({ 'assignment-01/answer.md': '作业 1 的答案\n', 'assignment-02/answer.md': '作业 2 的答案\n' }, '提交作业 1、2')
  await teacherPushes('assignment-02/REVIEW.md', '以前的评语：第一题再想想。\n', 'assignment-02 review')
  course = await cloneFixtureCourse(ctx, fx)
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
  if (root) removeDir(root)
})

test('打开应用时作业库里已有的评语不弹；老师推了新的评语，刷新后弹出提示', async () => {
  await nav(page, '作业看板').click()
  await page.getByRole('radio', { name: /^历史作业/ }).click()
  await expect(card('assignment-01')).toBeVisible()
  await expect(card('assignment-02')).toBeVisible()
  // 第一次检查（升级后 / 新添加的课）：记下这门课检查过了，之后来的才提示
  const file = join(userData, 'feedback.json')
  await expect.poll(() => existsSync(file) && !!JSON.parse(readFileSync(file, 'utf8')).courses?.[course.id]).toBe(true)
  await expect(prompt()).toHaveCount(0)
  await expect(card('assignment-01').getByRole('button', { name: /评语/ })).toHaveCount(0)
  // 已有的评语算看过：不显眼的「评语」
  await expect(tag('assignment-02', '评语', '作业 2')).toBeVisible()
  await expect(tag('assignment-02', '新评语', '作业 2')).toHaveCount(0)

  await teacherPushes('assignment-01/feedback.md', FEEDBACK, 'Add assignment-01 feedback')
  await refresh()
  await expect(prompt()).toBeVisible()
  const row = prompt().getByRole('listitem')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('作业 1')
  await expect(row).toContainText('feedback.md')
  await expect(row).toContainText('M RY')
  await expect(tag('assignment-01', '新评语', '作业 1')).toBeVisible()
  await shot('01-prompt')
})

test('查看：只读的评语窗口显示作业库上的版本（公式、表格），卡片变成「评语」', async () => {
  await prompt().getByRole('button', { name: /^查看/ }).click()
  await expect(viewer()).toBeVisible()
  await expect(viewer()).toContainText('assignment-01')
  await expect(viewer().locator('.katex').first()).toBeVisible()
  await expect(viewer().locator('table')).toContainText('得分')
  await expect(viewer().getByText('图片没有显示：评分表')).toBeVisible()
  await expect(viewer().getByText(/只读：这里显示的是作业库里的版本/)).toBeVisible()
  await shot('02-viewer')
  await viewer().getByRole('button', { name: '关闭', exact: true }).click()
  await expect(viewer()).toHaveCount(0)
  // 回到提示：这一条标着已查看
  await expect(prompt().getByText('已查看')).toBeVisible()
  await prompt().getByRole('button', { name: '知道了' }).click()
  await expect(prompt()).toHaveCount(0)
  await expect(tag('assignment-01', '评语', '作业 1')).toBeVisible()
  await expect(tag('assignment-01', '新评语', '作业 1')).toHaveCount(0)

  // 再刷新：没有新的，不再弹
  await refresh()
  await page.waitForTimeout(800)
  await expect(prompt()).toHaveCount(0)
})

test('放在仓库根目录的评语（不在任何作业卡片上）：看板上的「老师的评语」里列着，可以再看', async () => {
  await teacherPushes('feedback.md', '# 期中总评\n\n整体不错。\n', 'Add midterm feedback')
  await refresh()
  await expect(prompt()).toBeVisible()
  await expect(prompt().getByRole('listitem')).toContainText('仓库根目录')
  await prompt().getByRole('button', { name: '知道了' }).click()
  await expect(prompt()).toHaveCount(0)

  await page.getByRole('button', { name: /^老师的评语/ }).click()
  const list = page.getByRole('dialog', { name: '老师的评语', exact: true })
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await list.getByRole('button', { name: '查看 2026-TEST feedback.md 的评语', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '老师的评语 · 仓库根目录', exact: true })).toContainText('整体不错。')
  await shot('03-root')
  // 关掉评语窗口、「老师的评语」列表：有关闭的动画，动画里内容不变
  await closesWithMotion(viewer(), viewer().getByRole('button', { name: '关闭', exact: true }), '整体不错。')
  await closesWithMotion(list, list.locator('.ant-modal-footer').getByRole('button', { name: '关闭', exact: true }), '仓库根目录')

  // 系统设置了「减少动态效果」：开、关都不动，点了关闭马上没了
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await page.getByRole('button', { name: /^老师的评语/ }).click()
    await expect(list).toBeVisible()
    expect(await list.evaluate((el) => (el.closest('.ant-modal-root') ?? el).getAnimations({ subtree: true }).length)).toBe(0)
    await list.locator('.ant-modal-footer').getByRole('button', { name: '关闭', exact: true }).click()
    await expect(list).toHaveCount(0, { timeout: 300 })
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('弹出后没看就关掉：再刷新不再弹，卡片上还是「新评语」；点它查看（几份评语可以切换）、打开作业', async () => {
  await teacherPushes('assignment-02/feedback.md', '第二题的推导少了一步。\n', 'Add assignment-02 feedback')
  await refresh()
  await expect(prompt()).toBeVisible()
  await expect(prompt().getByRole('listitem')).toHaveCount(1)
  await expect(prompt().getByRole('listitem')).toContainText('作业 2')
  await prompt().getByRole('button', { name: '知道了' }).click()
  await expect(prompt()).toHaveCount(0)

  await refresh()
  await page.waitForTimeout(800)
  await expect(prompt()).toHaveCount(0)
  const fresh = tag('assignment-02', '新评语', '作业 2')
  await expect(fresh).toBeVisible()

  // 先打开没看过的那份；以前的 REVIEW.md 在左边，可以切过去
  await fresh.click()
  await expect(viewer()).toContainText('第二题的推导少了一步。')
  await expect(tag('assignment-02', '评语', '作业 2')).toBeVisible()
  await viewer().getByRole('button', { name: 'REVIEW.md' }).click()
  await expect(viewer()).toContainText('以前的评语：第一题再想想。')
  await viewer().getByRole('button', { name: '打开作业' }).click()
  await expect(viewer()).toHaveCount(0)
  await expect(page.getByTitle('作业 2（assignment-02）')).toBeVisible()
})

test('刷新时评语也合并到了本地的文件夹：快进到作业库的分支，git status 干净', async () => {
  expect(readFileSync(join(course.localPath, 'assignment-01/feedback.md'), 'utf8')).toBe(FEEDBACK)
  expect(existsSync(join(course.localPath, 'assignment-02/feedback.md'))).toBe(true)
  expect(existsSync(join(course.localPath, 'feedback.md'))).toBe(true)
  expect((await git(course.localPath, ['status', '--porcelain', '--untracked-files=all'])).trim()).toBe('')
  expect((await git(course.localPath, ['rev-parse', 'HEAD'])).trim()).toBe((await git(course.localPath, ['rev-parse', 'origin/main'])).trim())
})
