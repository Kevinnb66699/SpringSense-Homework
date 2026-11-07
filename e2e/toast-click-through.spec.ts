// 轻提示不挡同一行的按钮（#32，离线）：提示还在顶栏下方居中，只有看得见的提示框接点击；外面那条整行宽的透明条、提示上方的悬停桥都不接，
// 同一行里提示框外面的按钮照样点得到。提示里的「撤销」照样能点，鼠标停在提示上照样不消失。
// 系统设置了「减少动态效果」：提示不动（antd 的动画关掉，过渡时长 0）、照样按时消失、不卡住；弹窗、下拉菜单、分段控件、开关照样开关；
// 运行中切换「减少动态效果」不会把整个界面卸掉重建。
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createManualAssignment } from '../src/main/core/manualAssignments'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('toast-e2e-')
let launched: LaunchedApp
let page: Page

const TITLE = '科技史作业'
const card = (): Locator => page.getByRole('article', { name: new RegExp(`^${TITLE}（手动添加的作业 · `) })
const complete = (): Locator => card().getByRole('button', { name: new RegExp(`^完成「${TITLE}」.+截止的这一期$`) })
const tab = (name: '进行中' | '历史作业'): Locator => page.getByRole('radio', { name: new RegExp(`^${name}`) })
const doneToast = (): Locator => page.locator('.ant-message-notice').filter({ hasText: `「${TITLE}」这一期已完成` })
const hiddenSwitch = (): Locator => page.getByRole('switch', { name: '显示已隐藏的项目' })

/**
 * 看板筛选那一行（作业分类、添加作业、课程筛选、显示已隐藏的项目）里每个控件的中心点，点下去落在谁身上；
 * 和看得见的提示框重叠的控件不算（那部分本来就该被提示盖住）。band：这一行和提示框在不在同一个高度（不在的话测不出什么）
 */
function hitRow(): Promise<{ name: string; ok: boolean; band: boolean }[]> {
  return page.evaluate(() => {
    const notices = [...document.querySelectorAll('.ant-message-notice')].map((n) => n.getBoundingClientRect())
    const overlaps = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
    const bar = document.querySelector('[aria-label="作业分类"]')!.parentElement!
    const controls = [...bar.querySelectorAll<HTMLElement>('.ant-segmented-item, button, .ant-switch')]
    return controls
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && !notices.some((n) => overlaps(n, r)))
      .map(({ el, r }) => {
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return { name: el.textContent?.trim() || el.getAttribute('aria-label') || '', ok: !!hit && el.contains(hit), band: notices.some((n) => n.top < r.bottom && n.bottom > r.top) }
      })
  })
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  // 有一门课：筛选那一行有课程按钮
  await cloneFixtureCourse(ctx, await createCourseFixture(root))
  const day = (new Date().getDay() + 2) % 7
  createManualAssignment(ctx, { title: TITLE, note: '', courseId: null, schedule: { kind: 'weekly', weekdays: [day], time: '21:00' } })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await expect(complete()).toBeVisible()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('提示显示着时，同一行里提示框外面的按钮照样点得到；提示里的「撤销」能点，鼠标停在提示上不消失', async () => {
  // ---- 鼠标停在提示上：过了它的时长（3 秒）也不消失；「撤销」照样能点 ----
  await complete().click()
  await expect(doneToast()).toBeVisible()
  await doneToast().hover()
  await page.waitForTimeout(4000)
  await expect(doneToast()).toBeVisible()
  await doneToast().getByRole('button', { name: '撤销' }).click()
  await expect(page.locator('.ant-message-notice').filter({ hasText: '已撤销完成' })).toBeVisible()
  await expect(complete()).toBeVisible()
  // 点了「撤销」的那条提示收起
  await expect(doneToast()).toHaveCount(0)

  // ---- 再完成一次：两条提示叠着（透明条更高）；提示框外面的按钮都点得到 ----
  await complete().click()
  await expect(doneToast()).toBeVisible()
  // 先停在提示上，量的时候它不会走
  await doneToast().hover()
  const hits = await hitRow()
  expect(hits.filter((h) => h.band).map((h) => h.name)).toEqual(expect.arrayContaining(['显示已隐藏的项目']))
  expect(hits.filter((h) => h.band).length).toBeGreaterThanOrEqual(3)
  expect(hits.filter((h) => !h.ok)).toEqual([])
  // 提示上方 16px（以前是悬停桥）也不归提示
  const above = await doneToast().evaluate((n) => {
    const r = n.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top - 8)
    return !!hit && !n.contains(hit)
  })
  expect(above).toBe(true)
  // 真的点：右边的开关、左边的分类（点的时候提示还在）
  await hiddenSwitch().click()
  await expect(hiddenSwitch()).toHaveAttribute('aria-checked', 'true')
  await tab('历史作业').click()
  await expect(tab('历史作业')).toBeChecked()
  await expect(doneToast()).toBeVisible()
  await hiddenSwitch().click()
  await expect(hiddenSwitch()).toHaveAttribute('aria-checked', 'false')
  await page.screenshot({ path: 'test-results/toast-click-through.png' })

  // 撤销回来，提示都走了
  await card().getByRole('button', { name: new RegExp(`^撤销完成「${TITLE}」`) }).click()
  await tab('进行中').click()
  await expect(complete()).toBeVisible()
  await expect(page.locator('.ant-message-notice')).toHaveCount(0, { timeout: 15_000 })
})

test('系统设置了「减少动态效果」：提示不动、按时消失；弹窗、下拉菜单、分段控件、开关照样开关；切换时界面不重建', async () => {
  // 记下界面上一直在的元素（主导航、看板的分类控件）：切换「减少动态效果」后还是同一个（没有被卸掉重建）
  await page.evaluate(() => {
    const w = window as unknown as Record<string, Element | null>
    w.__nav = document.querySelector('nav')
    w.__tabs = document.querySelector('[aria-label="作业分类"]')
  })
  const same = (): Promise<boolean> =>
    page.evaluate(() => {
      const w = window as unknown as Record<string, Element | null>
      return !!w.__nav && !!w.__tabs && document.contains(w.__nav) && document.contains(w.__tabs)
    })

  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await page.waitForTimeout(300)
    expect(await same()).toBe(true)

    // 提示：过渡时长 0、没有淡入淡出的类；3 秒后拿掉（不卡在「离开」的状态挡着点击）
    await complete().click()
    await expect(doneToast()).toBeVisible()
    expect(await doneToast().evaluate((n) => ({ duration: getComputedStyle(n).transitionDuration, fade: /fade/.test(n.className) }))).toEqual({
      duration: expect.stringMatching(/^0s(, 0s)*$/),
      fade: false
    })
    await expect(page.locator('.ant-message-notice')).toHaveCount(0, { timeout: 10_000 })
    expect((await hitRow()).filter((h) => !h.ok)).toEqual([])

    // 分段控件、开关
    await tab('历史作业').click()
    await expect(tab('历史作业')).toBeChecked()
    await hiddenSwitch().click()
    await expect(hiddenSwitch()).toHaveAttribute('aria-checked', 'true')
    await hiddenSwitch().click()
    await expect(hiddenSwitch()).toHaveAttribute('aria-checked', 'false')

    // 下拉菜单：打开、Esc 收起后拿掉
    await card().getByRole('button', { name: '更多操作' }).click()
    await expect(page.getByRole('menuitem', { name: '编辑' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitem', { name: '编辑' })).toHaveCount(0)

    // 卡片上的撤销（提示同样不动）、回到进行中
    await card().getByRole('button', { name: new RegExp(`^撤销完成「${TITLE}」`) }).click()
    await tab('进行中').click()
    await expect(complete()).toBeVisible()

    // 弹窗：打开、取消后拿掉（不留遮罩）
    await page.getByRole('button', { name: '添加作业' }).click()
    const dialog = page.getByRole('dialog', { name: '添加作业' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.ant-modal-mask:visible')).toHaveCount(0)
    await expect(page.locator('.ant-message-notice')).toHaveCount(0, { timeout: 10_000 })
    expect(await same()).toBe(true)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }

  // 回到平常：界面还是同一个，提示又有淡入
  await page.waitForTimeout(300)
  expect(await same()).toBe(true)
  await complete().click()
  await expect(doneToast()).toBeVisible()
  expect(await doneToast().evaluate((n) => getComputedStyle(n).transitionDuration)).not.toMatch(/^0s(, 0s)*$/)
})
