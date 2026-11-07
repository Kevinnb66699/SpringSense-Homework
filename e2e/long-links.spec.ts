// 长链接不撑破卡片（#34，离线）：标题、说明、提交要求里有 300 个字符、不带空格的链接时（手动作业的名称最多 200 个字：名称里放 190 个字符的），
// 手动作业和课程作业的卡片都在卡片里折行，
// 卡片和旁边的一样宽，什么都不伸出卡片，页面不横向滚动；窗口最窄时也一样。链接只是文字（不变成能点的链接）。
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createManualAssignment } from '../src/main/core/manualAssignments'
import { cloneFixtureCourse, createCourseFixture, DEFAULT_COURSE_FILES, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp } from './app'

const URL = `https://mp.weixin.qq.com/s/${'cZJkVTaapHw5Q'.repeat(21)}`.slice(0, 300)

/** 卡片的宽度，和伸出卡片右边的元素、文字被挤出去（横向溢出）的标题 / 说明 / 提交要求（应该都没有） */
function measure(cardEl: Locator): Promise<{ width: number; scroll: number; client: number; sticking: string[] }> {
  return cardEl.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const sticking = [...el.querySelectorAll<HTMLElement>('*')]
      .filter((x) => x.getBoundingClientRect().right > box.right + 1 || (x.matches('h3, h3 button, p, li') && x.scrollWidth > x.clientWidth + 1))
      .map((x) => `${x.tagName.toLowerCase()}.${x.className}`)
    return { width: Math.round(box.width), scroll: el.scrollWidth, client: el.clientWidth, sticking }
  })
}

/** 页面（和看板的滚动区域）没有横向滚动 */
function noHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(() => [document.documentElement, document.body, ...document.querySelectorAll('main, main *')].every((el) => {
    const s = getComputedStyle(el)
    const scrolls = el === document.documentElement || el === document.body || s.overflowX === 'auto' || s.overflowX === 'scroll'
    return !scrolls || el.scrollWidth <= el.clientWidth + 1
  }))
}

test('标题、说明、提交要求里的长链接在卡片里折行：卡片宽度不变，不伸出卡片，页面不横向滚动', async () => {
  const root = makeTempDir('long-links-e2e-')
  const ctx = testContext(root)
  const course = await cloneFixtureCourse(
    ctx,
    await createCourseFixture(root, {
      ...DEFAULT_COURSE_FILES,
      'assignment-03/README.md': `# 阅读论文 ${URL}\n\n截止时间：2099 年 1 月 1 日 21:00\n\n- 提交 ${URL} 里要求的读书笔记\n`
    })
  )
  createManualAssignment(ctx, { title: `阅读数学论文 ${URL.slice(0, 190)}`, note: URL, courseId: course.id, schedule: { kind: 'once', deadline: '2099-01-01T13:00:00.000Z' } })
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  try {
    const manual = page.getByRole('article', { name: /^阅读数学论文 https:/ })
    const courseCard = page.locator('article').filter({ hasText: 'assignment-03' })
    const normal = page.locator('article').filter({ hasText: 'assignment-01' })
    await expect(manual).toBeVisible()
    await expect(courseCard).toBeVisible()
    await expect(normal).toBeVisible()
    // 课程作业的提交要求展开
    await courseCard.getByRole('button', { name: /^提交要求/ }).click()
    await expect(courseCard.getByRole('listitem')).toContainText(URL)
    // 链接只是文字
    await expect(manual.getByRole('link')).toHaveCount(0)
    await expect(courseCard.getByRole('link')).toHaveCount(0)

    for (const size of [null, { width: 1024, height: 700 }]) {
      if (size) await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setSize(s.width, s.height), size)
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size ? 1024 : 1280)
      const base = await measure(normal)
      for (const long of [manual, courseCard]) {
        const m = await measure(long)
        expect(m.sticking).toEqual([])
        expect(m.scroll).toBeLessThanOrEqual(m.client)
        expect(Math.abs(m.width - base.width)).toBeLessThanOrEqual(1)
        // 链接真的在卡片里（折成了好几行），不是被藏起来了
        const title = await long.getByRole('heading').evaluate((h) => h.getBoundingClientRect().height)
        expect(title).toBeGreaterThan(24 * 3)
      }
      expect(await noHorizontalScroll(page)).toBe(true)
      await page.screenshot({ path: `test-results/long-links-${size ? 'narrow' : 'wide'}.png` })
    }
    // 说明（最多两行）：折行后在卡片里，不伸出去
    const note = manual.getByText(URL, { exact: true })
    expect(await note.evaluate((p) => p.scrollWidth <= p.clientWidth)).toBe(true)
  } finally {
    await app.close()
    removeDir(root)
  }
})
