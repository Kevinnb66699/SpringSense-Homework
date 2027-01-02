// 手动添加的作业：看板上「添加作业」（每周循环 / 一次性）、完成这一期、撤销、已截止的、编辑、删除、按课程筛选、重启后还在。离线。
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { WEEKDAY_NAMES } from '../src/shared/manualAssignments'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp } from './app'

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const card = (page: Page, title: string): ReturnType<Page['getByRole']> => page.getByRole('article', { name: new RegExp(`^${esc(title)}（手动添加的作业 · `) })
const tab = (page: Page, name: '进行中' | '历史作业'): ReturnType<Page['getByRole']> => page.getByRole('radio', { name: new RegExp(`^${name}`) })

test('手动添加作业：每周循环、完成这一期、撤销、已截止、编辑、删除、按课程筛选、重启后还在', async () => {
  const root = makeTempDir('manual-e2e-')
  const ctx = testContext(root)
  const course = await cloneFixtureCourse(ctx, await createCourseFixture(root))
  // 第二门课：按课程筛选时只选一门（全选了等于「全部」）
  await cloneFixtureCourse(ctx, await createCourseFixture(join(root, 'b')), 'student__2026-OTHER')
  ctx.config.update((c) => {
    c.courses = c.courses.map((x) => (x.id === 'student__2026-OTHER' ? { ...x, name: '2026-OTHER' } : x))
  })
  const env = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
  let { app, page } = await launchApp({ userData: ctx.paths.userData, env })
  try {
    await expect(page.getByText('assignment-01').first()).toBeVisible()

    // ---- 每周循环：后天那一天、21:00 ----
    const day = (new Date().getDay() + 2) % 7
    await page.getByRole('button', { name: '添加作业' }).click()
    const dialog = page.getByRole('dialog', { name: '添加作业' })
    await expect(dialog.getByRole('button', { name: '添加' })).toBeDisabled()
    await dialog.getByLabel('作业名称').fill('每周物理练习')
    await dialog.getByLabel('说明（可选）').fill('做完第 3 章习题')
    await expect(dialog.getByText(/选一天或几天/)).toBeVisible()
    await dialog.getByRole('group', { name: '每周哪几天截止' }).getByRole('button', { name: WEEKDAY_NAMES[day].slice(1), exact: true }).click()
    await expect(dialog.getByText(/^下一期截止：.+21:00。点了「完成」这一期就收起/)).toBeVisible()
    await page.screenshot({ path: 'test-results/manual-add.png' })
    await dialog.getByRole('button', { name: '添加' }).click()
    await expect(dialog).toHaveCount(0)
    const weekly = card(page, '每周物理练习')
    await expect(weekly).toBeVisible()
    await expect(weekly.getByText(`每${WEEKDAY_NAMES[day]} 21:00`)).toBeVisible()
    await expect(weekly.getByText('我的', { exact: true })).toBeVisible()
    await expect(weekly.getByText('做完第 3 章习题')).toBeVisible()
    await expect(weekly.getByText(/还剩 [12] 天/)).toBeVisible()
    await page.screenshot({ path: 'test-results/manual-card.png' })

    // ---- 完成这一期：从进行中收起，历史里显示已完成；撤销回来 ----
    await weekly.getByRole('button', { name: /^完成「每周物理练习」.+截止的这一期$/ }).click()
    await expect(page.getByText('「每周物理练习」这一期已完成')).toBeVisible()
    await expect(weekly).toHaveCount(0)
    await tab(page, '历史作业').click()
    await expect(weekly.getByText(/^已完成 · /)).toBeVisible()
    await weekly.getByRole('button', { name: /^撤销完成「每周物理练习」.+截止的这一期$/ }).click()
    await expect(weekly).toHaveCount(0)
    await tab(page, '进行中').click()
    await expect(weekly.getByRole('button', { name: /^完成「每周物理练习」.+截止的这一期$/ })).toBeVisible()

    // ---- 一次性、已经过了截止时间：已截止（属于课程）----
    await page.getByRole('button', { name: '添加作业' }).click()
    const d2 = page.getByRole('dialog', { name: '添加作业' })
    await d2.getByLabel('作业名称').fill('补交实验报告')
    await d2.getByRole('combobox', { name: '属于哪门课' }).click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: course.name }).click()
    await d2.getByRole('radio', { name: '一次性' }).click()
    const picker = d2.getByLabel('截止时间')
    await picker.click()
    await picker.fill('2026-01-05 21:00')
    await picker.press('Enter')
    await expect(d2.getByText('这个截止时间已经过了，添加后显示为已截止。')).toBeVisible()
    await d2.getByRole('button', { name: '添加' }).click()
    const once = card(page, '补交实验报告')
    await expect(once.getByText(/^已截止 \d+ 天/)).toBeVisible()
    await expect(once.getByText('一次性')).toBeVisible()

    // ---- 按课程筛选：「我的」是不属于任何课的，能和课程一起选；全选了等于「全部」----
    const filter = page.getByRole('group', { name: '按课程筛选' })
    const chip = (name: string): ReturnType<Page['getByRole']> => filter.getByRole('button', { name, exact: true })
    const assignment = page.getByText('assignment-01').first()
    await expect(filter.getByRole('button')).toHaveText(['全部', 'TEST', 'OTHER', '我的'])
    await chip('TEST').click()
    await expect(once).toBeVisible()
    await expect(weekly).toHaveCount(0)
    await chip('我的').click()
    await expect(chip('我的')).toHaveAttribute('aria-pressed', 'true')
    await expect(weekly).toBeVisible()
    await expect(once).toBeVisible()
    await chip('TEST').click()
    await expect(weekly).toBeVisible()
    await expect(once).toHaveCount(0)
    await expect(assignment).toHaveCount(0)
    await expect(tab(page, '进行中')).toHaveAccessibleName(/1$/)
    await page.screenshot({ path: 'test-results/manual-filter-mine.png' })
    // 「我的」里没有历史作业：说明和课程的不一样；「看全部作业」回到「全部」
    await tab(page, '历史作业').click()
    await expect(page.getByText('「我的」里还没有历史作业')).toBeVisible()
    await page.getByRole('button', { name: '看全部作业' }).click()
    await expect(chip('全部')).toHaveAttribute('aria-pressed', 'true')
    await tab(page, '进行中').click()
    for (const name of ['TEST', 'OTHER', '我的']) await chip(name).click()
    await expect(chip('全部')).toHaveAttribute('aria-pressed', 'true')
    await expect(chip('我的')).toHaveAttribute('aria-pressed', 'false')
    await expect(weekly).toBeVisible()
    await expect(once).toBeVisible()
    expect(await chip('我的').evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0\.15s/)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect(await chip('我的').evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s(, 0s)*$/)
    await page.emulateMedia({ reducedMotion: null })

    // ---- 编辑 ----
    await weekly.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '编辑' }).click()
    const d3 = page.getByRole('dialog', { name: '编辑作业' })
    await expect(d3.getByLabel('作业名称')).toHaveValue('每周物理练习')
    await d3.getByLabel('作业名称').fill('每周物理练习（第二版）')
    await d3.getByRole('button', { name: '保存' }).click()
    await expect(card(page, '每周物理练习（第二版）')).toBeVisible()

    // ---- 重启后还在 ----
    await app.close()
    ;({ app, page } = await launchApp({ userData: ctx.paths.userData, env }))
    await expect(card(page, '每周物理练习（第二版）')).toBeVisible()
    await expect(card(page, '补交实验报告')).toBeVisible()

    // ---- 删除（先确认）----
    const target = card(page, '补交实验报告')
    await target.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '删除这个作业' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '删除' }).click()
    await expect(target).toHaveCount(0)
    await expect(card(page, '每周物理练习（第二版）')).toBeVisible()
  } finally {
    await app.close()
    removeDir(root)
  }
})
