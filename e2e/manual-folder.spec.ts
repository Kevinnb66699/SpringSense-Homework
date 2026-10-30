// 手动添加的作业交到课程作业库（#18，离线）：每周的作业选了课 → 「打开」在作业库里建好文件夹（README）→ 作业工作区里新建、编辑文件
// → 提交并推送到本地裸仓库扮演的作业库 → 卡片上显示已提交；看板上不多一张课程作业的卡片，「完成」照样自己点，不能 AI 检查。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { WEEKDAY_NAMES } from '../src/shared/manualAssignments'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp } from './app'

const card = (page: Page): ReturnType<Page['getByRole']> => page.getByRole('article', { name: /^每周物理练习（手动添加的作业 · / })

test('手动作业交到作业库：打开 → 工作区里写 → 提交并推送 → 卡片上已提交', async () => {
  const root = makeTempDir('manual-folder-e2e-')
  const ctx = testContext(root)
  const fx = await createCourseFixture(root)
  const course = await cloneFixtureCourse(ctx, fx)
  const env = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env })
  const shot = (name: string): Promise<Buffer> => page.screenshot({ path: `test-results/manual-folder-${name}.png` })
  try {
    await expect(page.getByText('assignment-01').first()).toBeVisible()

    // ---- 添加：每周循环，属于这门课；作业库里的文件夹默认用作业名称 ----
    const day = (new Date().getDay() + 2) % 7
    await page.getByRole('button', { name: '添加作业' }).click()
    const dialog = page.getByRole('dialog', { name: '添加作业' })
    await dialog.getByLabel('作业名称').fill('每周物理练习')
    await dialog.getByLabel('说明（可选）').fill('做完第 3 章习题')
    await expect(dialog.getByLabel('作业库里的文件夹')).toHaveCount(0)
    await dialog.getByRole('combobox', { name: '属于哪门课' }).click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: course.name }).click()
    await expect(dialog.getByLabel('作业库里的文件夹')).toHaveValue('每周物理练习')
    await dialog.getByRole('group', { name: '每周哪几天截止' }).getByRole('button', { name: WEEKDAY_NAMES[day].slice(1), exact: true }).click()
    await shot('01-add')
    await dialog.getByRole('button', { name: '添加' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(card(page)).toBeVisible()
    // 还没建文件夹：没有提交状态
    await expect(card(page).getByText(/^(未开始|编辑中|已提交)/)).toHaveCount(0)

    // ---- 打开：建好文件夹和 README，进作业工作区 ----
    await card(page).getByRole('button', { name: '打开「每周物理练习」在作业库里的文件夹' }).click()
    await expect(page.getByTitle('每周物理练习（每周物理练习）')).toBeVisible()
    const dir = join(course.localPath, '每周物理练习')
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('# 每周物理练习\n\n做完第 3 章习题\n')
    await expect(page.getByRole('tab', { name: 'README.md' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('做完第 3 章习题').first()).toBeVisible()
    // 没有老师写的作业要求：不能 AI 检查
    await expect(page.getByRole('button', { name: 'AI 检查' })).toHaveCount(0)
    await page.getByRole('tab', { name: 'AI 检查' }).click()
    await expect(page.getByText('这份作业不能用 AI 检查')).toBeVisible()
    await page.getByRole('tab', { name: /^提交/ }).click()
    await shot('02-workspace')

    // ---- 新建答案、写几句，提交并推送到作业库 ----
    await page.getByRole('button', { name: '新建文件', exact: true }).click()
    await page.getByPlaceholder('例如 我的答案.md').fill('答案.md')
    await page.getByRole('button', { name: '确定' }).click()
    const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
    await editor.click()
    await page.keyboard.type('第 3 章的答案')
    await page.keyboard.press('Meta+S')
    await expect.poll(() => existsSync(join(dir, '答案.md')) && readFileSync(join(dir, '答案.md'), 'utf8')).toContain('第 3 章的答案')
    await page.getByRole('button', { name: /提交并推送/ }).click()
    await expect(page.getByText(/已提交到你的作业库/)).toBeVisible({ timeout: 30_000 })
    expect(await git(fx.originBare, ['show', 'main:每周物理练习/答案.md'])).toContain('第 3 章的答案')
    expect(await git(fx.originBare, ['show', 'main:每周物理练习/README.md'])).toContain('# 每周物理练习')
    await shot('03-submitted')

    // ---- 回到看板：卡片上已提交，「完成」照样在；没有多一张课程作业的卡片 ----
    await page.getByRole('button', { name: '返回看板' }).click()
    await expect(card(page).getByText(/^已提交 · /)).toBeVisible()
    await expect(card(page).getByRole('button', { name: /^完成「每周物理练习」.+截止的这一期$/ })).toBeVisible()
    await expect(page.getByRole('article').filter({ hasText: '每周物理练习' })).toHaveCount(1)
    await shot('04-board')

    // ---- 再打开：还是那个文件夹，刚才写的都在 ----
    await card(page).getByRole('button', { name: '打开「每周物理练习」在作业库里的文件夹' }).click()
    await expect(page.getByTitle('每周物理练习（每周物理练习）')).toBeVisible()
    await expect(page.getByRole('treeitem', { name: '答案.md' })).toBeVisible()
  } finally {
    await app.close()
    removeDir(root)
  }
})
