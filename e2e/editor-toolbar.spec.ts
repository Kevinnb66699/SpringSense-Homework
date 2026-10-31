// 编辑器的格式工具条在窄的地方不叠在一起（离线）：窗口最小、文件栏和右栏拉到最宽时，图片提示先藏起来，再只留图标，
// 还放不下就折到第二行；每个按钮都在编辑区里、互不重叠，只留图标时名字照样是「加粗」等（读屏、悬停提示）
import { expect, test, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('editor-toolbar-')
let launched: LaunchedApp
let page: Page

/** 工具条里看得见的按钮、提示：相对编辑区的位置 */
async function layout(): Promise<{ editor: { left: number; right: number }; items: { name: string; left: number; right: number; top: number; bottom: number }[]; hint: boolean }> {
  return page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).evaluate((bar) => {
    const box = (bar.parentElement as HTMLElement).getBoundingClientRect()
    const items = [...bar.querySelectorAll<HTMLElement>(':scope > button, :scope > div > button, :scope > span')]
      .filter((el) => el.offsetParent && el.getBoundingClientRect().width > 1)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { name: el.getAttribute('aria-label') ?? el.textContent ?? '', left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      })
      .filter((x) => x.name)
    const hint = [...bar.querySelectorAll('span')].some((s) => s.textContent?.includes('assets/') && (s as HTMLElement).offsetParent)
    return { editor: { left: box.left, right: box.right }, items, hint }
  })
}

async function setWindow(width: number, leftW: number, rightW: number): Promise<void> {
  await page.evaluate(([l, r]) => localStorage.setItem('ss.workspace.layout', JSON.stringify({ leftW: l, rightW: r, leftOpen: true, rightOpen: true, termH: 240 })), [leftW, rightW])
  await launched.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 760), width)
  await page.reload()
  await expect(page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })).toBeVisible({ timeout: 20_000 })
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 工具条\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/answer.md': '# 我的答案\n\n第一段。\n' })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  await page.getByText('assignment-01').first().click()
  await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
  await expect(page.getByRole('tab', { name: 'answer.md', exact: true })).toHaveAttribute('aria-selected', 'true')
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

for (const [width, leftW, rightW, expectHint, expectLabels] of [
  [1440, 244, 340, true, true],
  [1280, 244, 340, false, true],
  [1024, 244, 340, false, false],
  [1024, 420, 480, false, false]
] as const) {
  test(`窗口 ${width}、文件栏 ${leftW}、右栏 ${rightW}：工具条按钮都在编辑区里，互不重叠`, async () => {
    await setWindow(width, leftW, rightW)
    const { editor, items, hint } = await layout()
    expect(hint).toBe(expectHint)
    const names = items.map((i) => i.name)
    for (const n of ['标题', '加粗', '列表', '公式', '表格', '图片']) expect(names).toContain(n)
    for (const it of items) {
      expect.soft(it.left, `${it.name} 左边在编辑区里`).toBeGreaterThanOrEqual(editor.left - 0.5)
      expect.soft(it.right, `${it.name} 右边在编辑区里`).toBeLessThanOrEqual(editor.right + 0.5)
    }
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]
        const b = items[j]
        const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
        expect.soft(overlap, `${a.name} 和 ${b.name} 不重叠`).toBe(false)
      }
    // 只留图标时：按钮上看不到字，但名字照样在（读屏、悬停提示）
    const bold = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).getByRole('button', { name: '加粗' })
    await expect(bold).toBeVisible()
    expect(((await bold.innerText()).trim().length > 0)).toBe(expectLabels)
    await page.screenshot({ path: `test-results/editor-toolbar-${width}-${leftW}-${rightW}.png` })
  })
}
