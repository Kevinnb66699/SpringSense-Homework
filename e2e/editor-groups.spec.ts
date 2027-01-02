// 编辑区分成左右两栏（离线，#29）：标签右键「在右边打开 / 移到左边 / 关闭 / 关闭其他」、标签栏最后的「向右拆分」、⌘\、把标签拖到编辑区右半边（拖到另一栏的标签栏、编辑区上）、
// 文件树右键「在右边打开」都能分栏；一个文件只在一栏里（再打开另一栏里的文件是切过去）；两边都能编辑，⌘S 存焦点那一栏的，状态栏、文件树的高亮跟着焦点那一栏；
// ⌘F 在焦点那一栏开查找栏；右边空了合成一栏；标签挪到另一栏时编辑器不重建（撤销记录、滚到哪、PDF 都还在）；「源码 + 预览」在右边照样用；编辑模式、预览开关两栏各用各的；
// 窗口窄（1024）时分栏先收起右栏（第一次提示一下），还不够再收起文件栏；按作业记住分栏（回看板再回来、重新加载页面都还在）；
// 分栏 / 合成一栏、挪过去的标签、拖到编辑区上的提示都有过渡，系统设置了「减少动态效果」时是 0
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const LONG = '# 很长的笔记\n\n' + Array.from({ length: 160 }, (_, i) => `第 ${i + 1} 段：这是一段用来把编辑器撑满的文字。`).join('\n\n') + '\n'
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 28 Tf 40 90 Td (Hello PDF preview) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`

const root = makeTempDir('editor-groups-')
let launched: LaunchedApp
let page: Page
let course: Course
let errors: string[] = []

const A = 'assignment-01'
const leftBar = (): Locator => page.getByRole('tablist', { name: '打开的文件', exact: true })
const rightBar = (): Locator => page.getByRole('tablist', { name: '右边打开的文件', exact: true })
const names = (bar: Locator): Promise<string[]> => bar.getByRole('tab').allInnerTexts()
const tabIn = (bar: Locator, name: string): Locator => bar.getByRole('tab', { name, exact: true })
const anyTab = (name: string): Locator => page.locator('[role="tablist"]').getByRole('tab', { name, exact: true })
/** 这个标签的编辑区（换 Markdown 编辑模式时淡出的那一层不算） */
const pane = (name: string): Locator => page.locator(`[data-pane="${A}/${name}"]:not([data-fading])`)
const editorIn = (name: string): Locator => pane(name).locator('.vditor-ir .vditor-reset')
const status = (): Locator => page.locator('section[aria-label="编辑区"] > [class*="_status_"]')
const body = (): Locator => page.locator('section[aria-label="编辑区"] > [class*="_body_"]')
const zone = (): Locator => page.locator('[data-drop-zone]')
const treeRow = (name: string): Locator => page.getByRole('tree').getByRole('treeitem', { name, exact: true })
const onDisk = (name: string): string => readFileSync(join(course.localPath, A, name), 'utf8')
/** 两栏（左、右）现在多宽 */
const widths = (): Promise<number[]> =>
  page.evaluate(() => [...document.querySelectorAll('section[aria-label="编辑区"] [role="tablist"]')].map((el) => Math.round(el.parentElement!.getBoundingClientRect().width)))

async function enter(): Promise<void> {
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: A }).first().click()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(leftBar().getByRole('tab', { selected: true })).toBeVisible()
}

async function back(): Promise<void> {
  await page.getByRole('button', { name: '返回看板' }).click()
  await expect(leftBar()).toHaveCount(0)
}

async function openInTree(name: string): Promise<void> {
  await treeRow(name).click()
  await expect(anyTab(name)).toHaveAttribute('aria-selected', 'true')
}

/** 现在打开着的右键菜单 */
const openMenus = (): Locator => page.locator('.ant-dropdown:not(.ant-dropdown-hidden)')
const menuItem = (name: string): Locator => openMenus().getByRole('menuitem', { name, exact: true })

/** 分栏 / 合成一栏、左右栏展开 / 收起的动画放完了（动画中途标签栏一直在变宽变窄，跟着鼠标位置出来的右键菜单一滚就收起来） */
const settled = (): Promise<void> => expect(page.locator('[class*="_groupsMoving_"], [class*="_moving_"]')).toHaveCount(0)

/**
 * 在标签上右键：点标签栏里看得见的那一截（标签栏放不下时先滚过去、等滚完）。
 * 不用 locator.click：它点之前自己滚一下（半个像素也算），滚动事件下一帧才到，跟着鼠标位置出来的菜单一滚就收起来了；真的鼠标右键不会滚
 */
async function rightClickTab(name: string): Promise<void> {
  const tab = anyTab(name)
  /** 标签栏里看得见、没被别的（提示等）盖住的那一截的中间 */
  const spot = (): Promise<{ x: number; y: number } | null> =>
    tab.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const bar = el.closest('[role="tablist"]')!.getBoundingClientRect()
      const left = Math.max(r.left, bar.left)
      const right = Math.min(r.right, bar.right)
      const at = { x: (left + right) / 2, y: r.top + r.height / 2 }
      return right - left >= 12 && el.contains(document.elementFromPoint(at.x, at.y)) ? at : null
    })
  if (!(await spot())) {
    await tab.evaluate((el) => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  }
  let at: { x: number; y: number } | null = null
  await expect.poll(async () => (at = await spot())).not.toBeNull()
  await page.mouse.click(at!.x, at!.y, { button: 'right' })
}

/** 标签右键菜单里点 item */
async function tabMenu(name: string, item: '在右边打开' | '移到左边' | '关闭' | '关闭其他'): Promise<void> {
  await settled()
  await rightClickTab(name)
  await expect(openMenus()).toHaveCount(1)
  await menuItem(item).click()
  await expect(openMenus()).toHaveCount(0)
}

/** 合成了一栏（右边的标签栏收起的动画放完拿掉了） */
async function oneGroup(): Promise<void> {
  await expect(rightBar()).toHaveCount(0)
  await expect.poll(widths).toHaveLength(1)
}

/** 按住标签拖到 (x, y)，松开前 check 一下，再松开 */
async function dragTabTo(name: string, x: number, y: number, check: () => Promise<void>): Promise<void> {
  await anyTab(name).scrollIntoViewIfNeeded()
  const from = (await anyTab(name).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 10 })
  await check()
  await page.mouse.up()
  await expect(zone()).toHaveCount(0)
  await expect(page.locator('[class*="_dropBefore_"], [class*="_dropAfter_"]')).toHaveCount(0)
}

/** 在 Markdown 编辑区里 text 那一段的末尾打字 */
async function typeAfter(name: string, text: string, typed: string): Promise<void> {
  await editorIn(name).getByText(text, { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(typed)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    [`${A}/README.md`]: '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一题：写一段话。\n',
    [`${A}/answer.md`]: '# 答案\n\n第一段\n',
    [`${A}/b.md`]: '# B\n\nB 的第一段\n',
    [`${A}/c.py`]: 'print("c")\n',
    [`${A}/notes.md`]: LONG,
    [`${A}/讲义.pdf`]: PDF,
    'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n'
  })
  course = await cloneFixtureCourse(ctx, fixture)
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => errors.push(e.message))
})

test.afterEach(() => {
  expect(errors).toEqual([])
  errors = []
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('标签右键「在右边打开」：作业说明在左边、答案在右边，两边都看得见；一个文件只在一栏里；⌘S 存焦点那一栏的，状态栏、文件树的高亮跟着焦点那一栏', async () => {
  await enter()
  expect(await names(leftBar())).toEqual(['README.md'])
  // 只有一个标签时不能分栏（左边不能空着）
  await expect(page.getByRole('button', { name: /^向右拆分/ })).toBeDisabled()
  await rightClickTab('README.md')
  await expect(menuItem('在右边打开')).toHaveAttribute('aria-disabled', 'true')
  await expect(menuItem('关闭其他')).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)
  await openInTree('answer.md')
  await openInTree('c.py')
  await openInTree('b.md')

  await tabMenu('answer.md', '在右边打开')
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md'])
  expect(await names(rightBar())).toEqual(['answer.md'])
  await expect(tabIn(rightBar(), 'answer.md')).toHaveAttribute('aria-selected', 'true')
  await expect(tabIn(leftBar(), 'b.md')).toHaveAttribute('aria-selected', 'true')
  await expect(editorIn('answer.md')).toBeVisible()
  await expect(editorIn('b.md')).toBeVisible()
  // 两栏各一半
  await expect
    .poll(async () => {
      const [l, r] = await widths()
      return Math.abs(l - r) <= 2
    })
    .toBe(true)
  // 焦点在右边：状态栏是答案的、文件树里高亮它
  await expect(status()).toContainText('Markdown')
  await expect(treeRow('answer.md')).toHaveAttribute('aria-selected', 'true')

  // 左边切到作业说明（只读预览）、右边写答案
  await tabIn(leftBar(), 'README.md').click()
  await expect(pane('README.md').getByText('第一题：写一段话。')).toBeVisible()
  await expect(status()).toContainText('预览中')
  await expect(treeRow('README.md')).toHaveAttribute('aria-selected', 'true')
  await expect(editorIn('answer.md')).toBeVisible()

  // 再打开右边的文件：切到右边，不在左边再开一个
  await openInTree('answer.md')
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md'])
  expect(await names(rightBar())).toEqual(['answer.md'])

  // 两边都改，⌘S 只存焦点那一栏的
  await tabIn(leftBar(), 'b.md').click()
  await typeAfter('b.md', 'B 的第一段', '左边改的')
  await typeAfter('answer.md', '第一段', '右边改的')
  await expect(rightBar().getByRole('img', { name: '未保存' })).toHaveCount(1)
  await expect(leftBar().getByRole('img', { name: '未保存' })).toHaveCount(1)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => onDisk('answer.md')).toContain('第一段右边改的')
  await expect(rightBar().getByRole('img', { name: '未保存' })).toHaveCount(0)
  expect(onDisk('b.md')).not.toContain('左边改的')
  await expect(status()).toContainText('已保存')
  await editorIn('b.md').getByText('B 的第一段左边改的').click()
  await expect(status()).toContainText('未保存')
  await page.keyboard.press('Meta+S')
  await expect.poll(() => onDisk('b.md')).toContain('B 的第一段左边改的')
  await expect(leftBar().getByRole('img', { name: '未保存' })).toHaveCount(0)

  // 代码文件在左边：点进左边状态栏是它的，点进右边是答案的
  await tabIn(leftBar(), 'c.py').click()
  await pane('c.py').locator('.cm-content').click()
  await expect(status()).toContainText('Python')
  await editorIn('answer.md').click()
  await expect(status()).toContainText('Markdown')
  await expect(treeRow('answer.md')).toHaveAttribute('aria-selected', 'true')
})

test('⌘F：焦点在文件树、标签上时只在焦点那一栏开查找栏；两边都能找', async () => {
  // 焦点在右边的标签上
  await tabIn(rightBar(), 'answer.md').focus()
  await page.keyboard.press('Meta+F')
  await expect(pane('answer.md').getByRole('search', { name: '查找和替换' })).toBeVisible()
  await expect(page.getByRole('search', { name: '查找和替换' })).toHaveCount(1)
  await page.keyboard.type('第一段')
  await expect(pane('answer.md').getByRole('search').getByRole('status')).toHaveText('1/1')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('search', { name: '查找和替换' })).toHaveCount(0)
  // 左边的代码编辑器：点一下左边的标签栏，焦点在文件树上按 ⌘F 也是左边开。
  // 等过 Vditor 停顿后记撤销的时间（800ms）：右边编辑器记撤销时重设选区不能把焦点拉回右边（以前满负荷时偶尔开在右边）
  await tabIn(leftBar(), 'b.md').click()
  await page.waitForTimeout(1200)
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-pane="assignment-01/answer.md"]'))).toBe(false)
  await treeRow('README.md').focus()
  await page.keyboard.press('Meta+F')
  await expect(pane('b.md').getByRole('search', { name: '查找和替换' })).toBeVisible()
  await expect(page.getByRole('search', { name: '查找和替换' })).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('search', { name: '查找和替换' })).toHaveCount(0)
})

test('移到左边：右边空了合成一栏，左边一栏占满编辑区；「向右拆分」、⌘\\ 也能分栏、再放回来', async () => {
  await tabMenu('answer.md', '移到左边')
  await oneGroup()
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md', 'answer.md'])
  await expect(tabIn(leftBar(), 'answer.md')).toHaveAttribute('aria-selected', 'true')
  const full = await body().evaluate((el) => Math.round(el.getBoundingClientRect().width))
  expect(Math.abs((await widths())[0] - full)).toBeLessThanOrEqual(1)

  // 「向右拆分」：当前标签放到右边
  await page.getByRole('button', { name: /^向右拆分/ }).click()
  expect(await names(rightBar())).toEqual(['answer.md'])
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md'])
  await expect(tabIn(leftBar(), 'b.md')).toHaveAttribute('aria-selected', 'true')
  // ⌘\：焦点在右边时放回左边
  await editorIn('answer.md').click()
  await page.keyboard.press('Meta+Backslash')
  await oneGroup()
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md', 'answer.md'])
  // 焦点在左边时放到右边
  await page.keyboard.press('Meta+Backslash')
  expect(await names(rightBar())).toEqual(['answer.md'])
  await expect(status()).toContainText('Markdown')
  // 右边最后一个标签关掉：合成一栏，焦点回到左边
  await tabMenu('answer.md', '关闭')
  await oneGroup()
  await expect(tabIn(leftBar(), 'b.md')).toHaveAttribute('aria-selected', 'true')
  await openInTree('answer.md')
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md', 'answer.md'])
})

test('拖动标签：拖到编辑区右半边显示「在右边打开」、松开分栏；拖到另一栏的标签栏放到那个位置；拖到另一栏的编辑区挪过去', async () => {
  const box = (await body().boundingBox())!
  await dragTabTo('answer.md', box.x + box.width * 0.75, box.y + box.height / 2, async () => {
    await expect(zone()).toHaveAttribute('data-drop-zone', 'right')
    await expect(zone()).toContainText('在右边打开')
    await expect(zone()).toHaveCSS('opacity', '1')
    // 提示在编辑区的右半边
    const z = (await zone().boundingBox())!
    expect(z.x).toBeGreaterThanOrEqual(box.x + box.width / 2 - 1)
  })
  expect(await names(rightBar())).toEqual(['answer.md'])
  expect(await names(leftBar())).toEqual(['README.md', 'c.py', 'b.md'])

  // 左边的 c.py 拖到右边标签栏 answer.md 的前面
  const target = (await tabIn(rightBar(), 'answer.md').boundingBox())!
  await dragTabTo('c.py', target.x + 6, target.y + target.height / 2, async () => {
    await expect(rightBar().locator('[class*="_dropBefore_"]')).toHaveCount(1)
    await expect(zone()).toHaveCount(0)
  })
  expect(await names(rightBar())).toEqual(['c.py', 'answer.md'])
  expect(await names(leftBar())).toEqual(['README.md', 'b.md'])
  await expect(tabIn(rightBar(), 'c.py')).toHaveAttribute('aria-selected', 'true')

  // 右边的 c.py 拖到左边的编辑区上：「移到左边」，放到最后面
  const left = (await pane('b.md').boundingBox()) ?? (await pane('README.md').boundingBox())!
  await dragTabTo('c.py', left.x + left.width / 2, left.y + left.height / 2, async () => {
    await expect(zone()).toHaveAttribute('data-drop-zone', 'left')
    await expect(zone()).toContainText('移到左边')
  })
  expect(await names(leftBar())).toEqual(['README.md', 'b.md', 'c.py'])
  expect(await names(rightBar())).toEqual(['answer.md'])
  // 左边的 b.md 拖到右边的编辑区上：「在右边打开」
  const right = (await pane('answer.md').boundingBox())!
  await dragTabTo('b.md', right.x + right.width / 2, right.y + right.height / 2, async () => {
    await expect(zone()).toHaveAttribute('data-drop-zone', 'right')
  })
  expect(await names(rightBar())).toEqual(['answer.md', 'b.md'])
  // 拖到一半按 Esc：不挪
  await dragTabTo('README.md', right.x + right.width / 2, right.y + right.height / 2, async () => {
    await expect(zone()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(zone()).toHaveCount(0)
  })
  expect(await names(leftBar())).toEqual(['README.md', 'c.py'])
  // 右边标签栏里换顺序
  const first = (await tabIn(rightBar(), 'answer.md').boundingBox())!
  await dragTabTo('b.md', first.x + 6, first.y + first.height / 2, async () => {
    await expect(rightBar().locator('[class*="_dropBefore_"]')).toHaveCount(1)
  })
  expect(await names(rightBar())).toEqual(['b.md', 'answer.md'])
  // 关闭其他：只关右边的
  await tabMenu('answer.md', '关闭其他')
  expect(await names(rightBar())).toEqual(['answer.md'])
  expect(await names(leftBar())).toEqual(['README.md', 'c.py'])
})

test('文件树右键「在右边打开」：没打开的开在右边，开在左边的挪过去；左边唯一的标签不能', async () => {
  await treeRow('b.md').click({ button: 'right' })
  await menuItem('在右边打开').click()
  await expect(openMenus()).toHaveCount(0)
  expect(await names(rightBar())).toEqual(['answer.md', 'b.md'])
  await expect(tabIn(rightBar(), 'b.md')).toHaveAttribute('aria-selected', 'true')
  await treeRow('c.py').click({ button: 'right' })
  await menuItem('在右边打开').click()
  await expect(openMenus()).toHaveCount(0)
  expect(await names(rightBar())).toEqual(['answer.md', 'b.md', 'c.py'])
  expect(await names(leftBar())).toEqual(['README.md'])
  await treeRow('README.md').click({ button: 'right' })
  await expect(menuItem('在右边打开')).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)
  // 都放回左边
  for (const name of ['answer.md', 'b.md', 'c.py']) await tabMenu(name, '移到左边')
  await oneGroup()
  expect(await names(leftBar())).toEqual(['README.md', 'answer.md', 'b.md', 'c.py'])
})

test('挪到另一栏时编辑器不重建：Markdown 的撤销记录、滚到哪都还在；PDF 不重新载入；「源码 + 预览」在右边照样用', async () => {
  await openInTree('notes.md')
  await openInTree('讲义.pdf')
  await expect(page.locator('iframe[title="讲义.pdf"]')).toBeVisible()
  await tabIn(leftBar(), 'notes.md').click()
  const doc = editorIn('notes.md')
  await expect(doc).toContainText('第 160 段')
  // Vditor 打开后约 800ms 才记下打开时的样子（撤销到这里），之后打的字隔一会儿才记下
  await page.waitForTimeout(1200)
  await typeAfter('notes.md', '第 3 段：这是一段用来把编辑器撑满的文字。', '撤销我')
  await expect(doc).toContainText('撤销我')
  // Vditor 隔一会儿才记下撤销
  await page.waitForTimeout(1200)
  await doc.evaluate((el) => (el.scrollTop = 900))
  // 标记现在的节点：挪过去之后还是它们（没有重建）；编辑区里的节点一个都没拿掉
  await page.evaluate(() => {
    const w = window as unknown as { __removed: number }
    w.__removed = 0
    for (const el of document.querySelectorAll<HTMLElement>('[data-pane] .vditor-reset, iframe[title="讲义.pdf"]')) (el as unknown as { __mark: boolean }).__mark = true
    new MutationObserver((records) => {
      for (const r of records) r.removedNodes.forEach((n) => n instanceof HTMLElement && n.dataset.pane !== undefined && w.__removed++)
    }).observe(document.querySelector('section[aria-label="编辑区"] > [class*="_body_"]')!, { childList: true })
  })
  const marked = (loc: Locator): Promise<boolean> => loc.evaluate((el) => !!(el as unknown as { __mark?: boolean }).__mark)

  await tabMenu('notes.md', '在右边打开')
  expect(await names(rightBar())).toEqual(['notes.md'])
  expect(await marked(doc)).toBe(true)
  expect(await doc.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await tabMenu('讲义.pdf', '在右边打开')
  await expect(page.locator('iframe[title="讲义.pdf"]')).toBeVisible()
  expect(await marked(page.locator('iframe[title="讲义.pdf"]'))).toBe(true)
  await tabMenu('讲义.pdf', '移到左边')
  expect(await marked(page.locator('iframe[title="讲义.pdf"]'))).toBe(true)
  expect(await page.evaluate(() => (window as unknown as { __removed: number }).__removed)).toBe(0)
  // 撤销记录还在：⌘Z 撤回挪过去之前打的字
  await doc.getByText('第 5 段：这是一段用来把编辑器撑满的文字。').click()
  await page.keyboard.press('Meta+Z')
  await expect(doc).not.toContainText('撤销我')

  // 「源码 + 预览」：右边的也换过去，原文、预览都在右边那一栏里
  await pane('notes.md').getByRole('toolbar', { name: '格式' }).getByRole('button', { name: '源码 + 预览', exact: true }).click()
  const src = pane('notes.md').locator('.cm-content')
  await expect(src).toBeVisible()
  await expect(pane('notes.md').getByRole('region', { name: '预览' }).locator('h1')).toHaveText('很长的笔记')
  await src.click()
  await page.keyboard.press('Meta+End')
  await page.keyboard.type('右边的原文')
  await page.keyboard.press('Meta+S')
  await expect.poll(() => onDisk('notes.md')).toContain('右边的原文')
  await pane('notes.md').getByRole('toolbar', { name: '格式' }).getByRole('button', { name: '即时渲染', exact: true }).click()
  await expect(editorIn('notes.md')).toBeVisible()
  await tabMenu('notes.md', '移到左边')
  await oneGroup()
})

test('编辑模式、预览开关左右两栏各用各的：换一边另一边不动、不重建；同一栏里的标签一起换；挪到模式不同的那一栏时刚打的字不丢；左边关空了样子不变', async () => {
  const button = (name: string, label: string): Locator => pane(name).getByRole('toolbar', { name: '格式' }).getByRole('button', { name: label, exact: true })
  const source = (name: string): Locator => pane(name).locator('.cm-content')
  const preview = (name: string): Locator => pane(name).getByRole('region', { name: '预览' })
  await openInTree('b.md')
  await openInTree('notes.md')
  await openInTree('answer.md')
  await tabMenu('answer.md', '在右边打开')
  await tabMenu('b.md', '在右边打开')
  await tabIn(leftBar(), 'notes.md').click()
  await expect(editorIn('notes.md')).toBeVisible()
  await expect(editorIn('b.md')).toBeVisible()
  const mark = (name: string): Promise<void> => editorIn(name).evaluate((el) => void ((el as unknown as { __mark: boolean }).__mark = true))
  const marked = (name: string): Promise<boolean> => editorIn(name).evaluate((el) => !!(el as unknown as { __mark?: boolean }).__mark)
  await mark('notes.md')

  // 右边换成「源码 + 预览」：左边不动，也没有重建；右边没在看的标签一起换了
  await button('b.md', '源码 + 预览').click()
  await expect(source('b.md')).toBeVisible()
  await expect(button('notes.md', '即时渲染')).toHaveAttribute('aria-pressed', 'true')
  expect(await marked('notes.md')).toBe(true)
  await tabIn(rightBar(), 'answer.md').click()
  await expect(source('answer.md')).toBeVisible()
  // 左边也换：收起预览只收左边的
  await button('notes.md', '源码 + 预览').click()
  await expect(source('notes.md')).toBeVisible()
  await button('notes.md', '预览').click()
  await expect(preview('notes.md')).toHaveCount(0)
  await expect(preview('answer.md')).toBeVisible()
  await button('notes.md', '预览').click()
  await expect(preview('notes.md')).toBeVisible()
  await button('notes.md', '即时渲染').click()
  await expect(editorIn('notes.md')).toBeVisible()
  await expect(source('answer.md')).toBeVisible()
  await expect(page.locator('[data-fading]')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/editor-groups-modes.png' })

  // 回看板再回来：两边还是各自的
  await back()
  await enter()
  await expect(source('answer.md')).toBeVisible()
  await expect(editorIn('notes.md')).toBeVisible()

  // 左边刚打完字（Vditor 还没报告）马上挪到右边：换成右边的模式，字还在
  await openInTree('README.md')
  await tabIn(leftBar(), 'notes.md').click()
  await typeAfter('notes.md', '第 3 段：这是一段用来把编辑器撑满的文字。', '马上挪过去')
  await page.keyboard.press('Meta+Backslash')
  expect(await names(rightBar())).toContain('notes.md')
  // 字还在不在看存到磁盘的：源码编辑器只画看得见的那几段，机器忙时不一定停在刚打字的地方
  await expect(source('notes.md')).toBeVisible()
  await expect(rightBar().getByRole('tab', { name: 'notes.md', exact: true }).locator('..').getByRole('img', { name: '未保存' })).toBeVisible()
  await page.keyboard.press('Meta+S')
  await expect.poll(() => onDisk('notes.md')).toContain('马上挪过去')

  // 左边的都关了，只剩原来右边的：样子不变，编辑器没有重建
  await source('notes.md').evaluate((el) => void ((el as unknown as { __mark: boolean }).__mark = true))
  for (const name of await names(leftBar())) await tabMenu(name, '关闭')
  await oneGroup()
  await expect(source('notes.md')).toBeVisible()
  expect(await source('notes.md').evaluate((el) => !!(el as unknown as { __mark?: boolean }).__mark)).toBe(true)
  // 换回即时渲染，再分栏：新的一栏和现在的一样
  await button('notes.md', '即时渲染').click()
  await expect(editorIn('notes.md')).toBeVisible()
  await mark('notes.md')
  await tabMenu('notes.md', '在右边打开')
  await expect(editorIn('notes.md')).toBeVisible()
  expect(await marked('notes.md')).toBe(true)
  await tabMenu('notes.md', '移到左边')
  await oneGroup()
  for (const name of ['README.md', 'answer.md', 'b.md', 'c.py']) await openInTree(name)
})

test('按作业记住分栏：回看板再回来、去过别的作业、重新加载页面，两栏的标签、当前标签、焦点那一栏都还在', async () => {
  await tabIn(leftBar(), 'README.md').click()
  await tabMenu('answer.md', '在右边打开')
  await tabMenu('c.py', '在右边打开')
  await tabIn(rightBar(), 'answer.md').click()
  const left = await names(leftBar())
  expect(await names(rightBar())).toEqual(['answer.md', 'c.py'])
  await back()
  // 别的作业：一栏
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: 'assignment-02' }).first().click()
  await expect(page.getByTitle('作业 2（assignment-02）')).toBeVisible()
  await expect(rightBar()).toHaveCount(0)
  await back()

  await enter()
  expect(await names(leftBar())).toEqual(left)
  expect(await names(rightBar())).toEqual(['answer.md', 'c.py'])
  await expect(tabIn(leftBar(), 'README.md')).toHaveAttribute('aria-selected', 'true')
  await expect(tabIn(rightBar(), 'answer.md')).toHaveAttribute('aria-selected', 'true')
  await expect(treeRow('answer.md')).toHaveAttribute('aria-selected', 'true')
  await expect(editorIn('answer.md')).toBeVisible()

  await page.reload()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(tabIn(rightBar(), 'answer.md')).toHaveAttribute('aria-selected', 'true')
  expect(await names(leftBar())).toEqual(left)
  expect(await names(rightBar())).toEqual(['answer.md', 'c.py'])
  await expect(status()).toContainText('Markdown')
  // 两栏一进来就是最后的宽度（没有从 0 长出来的动画）
  const [l, r] = await widths()
  expect(Math.abs(l - r)).toBeLessThanOrEqual(2)
  for (const name of ['answer.md', 'c.py']) await tabMenu(name, '移到左边')
  await oneGroup()
})

test('窗口窄（1024）：分栏时先收起右栏（有动画，第一次提示一下），还不够再收起文件栏；两栏中间的拖动条可以调宽度', async () => {
  const { app } = launched
  const resize = async (width: number): Promise<void> => {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 760), width)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
  }
  const panel = (name: string): Promise<number> => page.locator(`[data-panel="${name}"]`).evaluate((el) => Math.round(el.getBoundingClientRect().width))
  await resize(1024)
  try {
    expect(await panel('side')).toBeGreaterThan(200)
    expect(await panel('files')).toBeGreaterThan(200)
    await tabMenu('answer.md', '在右边打开')
    await expect(page.getByText(/编辑区太窄，放不下两栏：先把右栏收起来了/)).toBeVisible()
    // 提示盖在标签栏上面：关掉
    await page.locator('.ss-toast').filter({ hasText: '编辑区太窄' }).getByRole('button', { name: '关闭提示' }).click()
    await expect(page.getByText(/编辑区太窄/)).toHaveCount(0)
    await expect.poll(() => panel('side')).toBe(41)
    expect(await panel('files')).toBeGreaterThan(200)
    await expect.poll(async () => (await widths()).every((w) => w >= 280)).toBe(true)

    // 拖动两栏中间的拖动条：左边变宽，右边至少还有 280
    const handle = page.getByRole('separator', { name: '拖动调整两栏的宽度' })
    const h = (await handle.boundingBox())!
    await page.mouse.move(h.x + h.width / 2, h.y + 100)
    await page.mouse.down()
    await page.mouse.move(h.x + h.width / 2 + 400, h.y + 100, { steps: 6 })
    await page.mouse.up()
    const [l, r] = await widths()
    expect(l).toBeGreaterThan(r)
    expect(r).toBeGreaterThanOrEqual(279)
    await handle.focus()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(async () => (await widths())[0]).toBeLessThan(l)

    // 再分一次：右栏已经收起，不再提示
    await tabMenu('answer.md', '移到左边')
    await oneGroup()
    await page.getByRole('button', { name: '展开右栏' }).click()
    await expect.poll(() => panel('side')).toBeGreaterThan(200)
    await tabMenu('answer.md', '在右边打开')
    await expect.poll(() => panel('side')).toBe(41)
    await expect(page.getByText(/编辑区太窄/)).toHaveCount(0)
    await tabMenu('answer.md', '移到左边')
    await oneGroup()

    // 文件栏、右栏都很宽：收起右栏还不够，文件栏也收起
    await page.getByRole('button', { name: '展开右栏' }).click()
    await expect.poll(() => panel('side')).toBeGreaterThan(200)
    await page.evaluate(() => {
      const key = 'ss.workspace.layout'
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), leftW: 420, rightW: 280, leftOpen: true, rightOpen: true }))
    })
    await page.reload()
    await expect(leftBar().getByRole('tab', { selected: true })).toBeVisible()
    await tabMenu('answer.md', '在右边打开')
    await expect.poll(() => panel('side')).toBe(41)
    await expect.poll(() => panel('files')).toBe(41)
    await expect.poll(async () => (await widths()).every((w) => w >= 280)).toBe(true)
    await tabMenu('answer.md', '移到左边')
    await oneGroup()
  } finally {
    await page.evaluate(() => localStorage.removeItem('ss.workspace.layout'))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))
    await page.reload()
    await expect(leftBar().getByRole('tab', { selected: true })).toBeVisible()
  }
})

test('动画：分栏时右边一栏从 0 宽长出来、挪过去的标签淡入、拖到编辑区上的提示淡入；系统设置了「减少动态效果」时都是 0', async () => {
  /** 点「向右拆分」，在同一次 evaluate 里（React 提交之后、动画还没放完）读编辑区的过渡时长、右边那一栏多宽、正在放的动画 */
  const splitAndMeasure = () =>
    page.evaluate(async () => {
      document.querySelector<HTMLElement>('button[aria-label^="向右拆分"]')!.click()
      await new Promise((r) => setTimeout(r, 0))
      const body = document.querySelector<HTMLElement>('section[aria-label="编辑区"] > [class*="_body_"]')!
      const right = document.querySelector('[role="tablist"][aria-label="右边打开的文件"]')?.parentElement
      return {
        transition: getComputedStyle(body).transitionDuration,
        right: right ? Math.round(right.getBoundingClientRect().width) : -1,
        full: Math.round(body.getBoundingClientRect().width / 2),
        // 挪过去的标签淡入（Element.animate 放的，不算 CSS 的过渡、动画）
        fades: document
          .getAnimations()
          .filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation) && a.effect instanceof KeyframeEffect && a.effect.target?.closest('section[aria-label="编辑区"]')).length
      }
    })
  await tabIn(leftBar(), 'b.md').click()
  const moving = await splitAndMeasure()
  expect(moving.transition).not.toBe('0s')
  expect(moving.right).toBeLessThan(moving.full - 20)
  expect(moving.fades).toBeGreaterThan(0)
  await expect.poll(async () => (await widths())[1]).toBeGreaterThan(moving.full - 4)
  // 拖到编辑区上的提示：淡入淡出
  const zoneTiming = async (): Promise<string[]> => {
    const right = (await pane('b.md').boundingBox())!
    let timing: string[] = []
    await dragTabTo('README.md', right.x + right.width / 2, right.y + right.height / 2, async () => {
      await expect(zone()).toBeVisible()
      timing = await zone().evaluate((el) => [getComputedStyle(el).transitionDuration, getComputedStyle(el).animationDuration])
      await page.keyboard.press('Escape')
    })
    return timing
  }
  expect(await zoneTiming()).not.toEqual(['0s', '0s'])
  await tabMenu('b.md', '移到左边')
  await oneGroup()

  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    const still = await splitAndMeasure()
    expect(still.transition).toBe('0s')
    expect(Math.abs(still.right - still.full)).toBeLessThanOrEqual(2)
    expect(still.fades).toBe(0)
    // 淡入淡出、换一块时滑过去（opacity / left / right）都是 0
    expect(await zoneTiming()).toEqual(['0s, 0s, 0s', '0s'])
    await page.screenshot({ path: 'test-results/editor-groups.png' })
    await tabMenu('b.md', '移到左边')
    // 合成一栏也是马上
    await expect(rightBar()).toHaveCount(0)
    expect(await widths()).toHaveLength(1)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('键盘：焦点在标签上按 ⌘\\、用键盘打开的右键菜单（Shift+F10、菜单键）挪走 / 关掉标签、按 Esc 关上菜单，焦点都还在标签上；菜单开在标签下面；菜单开着时按 ⌘\\ 不在另一栏再开出来', async () => {
  await settled()
  const tabEl = (name: string): Locator => page.locator(`[data-tab-path="${A}/${name}"]`)
  const [, second] = await names(leftBar())
  // ⌘\：焦点跟着标签到右边，再回来
  await tabIn(leftBar(), second).click()
  await expect(tabIn(leftBar(), second)).toBeFocused()
  await page.keyboard.press('Meta+Backslash')
  await expect(tabIn(rightBar(), second)).toBeFocused()
  await page.keyboard.press('Meta+Backslash')
  await oneGroup()
  await expect(tabIn(leftBar(), second)).toBeFocused()

  // 右键点过 b 之后它挪了位置（前面的 a 挪到了右边）：Shift+F10 的菜单开在 b 的下面，不在上次右键点的地方
  const [a, b] = await names(leftBar())
  await rightClickTab(b)
  await expect(openMenus()).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)
  await tabMenu(a, '在右边打开')
  await settled()
  await tabIn(leftBar(), b).focus()
  await page.keyboard.press('Shift+F10')
  await expect(openMenus()).toHaveCount(1)
  await expect
    .poll(async () => {
      const t = (await tabEl(b).boundingBox())!
      const m = (await openMenus().boundingBox())!
      return Math.abs(m.x - t.x) <= 6 && m.y >= t.y + t.height - 1 && m.y <= t.y + t.height + 12
    })
    .toBe(true)
  // Esc：焦点回到标签上
  await expect(menuItem('在右边打开')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)
  await expect(tabIn(leftBar(), b)).toBeFocused()

  // 菜单键 → 在右边打开：焦点跟到右边的它
  await page.keyboard.press('ContextMenu')
  await expect(menuItem('在右边打开')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(openMenus()).toHaveCount(0)
  expect(await names(rightBar())).toEqual([a, b])
  await expect(tabIn(rightBar(), b)).toBeFocused()
  // Shift+F10 → 关闭：焦点到这一栏的当前标签
  await page.keyboard.press('Shift+F10')
  await expect(menuItem('移到左边')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menuItem('关闭')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(openMenus()).toHaveCount(0)
  expect(await names(rightBar())).toEqual([a])
  await expect(tabIn(rightBar(), a)).toBeFocused()

  // 焦点在标签上时右键、菜单开着时按 ⌘\：标签挪到右边，菜单不在右边再开出来，焦点跟过去
  const [c] = await names(leftBar())
  await tabIn(leftBar(), c).click()
  await rightClickTab(c)
  await expect(openMenus()).toHaveCount(1)
  await page.keyboard.press('Meta+Backslash')
  await expect.poll(() => names(rightBar())).toEqual([a, c])
  await settled()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await expect(openMenus()).toHaveCount(0)
  await expect(tabIn(rightBar(), c)).toBeFocused()
})
