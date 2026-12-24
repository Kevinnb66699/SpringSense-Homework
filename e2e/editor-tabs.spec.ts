// 编辑区的标签栏（离线）：拖动标签换顺序（竖线指示放到哪；点一下照样切换，×、中键照样关闭；标签多到要横向滚动时拖到两头会跟着滚；Esc 取消）；
// 应用开着期间记住每个作业打开过的标签（顺序、当前标签）：回看板再回来、中间去过别的作业、文件在别处被删了（标签不再打开）、
// 重新加载页面、关了窗口再打开（macOS）都还在；从课程卡片点文件进来时，那个文件打开在记着的标签上面（只这一次，重新加载页面不会再打开它）；
// 拖动换顺序时编辑区不重建（滚动位置、PDF 都还在），拖到 PDF 预览上松开照样放下（在编辑区右半边：在右边打开）；窗口变窄时当前标签留在看得见的地方；离开时没保存的照常自动保存；退出应用就忘了
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const MANY = Array.from({ length: 14 }, (_, i) => `很长很长的文件名-第${String(i + 1).padStart(2, '0')}个练习.md`)
/** 要往下滚的长文档 */
const LONG = '# 长文档\n\n' + Array.from({ length: 200 }, (_, i) => `第 ${i + 1} 段`).join('\n\n') + '\n'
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

const root = makeTempDir('editor-tabs-')
let launched: LaunchedApp
let page: Page
let course: Course
let userData = ''

const tab = (name: string): Locator => page.getByRole('tab', { name, exact: true })
const bar = (): Locator => page.getByRole('tablist', { name: '打开的文件', exact: true })
const order = (): Promise<string[]> => bar().getByRole('tab').allInnerTexts()
const activeTab = (): Locator => bar().getByRole('tab', { selected: true })
const indicator = (): Locator => page.locator('[class*="_dropBefore_"], [class*="_dropAfter_"]')
const onDisk = (rel: string): string => readFileSync(join(course.localPath, rel), 'utf8')

/** 打开作业工作区（从看板），等标签恢复好（当前标签出现） */
async function enter(dir: string, title: string): Promise<void> {
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: dir }).first().click()
  await expect(page.getByTitle(title)).toBeVisible()
  await expect(activeTab()).toBeVisible()
}

async function back(): Promise<void> {
  await page.getByRole('button', { name: '返回看板' }).click()
  await expect(bar()).toHaveCount(0)
}

async function openInTree(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
}

/** 按住 name 的标签拖到 target 标签的前半（before）/ 后半（after），松开前看到竖线 */
async function dragTab(name: string, target: string, side: 'before' | 'after' = 'before'): Promise<void> {
  const from = (await tab(name).boundingBox())!
  const to = (await tab(target).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(side === 'before' ? to.x + 6 : to.x + to.width - 6, to.y + to.height / 2, { steps: 8 })
  await expect(indicator()).toHaveCount(1)
  await page.mouse.up()
  await expect(indicator()).toHaveCount(0)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  userData = ctx.paths.userData
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n',
    'assignment-01/a.md': '# A\n\n第一段\n',
    'assignment-01/b.md': '# B\n',
    'assignment-01/c.py': 'print("c")\n',
    'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n',
    'assignment-02/x.md': '# X\n',
    'assignment-02/long.md': LONG,
    'assignment-02/讲义.pdf': PDF,
    'assignment-02/notes/deep.md': '# 深处\n',
    'assignment-03/README.md': '# 作业 3\n\n截止时间：2099 年 3 月 1 日 21:00\n',
    '第 5 次作业/README.md': '# 作业 5\n\n截止时间：2099 年 5 月 1 日 21:00\n',
    ...Object.fromEntries(MANY.map((n) => [`assignment-03/${n}`, `# ${n}\n`]))
  })
  course = await cloneFixtureCourse(ctx, fixture)
  // 还没提交的新文件：课程卡片上点它进作业
  writeLocal(course, { 'assignment-01/d.md': '# D\n' })
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('拖动标签换顺序：竖线指示放到哪，拖完当前标签不变；点一下照样切换，×、中键照样关闭，Esc 取消', async () => {
  await enter('assignment-01', '作业 1（assignment-01）')
  expect(await order()).toEqual(['README.md'])
  for (const name of ['a.md', 'b.md', 'c.py']) await openInTree(name)
  await tab('b.md').click()
  expect(await order()).toEqual(['README.md', 'a.md', 'b.md', 'c.py'])

  // c.py 拖到 a.md 前面；拖的不是当前标签，拖完也不切过去
  await dragTab('c.py', 'a.md')
  expect(await order()).toEqual(['README.md', 'c.py', 'a.md', 'b.md'])
  await expect(activeTab()).toHaveText('b.md')
  // README 拖到最后（最后一个标签的后半）
  await dragTab('README.md', 'b.md', 'after')
  expect(await order()).toEqual(['c.py', 'a.md', 'b.md', 'README.md'])
  // 拖动当前标签
  await dragTab('b.md', 'c.py')
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('b.md')

  // 放回原来的位置：不显示竖线，不换位置，松开也不算点了它
  const a = (await tab('a.md').boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2, { steps: 4 })
  await expect(indicator()).toHaveCount(0)
  await page.mouse.up()
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('b.md')

  // Esc 取消
  const c = (await tab('c.py').boundingBox())!
  const r = (await tab('README.md').boundingBox())!
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width - 6, r.y + r.height / 2, { steps: 8 })
  await expect(indicator()).toHaveCount(1)
  // 指针下的标签不显示悬停底色（竖线是唯一的放置提示）
  await expect(page.locator('[data-tab-path="assignment-01/README.md"]')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.screenshot({ path: 'test-results/editor-tabs-drag.png', animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(indicator()).toHaveCount(0)
  await page.mouse.up()
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('b.md')

  // 点一下照样切换
  await tab('c.py').click()
  await expect(activeTab()).toHaveText('c.py')
  await tab('a.md').click()
  await expect(activeTab()).toHaveText('a.md')

  // ×、中键照样关闭（关了当前标签：换成它旁边的）
  await openInTree('d.md')
  await page.getByRole('button', { name: '关闭 d.md' }).click()
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('README.md')
  await openInTree('d.md')
  await tab('d.md').click({ button: 'middle' })
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await tab('a.md').click()
  await expect(activeTab()).toHaveText('a.md')
})

test('回看板再回来、中间去过别的作业：每个作业各自的标签、顺序和当前标签都还在；离开时没保存的修改照常自动保存', async () => {
  // a.md 里打了字没保存就离开
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await editor.getByText('第一段').click()
  await page.keyboard.press('End')
  await page.keyboard.type('加一句')
  await expect(page.getByText(/未保存/).first()).toBeVisible()
  await back()
  await expect.poll(() => onDisk('assignment-01/a.md')).toContain('第一段加一句')

  await enter('assignment-01', '作业 1（assignment-01）')
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('a.md')
  await expect(editor).toContainText('第一段加一句')
  await expect(bar().getByRole('img', { name: '未保存' })).toHaveCount(0)

  // 另一个作业：只有它自己的 README，打开的文件各记各的
  await enter('assignment-02', '作业 2（assignment-02）')
  expect(await order()).toEqual(['README.md'])
  await openInTree('x.md')
  await back()

  await enter('assignment-01', '作业 1（assignment-01）')
  expect(await order()).toEqual(['b.md', 'c.py', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('a.md')
  await enter('assignment-02', '作业 2（assignment-02）')
  expect(await order()).toEqual(['README.md', 'x.md'])
  await expect(activeTab()).toHaveText('x.md')
})

test('从左侧去别的栏目再点「作业看板」：回到原来打开的作业，标签和当前标签都在；在作业里再点一次、点「‹ 看板」才回看板主页（#50）', async () => {
  await enter('assignment-01', '作业 1（assignment-01）')
  const before = await order()
  const current = await activeTab().innerText()
  for (const [name, heading] of [['设置', '设置'], ['备忘录', '备忘录'], ['作业广场', '作业广场']] as const) {
    await nav(page, name).click()
    await expect(page.getByRole('banner').getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await nav(page, '作业看板').click()
    await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
    await expect(activeTab()).toHaveText(current)
    expect(await order()).toEqual(before)
  }
  // 已经在作业里：再点就是看板主页；之后从别的栏目回来也是看板主页
  const board = page.getByRole('banner').getByRole('heading', { name: '作业看板', exact: true })
  await nav(page, '作业看板').click()
  await expect(board).toBeVisible()
  await nav(page, '设置').click()
  await nav(page, '作业看板').click()
  await expect(board).toBeVisible()
  // 文件夹名是中文、带空格的也一样回得来
  await enter('第 5 次作业', '作业 5（第 5 次作业）')
  await nav(page, '设置').click()
  await nav(page, '作业看板').click()
  await expect(page.getByTitle('作业 5（第 5 次作业）')).toBeVisible()
  // 「‹ 看板」和在作业里再点一次一样
  await enter('assignment-01', '作业 1（assignment-01）')
  await back()
  await nav(page, '设置').click()
  await nav(page, '作业看板').click()
  await expect(board).toBeVisible()
})

test('文件在别处被删掉了：回来时它的标签不再打开，当前标签换成它后面的那个', async () => {
  await enter('assignment-01', '作业 1（assignment-01）')
  await tab('c.py').click()
  await back()
  rmSync(join(course.localPath, 'assignment-01/c.py'))
  await enter('assignment-01', '作业 1（assignment-01）')
  expect(await order()).toEqual(['b.md', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('a.md')
})

test('重新加载页面：标签都还在', async () => {
  await tab('b.md').click()
  await page.reload()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(activeTab()).toHaveText('b.md')
  expect(await order()).toEqual(['b.md', 'a.md', 'README.md'])
})

test('关了窗口再打开（macOS 上应用还开着）：标签都还在', async () => {
  test.skip(process.platform !== 'darwin', '只有 macOS 上关了窗口应用还开着')
  const { app } = launched
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0)
  // macOS 上点 Dock 图标：重新开一个窗口
  const next = app.waitForEvent('window')
  await app.evaluate(({ app: a }) => void a.emit('activate'))
  page = await next
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.waitForLoadState('domcontentloaded')
  await enter('assignment-01', '作业 1（assignment-01）')
  expect(await order()).toEqual(['b.md', 'a.md', 'README.md'])
  await expect(activeTab()).toHaveText('b.md')
})

test('从课程卡片点一个文件进来：那个文件打开、成为当前标签，记着的标签也都在', async () => {
  await nav(page, '课程管理').click()
  const card = page.getByRole('article', { name: '2026-TEST' })
  await card.getByRole('button', { name: '查看是哪些' }).click()
  await card.getByRole('region', { name: '改了还没提交的文件' }).getByRole('button', { name: /^assignment-01\/d\.md/ }).click()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(activeTab()).toHaveText('d.md')
  expect(await order()).toEqual(['b.md', 'a.md', 'README.md', 'd.md'])

  // 那个文件只打开这一次：关掉它、换了当前标签之后重新加载页面，它不会又回来、也不抢走当前标签
  await page.getByRole('button', { name: '关闭 d.md' }).click()
  await tab('a.md').click()
  await page.reload()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(activeTab()).toHaveText('a.md')
  expect(await order()).toEqual(['b.md', 'a.md', 'README.md'])
})

test('拖动换顺序时编辑区不重建：Markdown 滚到的位置还在；拖到 PDF 预览上松开照样放下；回来时当前标签在子文件夹里也展开出来', async () => {
  await enter('assignment-02', '作业 2（assignment-02）')
  await openInTree('long.md')
  await openInTree('讲义.pdf')
  await expect(page.locator('iframe[title="讲义.pdf"]')).toBeVisible()
  expect(await order()).toEqual(['README.md', 'x.md', 'long.md', '讲义.pdf'])

  // PDF 预览（iframe）收不到这个页面的事件：拖到最后、往下移到 PDF 上（编辑区的右半边：「在右边打开」）再松开，照样放下，拖动的样子都收起来
  const from = (await tab('x.md').boundingBox())!
  const last = (await tab('讲义.pdf').boundingBox())!
  const editor = (await page.locator('section[aria-label="编辑区"] > [class*="_body_"]').boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(last.x + last.width - 6, last.y + last.height / 2, { steps: 8 })
  await expect(indicator()).toHaveCount(1)
  await page.mouse.move(editor.x + editor.width * 0.75, last.y + 240, { steps: 8 })
  await expect(page.locator('[data-drop-zone]')).toContainText('在右边打开')
  await page.mouse.up()
  await expect(indicator()).toHaveCount(0)
  await expect(page.locator('[data-drop-zone]')).toHaveCount(0)
  await expect(page.locator('[class*="_tabDragged_"]')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.cursor)).toBe('')
  const right = page.getByRole('tablist', { name: '右边打开的文件' })
  expect(await right.getByRole('tab').allInnerTexts()).toEqual(['x.md'])
  expect(await order()).toEqual(['README.md', 'long.md', '讲义.pdf'])
  await expect(activeTab()).toHaveText('讲义.pdf')
  // 放回左边：放到最后面，只剩一栏（等分栏的动画放完：动画中途标签栏在变宽，跟着鼠标出来的右键菜单一滚就收起来）
  await expect(page.locator('[class*="_groupsMoving_"]')).toHaveCount(0)
  await right.getByRole('tab', { name: 'x.md' }).click({ button: 'right' })
  await page.locator('.ant-dropdown:not(.ant-dropdown-hidden)').getByRole('menuitem', { name: '移到左边' }).click()
  await expect(right).toHaveCount(0)
  expect(await order()).toEqual(['README.md', 'long.md', '讲义.pdf', 'x.md'])
  await tab('讲义.pdf').click()
  await expect(activeTab()).toHaveText('讲义.pdf')

  // 长文档往下滚一段，把它右边的标签拖到最前面：编辑区的节点一个都不挪（挪了 Markdown 会滚回顶上、PDF 会重新载入）
  await tab('long.md').click()
  const doc = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await expect(doc).toContainText('第 200 段')
  await doc.evaluate((el) => (el.scrollTop = 600))
  await page.locator('section[aria-label="编辑区"] > [class*="_body_"]').evaluate((el) => {
    const w = window as unknown as { __paneMoves: number }
    w.__paneMoves = 0
    new MutationObserver((records) => (w.__paneMoves += records.length)).observe(el, { childList: true })
  })
  await dragTab('讲义.pdf', 'README.md')
  expect(await order()).toEqual(['讲义.pdf', 'README.md', 'long.md', 'x.md'])
  await expect(activeTab()).toHaveText('long.md')
  expect(await doc.evaluate((el) => el.scrollTop)).toBe(600)
  expect(await page.evaluate(() => (window as unknown as { __paneMoves: number }).__paneMoves)).toBe(0)

  // 子文件夹里的文件是当前标签：回来时它所在的文件夹也展开，文件树里看得见是哪个文件
  await page.getByRole('tree').getByText('notes', { exact: true }).click()
  await openInTree('deep.md')
  await back()
  await enter('assignment-02', '作业 2（assignment-02）')
  await expect(activeTab()).toHaveText('deep.md')
  await expect(page.getByRole('tree').getByText('deep.md', { exact: true })).toBeVisible()
  expect(await order()).toEqual(['讲义.pdf', 'README.md', 'long.md', 'x.md', 'deep.md'])
})

test('标签多到要横向滚动：拖到两头时标签栏跟着滚，照样能放到最前面；减少动态效果时变淡没有过渡', async () => {
  await enter('assignment-03', '作业 3（assignment-03）')
  for (const name of MANY) await openInTree(name)
  const overflow = await bar().evaluate((el) => ({ scroll: el.scrollLeft, over: el.scrollWidth > el.clientWidth + 100 }))
  expect(overflow.over).toBe(true)
  expect(overflow.scroll).toBeGreaterThan(0)

  // 最后一个标签（当前标签，滚到看得见的地方了）拖到标签栏最左边，停一会儿让它滚到头
  const last = MANY[MANY.length - 1]
  const from = (await tab(last).boundingBox())!
  const box = (await bar().boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 6, from.y + from.height / 2, { steps: 10 })
  await expect.poll(() => bar().evaluate((el) => el.scrollLeft)).toBe(0)
  await expect(page.locator('[class*="_dropBefore_"]')).toHaveCount(1)
  await page.mouse.up()
  expect((await order()).slice(0, 2)).toEqual([last, 'README.md'])
  await expect(activeTab()).toHaveText(last)

  // 被拖的标签变淡的过渡跟着「减少动态效果」
  const duration = (): Promise<string> => page.locator('[data-tab-path]').first().evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(await duration()).not.toBe('0s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await duration()).toBe('0s')
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('窗口变窄：当前标签照样留在标签栏里看得见的地方', async () => {
  const { app } = launched
  const resize = async (width: number): Promise<void> => {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 760), width)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
  }
  await resize(1600)
  try {
    // 宽的时候点最右边看得见的那个标签，再把窗口缩到最窄
    const name = await bar().evaluate((el) => {
      const right = el.getBoundingClientRect().right
      const shown = [...el.querySelectorAll<HTMLElement>('[role="tab"]')].filter((t) => t.getBoundingClientRect().right <= right + 1)
      return shown[shown.length - 1].innerText
    })
    await tab(name).click()
    await resize(1024)
    await expect
      .poll(() =>
        bar().evaluate((el) => {
          const b = el.getBoundingClientRect()
          const t = el.querySelector('[aria-selected="true"]')!.getBoundingClientRect()
          return t.left >= b.left - 1 && t.right <= b.right + 1
        })
      )
      .toBe(true)
    await expect(activeTab()).toHaveText(name)
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))
  }
})

test('退出应用再打开：不再记着，只打开作业 README', async () => {
  await launched.app.close()
  launched = await launchApp({ userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  await enter('assignment-01', '作业 1（assignment-01）')
  expect(await order()).toEqual(['README.md'])
  await enter('assignment-03', '作业 3（assignment-03）')
  expect(await order()).toEqual(['README.md'])
})
