// 使用指南（离线）：顶栏「?」按页面显示这一页的帮助、「打开完整使用指南」到 /guide 并滚到那一部分；指南的搜索只留对上的；
// 第一次打开时的引导只自动放一次（一开始放就记进 config.json，跳过后重启不再出现），一步一步亮出界面上真的东西，
// 上一步 / 下一步 / ← → / Esc；放着的时候弹出了弹窗先停下、关了从那一步接着放；指南里「重新看一遍引导」从头再放；
// 顶栏「?」用键盘打开时焦点进弹层、Esc 回到「?」；功能旁边的小「?」悬停、点一下、键盘都能打开，弹窗里按 Esc 先收起说明再关弹窗；
// 动画（规则 6）：只测最终状态，和减少动态效果时过渡为 0、antd 弹层不放动画。截图在 test-results/guide-*.png。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

test.describe.configure({ mode: 'serial' })

const root = makeTempDir('guide-e2e-')
let userData = ''
let app: ElectronApplication
let page: Page

/** 引导打开：这一回要自动放（launchApp 默认关掉） */
const TOUR_ON = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_NO_TOUR: '' }

const config = (): Record<string, unknown> => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8'))
const tour = (): Locator => page.locator('[data-guide-tour] [role="dialog"]')
const help = (): Locator => page.getByRole('banner').getByRole('button', { name: '使用帮助', exact: true })
const helpPop = (): Locator => page.getByRole('dialog', { name: /^使用帮助：/ })

/** 模拟更新器发出的状态（同 update-prompt.spec.ts） */
async function sendUpdate(state: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ BrowserWindow }, s) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('app-event', {
        type: 'update-state',
        state: { current: { code: '0.2.16', shell: '0.2.12', source: 'hot' }, checkedAt: new Date().toISOString(), ...s }
      })
  }, state)
}

async function launch(env: Record<string, string> = TOUR_ON): Promise<void> {
  const launched = await launchApp({ userData, env })
  app = launched.app
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await expect(page.locator('[aria-label="作业分类"]')).toBeVisible({ timeout: 30_000 })
}

/** antd 弹层的出现动画放完了：完全不透明、没有 ss-pop 的类（只看 toBeVisible 的话，透明度 0 的也算看得见） */
async function settled(inside: Locator): Promise<void> {
  const root = page.locator('.ant-popover').filter({ has: inside })
  await expect.poll(() => root.evaluate((el) => `${/ss-pop/.test(el.className)} ${getComputedStyle(el).opacity}`)).toBe('false 1')
}

/** 亮出来的框盖住了这个元素（框比元素大一圈，放完滑动之后） */
async function spotCovers(target: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const t = await target.boundingBox()
      const s = await page.locator('[data-tour-spot]').boundingBox()
      if (!t || !s) return false
      return s.x <= t.x + 0.5 && s.y <= t.y + 0.5 && s.x + s.width >= t.x + t.width - 0.5 && s.y + s.height >= t.y + t.height - 0.5
    })
    .toBe(true)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  userData = ctx.paths.userData
  const fixture = await createCourseFixture(root, {
    'README.md': '# 2026-PHY1\n',
    'assignment-01/README.md': '# 作业 1：牛顿定律\n\n截止时间：2099 年 1 月 1 日 21:00\n'
  })
  await cloneFixtureCourse(ctx, fixture, 'student__2026-PHY1')
  // 还没放过引导（老用户第一次用这个版本时也是这样：配置里没有这一项）
  expect(ctx.config.get().guideTourSeen).toBeUndefined()
  await launch()
})

test.afterAll(async () => {
  await app?.close()
  removeDir(root)
})

test('第一次打开：引导自动出来，一开始就记下放过了；一步一步亮出界面上的东西，上一步 / 下一步 / ← →', async () => {
  await expect(tour()).toBeVisible({ timeout: 15_000 })
  await expect(tour().getByRole('heading', { name: '欢迎使用 SpringSense Homework' })).toBeVisible()
  // 一共 13 步（导航栏里有「作业广场」）
  await expect(tour()).toContainText('第 1 步，共 13 步')
  await expect(tour().getByRole('button', { name: '上一步' })).toBeDisabled()
  // 焦点在卡片上（和 antd 的弹窗一样，按钮上不亮焦点框），Enter = 下一步、← 回来
  await expect(tour()).toBeFocused()
  await expect(tour().getByRole('button', { name: '下一步' })).not.toBeFocused()
  await page.keyboard.press('Enter')
  await expect(tour()).toContainText('第 2 步，共 13 步')
  await page.keyboard.press('ArrowLeft')
  await expect(tour()).toContainText('第 1 步，共 13 步')
  // 按钮和别的弹窗一样是 antd 的（主题里的按钮高度 34px）
  for (const name of ['跳过', '上一步', '下一步']) {
    await expect(tour().getByRole('button', { name })).toHaveClass(/\bant-btn\b/)
    await expect(tour().getByRole('button', { name })).toHaveCSS('height', '34px')
  }
  await expect.poll(() => config().guideTourSeen).toBe(true)
  await page.screenshot({ path: 'test-results/guide-tour-welcome.png' })

  // 盖着的时候点不到下面的界面
  await expect(nav(page, '设置')).toBeVisible()
  const hit = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('nav[aria-label="主导航"] button')).find((x) => x.textContent?.trim() === '设置') as HTMLElement
    const r = b.getBoundingClientRect()
    return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-guide-tour]')
  })
  expect(hit).toBe(true)

  await tour().getByRole('button', { name: '下一步' }).click()
  await expect(tour().getByRole('heading', { name: '作业看板', exact: true })).toBeVisible()
  await expect(tour()).toContainText('第 2 步，共 13 步')
  await spotCovers(nav(page, '作业看板'))
  await page.screenshot({ path: 'test-results/guide-tour-nav.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/guide-tour-nav-dark.png' })
  await page.emulateMedia({ colorScheme: 'light' })

  await page.keyboard.press('ArrowRight')
  await expect(tour().getByRole('heading', { name: '进行中 / 历史作业' })).toBeVisible()
  await spotCovers(page.locator('[aria-label="作业分类"]'))
  await page.keyboard.press('ArrowRight')
  await expect(tour().getByRole('heading', { name: '添加作业' })).toBeVisible()
  await spotCovers(page.getByRole('main').getByRole('button', { name: '添加作业' }))
  await page.keyboard.press('ArrowLeft')
  await expect(tour().getByRole('heading', { name: '进行中 / 历史作业' })).toBeVisible()
  await tour().getByRole('button', { name: '下一步' }).click()
  await tour().getByRole('button', { name: '下一步' }).click()
  await expect(tour().getByRole('heading', { name: '按课程筛选' })).toBeVisible()
  await tour().getByRole('button', { name: '下一步' }).click()
  await expect(tour().getByRole('heading', { name: '刷新', exact: true })).toBeVisible()
  await spotCovers(page.getByRole('banner').getByRole('button', { name: '刷新', exact: true }))
  await page.screenshot({ path: 'test-results/guide-tour-refresh.png' })
  // Tab 只在卡片的按钮里转
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-guide-tour]'))).toBe(true)
  }
  // 作业广场、备忘录、笔记、课程管理、外观壁纸、设置（导航栏从上到下），最后是「?」
  for (const title of ['作业广场', '备忘录', '笔记', '课程管理', '外观壁纸', '设置']) {
    await tour().getByRole('button', { name: '下一步' }).click()
    await expect(tour().getByRole('heading', { name: title, exact: true })).toBeVisible()
  }
  await tour().getByRole('button', { name: '下一步' }).click()
  await expect(tour().getByRole('heading', { name: '不会用的时候点这里' })).toBeVisible()
  await expect(tour()).toContainText('第 13 步，共 13 步')
  await spotCovers(help())
  await page.screenshot({ path: 'test-results/guide-tour-help.png' })
  // 最后一步：「完成」
  await expect(tour().getByRole('button', { name: '完成' })).toBeVisible()
  await tour().getByRole('button', { name: '上一步' }).click()
  await expect(tour().getByRole('heading', { name: '设置', exact: true })).toBeVisible()
  // 跳过：放完淡出后拿掉
  await tour().getByRole('button', { name: '跳过' }).click()
  await expect(page.locator('[data-guide-tour]')).toHaveCount(0)
  expect(config().guideTourSeen).toBe(true)
})

test('跳过之后重启应用：引导不再自动出来', async () => {
  await app.close()
  await launch()
  await expect(page.getByRole('button', { name: '牛顿定律' }).or(page.getByText('assignment-01')).first()).toBeVisible()
  // 引导要等看板画好后 0.5 秒才开始：多等一会儿也没有
  await page.waitForTimeout(2000)
  await expect(page.locator('[data-guide-tour]')).toHaveCount(0)
})

test('顶栏「?」：每一页显示这一页能做什么和快捷键，Esc 关上；「打开完整使用指南」到 /guide 滚到那一部分', async () => {
  // 键盘：Tab 到「?」上按 Enter，焦点进弹层（弹层挂在 body 最后）；Esc 关上回到「?」；Tab 出弹层也关上，接着从「?」往后走
  const link = (): Locator => helpPop().getByRole('button', { name: '打开完整使用指南' })
  await page.getByRole('banner').getByRole('button', { name: '刷新', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(help()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(helpPop()).toBeVisible()
  await expect(link()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(helpPop()).toBeHidden()
  await expect(help()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(link()).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(helpPop()).toBeHidden()
  await expect(help()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(link()).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(helpPop()).toBeHidden()
  // 到了顶栏下面的页面内容里（看板上的第一个能按的），没丢到 body 上
  expect(await page.evaluate(() => !!document.activeElement?.closest('main'))).toBe(true)

  await help().click()
  await expect(helpPop()).toBeVisible()
  // 用鼠标点开的不动焦点
  await expect(link()).not.toBeFocused()
  await expect(helpPop()).toHaveAccessibleName('使用帮助：作业看板')
  await expect(helpPop()).toContainText('「添加作业」')
  await expect(help()).toHaveAttribute('aria-expanded', 'true')
  await settled(helpPop())
  await page.screenshot({ path: 'test-results/guide-help-board.png' })
  await page.keyboard.press('Escape')
  await expect(helpPop()).toBeHidden()

  await nav(page, '备忘录').click()
  await expect(page.getByRole('banner').getByRole('heading', { name: '备忘录' })).toBeVisible()
  await help().click()
  await expect(helpPop()).toHaveAccessibleName('使用帮助：备忘录')
  await expect(helpPop().getByText('快捷键')).toBeVisible()
  await expect(helpPop().locator('kbd', { hasText: '↵' })).toBeVisible()
  await helpPop().getByRole('button', { name: '打开完整使用指南' }).click()
  await expect(page.getByRole('banner').getByRole('heading', { name: '使用指南', exact: true })).toBeVisible()
  await expect(helpPop()).toBeHidden()
  // 滚到了「备忘录」那一部分：它在窗口里，上面的「作业看板」滚出去了
  const memos = page.locator('#guide-memos')
  await expect(memos).toBeInViewport()
  await expect(page.locator('#guide-board-cards')).not.toBeInViewport()
  // 导航栏里没有哪一项是当前页
  await expect(page.getByRole('navigation', { name: '主导航' }).locator('[aria-current="page"]')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/guide-page-memos.png' })

  // 作业工作区的帮助：有工作区的快捷键
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await expect(page.getByRole('banner').getByRole('button', { name: '返回看板' })).toBeVisible()
  await help().click()
  await expect(helpPop()).toHaveAccessibleName('使用帮助：作业工作区')
  await expect(helpPop().locator('kbd', { hasText: '⌘J' })).toBeVisible()
  await help().click()
  await expect(helpPop()).toBeHidden()
})

test('指南搜索：只留对上的小节和快捷键、标出搜到的字；什么都没找到时说一声；清空后全部回来', async () => {
  await help().click()
  await helpPop().getByRole('button', { name: '打开完整使用指南' }).click()
  const search = page.getByRole('textbox', { name: '搜索使用指南' })
  await expect(search).toBeVisible()
  const status = page.getByRole('main').getByRole('status')
  await expect(status).toHaveText(/^\d+ 个功能 · \d+ 个快捷键$/)

  await search.fill('⌘F')
  await expect(status).toHaveText(/^找到 \d+ 条$/)
  await expect(page.locator('[data-guide-section="ws-find"]')).toBeVisible()
  await expect(page.locator('[data-guide-section="ws-submit"]')).toBeHidden()
  await expect(page.locator('#guide-memos')).toBeHidden()
  // 快捷键表只剩 ⌘F、⌥⌘F 和表格的「上方插入行」⇧⌘F 三行
  const rows = page.getByRole('table', { name: '快捷键' }).getByRole('row')
  await expect.poll(() => rows.evaluateAll((els) => els.filter((e) => getComputedStyle(e).visibility !== 'hidden').length)).toBe(4)
  // 键帽标出来了
  await expect(page.locator('[data-guide-section="ws-find"] kbd', { hasText: /^⌘F$/ }).first()).toHaveClass(/kbdHit/)
  await page.screenshot({ path: 'test-results/guide-search-key.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/guide-search-key-dark.png' })
  await page.emulateMedia({ colorScheme: 'light' })

  await search.fill('备忘录 图片')
  await expect(page.locator('[data-guide-section="memo-details"]')).toBeVisible()
  await expect(page.locator('[data-guide-section="memo-basic"]')).toBeHidden()
  await expect(page.locator('[data-guide-section="memo-details"] mark').first()).toHaveText('图片')

  await search.fill('这个词不会出现在指南里')
  await expect(status).toHaveText('没有找到')
  await expect(page.getByText('没有找到「这个词不会出现在指南里」')).toBeVisible()

  await search.fill('')
  await expect(status).toHaveText(/^\d+ 个功能 · \d+ 个快捷键$/)
  await expect(page.locator('[data-guide-section="ws-submit"]')).toBeVisible()
  await expect(page.locator('#guide-memos')).toBeVisible()
  await expect(page.getByText('没有找到「这个词不会出现在指南里」')).toBeHidden()

  // 目录：点了滚过去
  await page.getByRole('navigation', { name: '使用指南目录' }).getByRole('button', { name: '快捷键' }).click()
  await expect(page.getByRole('table', { name: '快捷键' })).toBeInViewport()
})

test('「重新看一遍引导」：回到看板从第一步放；中途弹出了弹窗先停下、关了从那一步接着放；Esc 关掉，焦点回去', async () => {
  await page.getByRole('button', { name: '重新看一遍引导' }).click()
  await expect(page.getByRole('banner').getByRole('heading', { name: '作业看板', exact: true })).toBeVisible()
  await expect(tour()).toBeVisible({ timeout: 10_000 })
  await expect(tour()).toContainText('第 1 步，共 13 步')
  await tour().getByRole('button', { name: '下一步' }).click()
  await expect(tour().getByRole('heading', { name: '作业看板', exact: true })).toBeVisible()

  // 放着的时候新版本下载好了（启动刷新后的「老师给了新的评语」也一样）：引导停下，弹窗露出来、焦点在弹窗里、点得到
  await sendUpdate({ status: 'ready', version: '9.9.9', notes: null })
  const prompt = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '新版本 9.9.9 已下载好' }) })
  await expect(prompt).toBeVisible()
  await expect(page.locator('[data-guide-tour]')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.ant-modal-wrap'))).toBe(true)
  await page.waitForTimeout(800)
  await expect(page.locator('[data-guide-tour]')).toHaveCount(0)
  await prompt.getByRole('button', { name: '稍后' }).click()
  await expect(prompt).toHaveCount(0)
  // 弹窗关了：从停下的那一步接着放，焦点回到卡片上
  await expect(tour()).toBeVisible({ timeout: 10_000 })
  await expect(tour().getByRole('heading', { name: '作业看板', exact: true })).toBeVisible()
  await expect(tour()).toContainText('第 2 步，共 13 步')
  await expect(tour()).toBeFocused()
  await spotCovers(nav(page, '作业看板'))
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-guide-tour]')).toHaveCount(0)
  expect(config().guideTourSeen).toBe(true)
  // 顶栏的「重启以更新」收起来，后面的用例按没有更新提示的顶栏量
  await sendUpdate({ status: 'up-to-date' })
  await expect(page.getByRole('banner').getByRole('button', { name: /^新版本 / })).toHaveCount(0)
})

test('功能旁边的小「?」：鼠标停上去显示、移开收起；点一下固定住，点别处收起；键盘 Tab 到上面也显示，Esc 收起', async () => {
  await nav(page, '设置').click()
  const hint = page.locator('[data-help-hint="autoRefresh"]')
  const pop = page.locator('[data-help-hint-pop="autoRefresh"]')
  await hint.scrollIntoViewIfNeeded()
  await expect(hint).toHaveAccessibleName('说明：自动刷新')
  // 「?」不在 <label> 里：下拉框的名字里没有「说明：…」
  await expect(page.getByRole('combobox', { name: '多久刷新一次', exact: true })).toBeVisible()
  await hint.hover()
  await expect(pop).toBeVisible()
  await expect(pop).toContainText('电脑醒来后会补上错过的那次')
  await settled(pop)
  await page.screenshot({ path: 'test-results/guide-hint-hover.png' })
  await page.mouse.move(5, 700)
  await expect(pop).toBeHidden()

  await hint.click()
  await expect(pop).toBeVisible()
  await page.mouse.move(5, 700)
  await page.waitForTimeout(400)
  await expect(pop).toBeVisible()
  await page.getByRole('banner').getByRole('heading', { name: '设置' }).click()
  await expect(pop).toBeHidden()

  // 键盘：从前一个能聚焦的东西 Tab 过来
  await hint.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(hint).toBeFocused()
  await expect(pop).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pop).toBeHidden()

  // 别的几处：设置里的 Token / SSH，外观的玻璃材质、备忘录的自动排序、工作区的文件栏和 AI 检查（免费 AI 那一条 E2E 里没有转发服务，不显示）
  await page.locator('[data-help-hint="tokenOrSsh"]').click()
  await expect(page.locator('[data-help-hint-pop="tokenOrSsh"]')).toContainText('git@github.com')
  await page.locator('[data-help-hint="tokenOrSsh"]').click()
  await expect(page.locator('[data-help-hint-pop="tokenOrSsh"]')).toBeHidden()
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '外观壁纸', exact: true }).click()
  await page.getByRole('tab', { name: '玻璃效果' }).click()
  await page.locator('[data-help-hint="glassMaterial"]').click()
  await expect(page.locator('[data-help-hint-pop="glassMaterial"]')).toContainText('液态')
  await page.keyboard.press('Escape')
  await nav(page, '备忘录').click()
  await page.locator('[data-help-hint="memoSort"]').hover()
  await expect(page.locator('[data-help-hint-pop="memoSort"]')).toBeVisible()
  await nav(page, '作业看板').click()
  await page.getByText('assignment-01').first().click()
  await page.locator('[data-help-hint="fileUndo"]').click()
  await expect(page.locator('[data-help-hint-pop="fileUndo"]')).toContainText('⇧⌘Z')
  // 照说明按 ⌘Z（焦点还在「?」上，也在文件栏里）：算文件栏的（还没有文件操作：说没有可以撤销的），不交给菜单栏的「撤销」
  await page.keyboard.press('Meta+KeyZ')
  await expect(page.getByText('没有可以撤销的文件操作')).toBeVisible()
  await page.locator('[data-help-hint="fileUndo"]').click()
  await page.getByRole('tab', { name: 'AI 检查' }).click()
  // 等「会发送给 …」读出来（读出来之前标题短一些，「?」会挪位置）
  await expect(page.getByRole('group', { name: '会发送的内容' })).toContainText('会发送给')
  await page.locator('[data-help-hint="aiCheckSent"]').hover()
  await expect(page.locator('[data-help-hint-pop="aiCheckSent"]')).toContainText('最多 40 个文件')
  await settled(page.locator('[data-help-hint-pop="aiCheckSent"]'))
  await page.screenshot({ path: 'test-results/guide-hint-ai-check.png' })
  await page.mouse.move(5, 700)
  await nav(page, '作业看板').click()

  // 弹窗里的小「?」（修改截止时间）：焦点不在「?」上时按 Esc，先收起说明（固定住的、悬停打开的都是），再按一次才关弹窗
  await page.locator('article').filter({ hasText: 'assignment-01' }).getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: '修改截止时间' }).click()
  const modal = page.getByRole('dialog', { name: '修改截止时间' })
  await expect(modal).toBeVisible()
  const deadline = modal.locator('[data-help-hint="deadline"]')
  const deadlinePop = page.locator('[data-help-hint-pop="deadline"]')
  // 键盘：Tab 到「?」上按 Enter 固定住，再 Tab 走开（说明还开着）
  await modal.getByRole('button', { name: '取消' }).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(deadline).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(modal.getByRole('button', { name: '取消' })).toBeFocused()
  await expect(deadlinePop).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(deadlinePop).toBeHidden()
  await expect(modal).toBeVisible()
  // 鼠标停在「?」上、焦点在「取消」上
  await deadline.hover()
  await expect(deadlinePop).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(deadlinePop).toBeHidden()
  await expect(modal).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await page.mouse.move(5, 700)
})

test('窗口最窄（1024）：「?」在顶栏最右边、点得到，弹层在窗口里', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 760))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1024)
  const box = await help().boundingBox()
  const header = await page.getByRole('banner').boundingBox()
  expect(box && header && box.x + box.width <= header.x + header.width - 16).toBe(true)
  await help().click()
  await expect(helpPop()).toBeVisible()
  const pop = await helpPop().boundingBox()
  expect(pop && pop.x >= 0 && pop.x + pop.width <= 1024).toBe(true)
  await page.keyboard.press('Escape')
  await expect(helpPop()).toBeHidden()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
})

test('动画（规则 6）：弹层、引导、搜索收起都用 tokens 的时长；减少动态效果时都是 0、antd 弹层不放动画', async () => {
  // 把时长调长，看得到在放的样子
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--ss-motion-fast', '1500ms')
    document.documentElement.style.setProperty('--ss-motion', '1500ms')
  })
  await help().click()
  const popRoot = page.locator('.ant-popover').filter({ has: helpPop() })
  await expect(popRoot).toHaveClass(/ss-pop-(appear|enter)/)
  // antd 先量位置（prepare）、再开始（start），然后才是放动画的 active
  await expect.poll(() => popRoot.evaluate((el) => `${el.className} ${getComputedStyle(el).transitionDuration}`)).toMatch(/ss-pop-(appear|enter)-active.* 1\.5s/)
  await page.keyboard.press('Escape')
  // 关的时候先放完淡出
  await expect(popRoot).toHaveClass(/ss-pop-leave/)
  await expect(popRoot).toBeHidden({ timeout: 5000 })

  await page.evaluate(() => {
    document.documentElement.style.removeProperty('--ss-motion-fast')
    document.documentElement.style.removeProperty('--ss-motion')
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ss-motion').trim())).toBe('0ms')
    await help().click()
    await expect(helpPop()).toBeVisible()
    // antd 只留一帧量位置（prepare），不放动画：马上就是最后的样子（完全不透明、没有 ss-pop 的类）
    const shown = page.locator('.ant-popover').filter({ has: helpPop() })
    await expect.poll(() => shown.evaluate((el) => `${/ss-pop/.test(el.className)} ${getComputedStyle(el).opacity}`), { timeout: 300 }).toBe('false 1')
    await helpPop().getByRole('button', { name: '打开完整使用指南' }).click()
    await expect(page.getByRole('textbox', { name: '搜索使用指南' })).toBeVisible()
    const fold = page.locator('[data-guide-section="ws-submit"]').locator('xpath=../..')
    expect(await fold.evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s(, 0s)*$/)
    await page.getByRole('textbox', { name: '搜索使用指南' }).fill('⌘F')
    await expect(page.locator('[data-guide-section="ws-submit"]')).toBeHidden()
    await page.getByRole('textbox', { name: '搜索使用指南' }).fill('')
    await page.getByRole('button', { name: '重新看一遍引导' }).click()
    await expect(tour()).toBeVisible({ timeout: 10_000 })
    const motion = await page.evaluate(() => {
      const root = document.querySelector('[data-guide-tour]') as HTMLElement
      const spot = document.querySelector('[data-tour-spot]') as HTMLElement
      const card = root.querySelector('[role="dialog"]') as HTMLElement
      return { root: getComputedStyle(root).animationDuration, spot: getComputedStyle(spot).transitionDuration, card: getComputedStyle(card).transitionDuration }
    })
    expect(motion.root).toBe('0s')
    expect(motion.spot).toMatch(/^0s(, 0s)*$/)
    expect(motion.card).toMatch(/^0s(, 0s)*$/)
    await tour().getByRole('button', { name: '下一步' }).click()
    await spotCovers(nav(page, '作业看板'))
    // 关掉马上就没了
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-guide-tour]')).toHaveCount(0, { timeout: 500 })
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('新用户还没有课程：先做首次使用的引导清单，引导等看板出来了再放（这时不放、也不记放过）', async () => {
  const fresh = makeTempDir('guide-e2e-fresh-')
  const launched = await launchApp({ userData: join(fresh, 'userData'), env: TOUR_ON })
  try {
    await expect(launched.page.getByRole('heading', { name: '开始使用 SpringSense Homework' })).toBeVisible({ timeout: 30_000 })
    await launched.page.waitForTimeout(2000)
    await expect(launched.page.locator('[data-guide-tour]')).toHaveCount(0)
    // 清单上的按钮照样点得到
    await expect(launched.page.getByRole('button', { name: '去连接' })).toBeEnabled()
    const cfg = join(fresh, 'userData', 'config.json')
    const seen = existsSync(cfg) ? JSON.parse(readFileSync(cfg, 'utf8')).guideTourSeen : undefined
    expect(seen).toBeUndefined()
  } finally {
    await launched.app.close()
    removeDir(fresh)
  }
})
