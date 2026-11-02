// 编辑器可以滚过末尾（和 Cursor、VS Code 一样，离线）：Markdown 编辑器、代码编辑器滚到底时，最后一行停在上面，下面是空白；
// 只读的查看（版本历史等）不加
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('scroll-past-end-')
let launched: LaunchedApp
let page: Page

const paras = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 段：这是一段用来把编辑器撑满的文字。`).join('\n\n')
const code = Array.from({ length: 120 }, (_, i) => `x${i} = ${i}  # 第 ${i + 1} 行`).join('\n')

async function openFile(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
}

/** 滚到最底下：最后一行（lastText）离滚动区上边多远、滚动区多高 */
async function scrollToEnd(scroller: Locator, lastText: string): Promise<{ lastBottom: number; height: number }> {
  return scroller.evaluate((el, text) => {
    el.scrollTop = el.scrollHeight
    const box = el.getBoundingClientRect()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let last: Node | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(text)) last = n
    if (!last) throw new Error('找不到最后一行：' + text)
    const range = document.createRange()
    range.selectNodeContents(last)
    const r = range.getBoundingClientRect()
    return { lastBottom: r.bottom - box.top, height: box.height }
  }, lastText)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 滚动\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/long.md': `# 很长的答案\n\n${paras}\n`, 'assignment-01/main.py': `${code}\n` })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('Markdown 编辑器滚到底：最后一段停在上面，下面是空白', async () => {
  await openFile('long.md')
  const scroller = page.locator('.vditor-ir pre.vditor-reset').filter({ visible: true }).first()
  await expect(scroller).toContainText('第 60 段')
  const { lastBottom, height } = await scrollToEnd(scroller, '第 60 段')
  // 最后一段在上面三分之一里，下面一大片空白（原来滚到底时最后一段贴着底边）
  expect(lastBottom).toBeGreaterThan(0)
  expect(lastBottom).toBeLessThan(height / 3)
  await page.screenshot({ path: 'test-results/scroll-past-end-md.png' })
})

test('代码编辑器滚到底：最后一行停在上面，下面是空白', async () => {
  await openFile('main.py')
  const scroller = page.locator('.cm-scroller').filter({ visible: true }).first()
  await expect(page.locator('.cm-content').filter({ visible: true }).first()).toContainText('x0 = 0')
  // CodeMirror 只画看得见的行：先滚到底，等最后一行画出来
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(page.locator('.cm-line').filter({ hasText: '第 120 行' })).toBeVisible()
  const { lastBottom, height } = await scrollToEnd(scroller, '第 120 行')
  expect(lastBottom).toBeGreaterThan(0)
  expect(lastBottom).toBeLessThan(height / 3)
  await page.screenshot({ path: 'test-results/scroll-past-end-code.png' })
})
