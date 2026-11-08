// 文件栏里拖动移动文件、文件夹（离线，#38）：拖到文件夹上移进去、文件夹连同里面的一起移、不能移到自己里面；⌘ 点 / ⇧ 点 / ⇧↑↓ 多选、Esc 不再多选、
// 多选时右键只有「删除 N 项」，拖选中的一行就拖所有选中的；重名时一个一个问（取消 / 保留两者 / 替换，「对所有冲突都这样」）；「撤销」把移动了的、替换掉的都放回来；
// 拖着停在收起的文件夹上会展开；打开着的、没保存的标签跟着走，存到新的位置；拖到编辑区上是打开（左半边 / 右半边、几个一起、文件夹不打开）、不是移动；
// 从 Finder 拖进来照样是复制；高亮、提示、移过来的行有过渡，系统设置了「减少动态效果」时是 0。
// 用真的鼠标拖（HTML5 拖放）；「Finder 里的文件」和 file-import.spec.ts 一样用文件选择框拿到再放进拖放事件。被替换掉的每次都撤销回来，不往废纸篓里放东西
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const A = 'assignment-01'
const root = makeTempDir('file-move-e2e-')
/** 电脑上（仓库外）要从 Finder 拖进来的文件 */
const desk = join(root, 'Desktop')
let launched: LaunchedApp
let page: Page
let course: Course

/** 文件树里的一行（按路径找：移动之后可能有两个同名的） */
const item = (rel: string): Locator => page.locator(`[role="treeitem"][title="${A}${rel ? `/${rel}` : ''}"]`)
const tree = (): Locator => page.getByRole('tree', { name: `${A} 的文件` })
const hint = (): Locator => page.locator('[class*="_dropHint_"]')
const toast = (text: string | RegExp): Locator => page.locator('.ss-toast').filter({ hasText: text })
const inRepo = (rel: string): string => join(course.localPath, A, rel)
const read = (rel: string): string => readFileSync(inRepo(rel), 'utf8')
const leftBar = (): Locator => page.getByRole('tablist', { name: '打开的文件', exact: true })
const rightBar = (): Locator => page.getByRole('tablist', { name: '右边打开的文件', exact: true })
const editorArea = (): Locator => page.locator('section[aria-label="编辑区"]')
const zone = (): Locator => page.locator('[data-drop-zone]')
const modal = (): Locator => page.locator('.ant-modal').filter({ hasText: '里已经有' })
/** 打开着的标签（按路径找：同一个路径只该有一个） */
const tabsAt = (rel: string): Locator => page.locator(`[data-tab-path="${A}/${rel}"]`)
const editor = (rel: string): Locator => page.locator(`[data-pane="${A}/${rel}"]:not([data-fading]) .vditor-ir .vditor-reset`)
const openMenus = (): Locator => page.locator('.ant-dropdown:not(.ant-dropdown-hidden)')

const center = async (l: Locator): Promise<{ x: number; y: number }> => {
  const b = (await l.boundingBox())!
  return { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 }
}

/** 用鼠标把 from 这一行拖到 to（一行或一个点）上：松手前 check 一下（hold 毫秒后），再松手 */
async function drag(from: Locator, to: Locator | { x: number; y: number }, opts: { check?: () => Promise<void>; hold?: number } = {}): Promise<void> {
  const a = await center(from)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  const b = 'x' in to ? to : await center(to)
  await page.mouse.move(b.x, b.y, { steps: 12 })
  if (opts.hold) await page.waitForTimeout(opts.hold)
  await opts.check?.()
  await page.mouse.up()
}

/** 文件是直接写到磁盘上的：刷新文件列表 */
async function refreshTree(): Promise<void> {
  await page.getByRole('button', { name: '刷新文件列表' }).click()
  await expect(toast('文件列表已刷新').last()).toBeVisible()
}

/** 点最后一条「已移到…」提示里的「撤销」，等它放回去（提示换成「已撤销：移动…」） */
async function undo(text: string | RegExp): Promise<void> {
  await toast(text).last().getByRole('button', { name: '撤销' }).click()
  await expect(toast(/^已撤销：移动/).last()).toBeVisible()
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    [`${A}/README.md`]: '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n',
    [`${A}/笔记.md`]: '# 笔记\n\n第一段\n',
    [`${A}/答案.md`]: '# 答案\n',
    [`${A}/data.csv`]: 'x,y\n1,2\n',
    [`${A}/images/a.txt`]: 'a\n',
    [`${A}/images/old/b.txt`]: 'b\n',
    [`${A}/docs/readme.txt`]: 'docs\n',
    [`${A}/archive/2025/old.md`]: '旧\n'
  })
  course = await cloneFixtureCourse(ctx, fixture)
  mkdirSync(desk)
  writeFileSync(join(desk, '实验.md'), '# 实验\n')
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: A }).first().click()
  await expect(item('images')).toBeVisible()
  await expect(leftBar().getByRole('tab', { name: 'README.md' })).toBeVisible()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('把一个文件拖到文件夹上：移进去、在新的位置选中，不会打开它；「撤销」放回原处；拖回它自己的文件夹什么都不变', async () => {
  await expect(tree()).toHaveAttribute('aria-multiselectable', 'true')
  await drag(item('答案.md'), item('images'), {
    check: async () => {
      await expect(hint()).toHaveText('松开鼠标，移到「images」')
      await expect(item('images')).toHaveClass(/_dropInto_/)
      await expect(item('答案.md').locator('xpath=..')).toHaveClass(/_dragged_/)
    }
  })
  await expect(toast('已移到「images」')).toBeVisible()
  await expect(hint()).toHaveCount(0)
  expect(existsSync(inRepo('images/答案.md'))).toBe(true)
  expect(existsSync(inRepo('答案.md'))).toBe(false)
  await expect(item('images')).toHaveAttribute('aria-expanded', 'true')
  await expect(item('images/答案.md')).toHaveAttribute('aria-selected', 'true')
  // 提交过的文件：原来的位置照样显示成「已删除」（和改名一样，提交时是删掉旧的、加上新的）
  await expect(item('答案.md')).toHaveAttribute('aria-description', '已删除')
  await expect(item('答案.md').locator('xpath=..')).toHaveAttribute('draggable', 'false')
  await expect(page.getByRole('tab', { name: '答案.md' })).toHaveCount(0)
  await page.screenshot({ path: 'test-results/file-move-1-moved.png', animations: 'disabled' })

  await undo('已移到「images」')
  expect(read('答案.md')).toBe('# 答案\n')
  expect(existsSync(inRepo('images/答案.md'))).toBe(false)
  await expect(item('答案.md')).toHaveAttribute('aria-selected', 'true')

  // 拖到它本来就在的文件夹（文件行 = 它所在的文件夹）：不高亮、没有提示，松手什么都不变
  await drag(item('images/a.txt'), item('images'), {
    check: async () => {
      await expect(hint()).toHaveCount(0)
    }
  })
  expect(existsSync(inRepo('images/a.txt'))).toBe(true)
  // 拖到空白处 = 作业文件夹
  const box = (await tree().locator('xpath=..').boundingBox())!
  await drag(item('images/a.txt'), { x: box.x + 30, y: box.y + box.height - 16 }, {
    check: async () => {
      await expect(hint()).toHaveText(`松开鼠标，移到「${A}」`)
    }
  })
  await expect(toast(`已移到「${A}」`)).toBeVisible()
  expect(read('a.txt')).toBe('a\n')
  await undo(`已移到「${A}」`)
  expect(read('images/a.txt')).toBe('a\n')
})

test('拖文件夹：里面的一起移过去，展开着的照样展开；不能拖到它自己里面', async () => {
  if ((await item('images/old').getAttribute('aria-expanded')) !== 'true') await item('images/old').click()
  await expect(item('images/old/b.txt')).toBeVisible()
  await drag(item('images'), item('images/old'), {
    check: async () => {
      await expect(hint()).toHaveText('不能把文件夹移到它自己里面')
      await expect(item('images/old')).toHaveClass(/_dropDenied_/)
    }
  })
  await expect(hint()).toHaveCount(0)
  expect(existsSync(inRepo('images/old/b.txt'))).toBe(true)

  await drag(item('images'), item('docs'))
  await expect(toast('已移到「docs」')).toBeVisible()
  expect(read('docs/images/old/b.txt')).toBe('b\n')
  expect(existsSync(inRepo('images'))).toBe(false)
  // 原来的位置只剩提交过、显示成已删除的文件：这个文件夹拖不动
  await expect(item('images').locator('xpath=..')).toHaveAttribute('draggable', 'false')
  await expect(item('docs')).toHaveAttribute('aria-expanded', 'true')
  await expect(item('docs/images')).toHaveAttribute('aria-expanded', 'true')
  await expect(item('docs/images/old')).toHaveAttribute('aria-expanded', 'true')
  await expect(item('docs/images/old/b.txt')).toBeVisible()
  await expect(item('docs/images')).toHaveAttribute('aria-selected', 'true')
  await undo('已移到「docs」')
  expect(read('images/old/b.txt')).toBe('b\n')
  await expect(item('images/old/b.txt')).toBeVisible()
})

test('多选：⌘ 点加上 / 去掉，⇧ 点选一段，⇧↑↓ 跟着扩大，Esc 不再多选；右键只有「删除 N 项」；拖选中的一行就拖所有选中的', async () => {
  // 作业文件夹里的文件按 zh-CN 排：笔记.md、答案.md、data.csv、README.md
  await item('笔记.md').click()
  await expect(leftBar().getByRole('tab', { name: '笔记.md' })).toHaveAttribute('aria-selected', 'true')
  await item('data.csv').click({ modifiers: ['Shift'] })
  for (const name of ['笔记.md', '答案.md', 'data.csv']) await expect(item(name)).toHaveAttribute('aria-selected', 'true')
  await expect(item('README.md')).toHaveAttribute('aria-selected', 'false')
  // ⌘ 点、⇧ 点只选中，不打开
  await expect(page.getByRole('tab', { name: 'data.csv' })).toHaveCount(0)
  await item('答案.md').click({ modifiers: ['Meta'] })
  await expect(item('答案.md')).toHaveAttribute('aria-selected', 'false')
  await expect(item('data.csv')).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: 'test-results/file-move-2-multi.png', animations: 'disabled' })

  // 右键选中的一行：只有对几项一起做的
  await item('data.csv').click({ button: 'right' })
  await expect(openMenus()).toHaveCount(1)
  await expect(openMenus().getByRole('menuitem', { name: '删除 2 项（移到废纸篓）' })).toBeVisible()
  await expect(openMenus().getByRole('menuitem', { name: '重命名' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(openMenus()).toHaveCount(0)

  // Esc：回到平常的高亮（当前打开的文件）
  await item('data.csv').focus()
  await page.keyboard.press('Escape')
  await expect(item('data.csv')).toHaveAttribute('aria-selected', 'false')
  await expect(item('笔记.md')).toHaveAttribute('aria-selected', 'true')

  // ⇧↓ / ⇧↑：从焦点所在的那一行（data.csv）开始选
  await page.keyboard.press('Shift+ArrowDown')
  await expect(item('README.md')).toBeFocused()
  await expect(item('README.md')).toHaveAttribute('aria-selected', 'true')
  await expect(item('data.csv')).toHaveAttribute('aria-selected', 'true')
  await expect(item('笔记.md')).toHaveAttribute('aria-selected', 'false')
  await page.keyboard.press('Shift+ArrowUp')
  await expect(item('README.md')).toHaveAttribute('aria-selected', 'false')
  await expect(item('data.csv')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(item('data.csv')).toHaveAttribute('aria-selected', 'false')

  // 选两个拖到 docs 上
  await item('答案.md').click()
  await item('data.csv').click({ modifiers: ['Meta'] })
  await drag(item('data.csv'), item('docs'), {
    check: async () => {
      await expect(hint()).toHaveText('松开鼠标，移到「docs」')
      for (const name of ['答案.md', 'data.csv']) await expect(item(name).locator('xpath=..')).toHaveClass(/_dragged_/)
    }
  })
  await expect(toast('已把 2 项移到「docs」')).toBeVisible()
  expect(read('docs/答案.md')).toBe('# 答案\n')
  expect(read('docs/data.csv')).toBe('x,y\n1,2\n')
  for (const p of ['docs/答案.md', 'docs/data.csv']) await expect(item(p)).toHaveAttribute('aria-selected', 'true')
  // 打开着的答案.md 跟着走
  await expect(leftBar().getByRole('tab', { name: '答案.md' })).toHaveAttribute('title', `${A}/docs/答案.md`)
  await undo('已把 2 项移到「docs」')
  for (const name of ['答案.md', 'data.csv']) expect(existsSync(inRepo(name))).toBe(true)
  await expect(leftBar().getByRole('tab', { name: '答案.md' })).toHaveAttribute('title', `${A}/答案.md`)
  for (const name of ['答案.md', 'data.csv']) await expect(item(name)).toHaveAttribute('aria-selected', 'true')

  // 多选着的时候拖没选中的一行：只拖它
  await drag(item('笔记.md'), item('images'))
  await expect(toast('已移到「images」').last()).toBeVisible()
  expect(existsSync(inRepo('images/笔记.md'))).toBe(true)
  expect(existsSync(inRepo('答案.md'))).toBe(true)
  await undo('已移到「images」')
  expect(existsSync(inRepo('笔记.md'))).toBe(true)
})

test('重名：一个一个问；取消 = 留在原处，保留两者 = 改名为「重名 2.md」，替换后「撤销」把被替换的也放回来；「对所有冲突都这样」', async () => {
  writeFileSync(inRepo('重名.md'), '新的\n')
  writeFileSync(inRepo('docs/重名.md'), '旧的\n')
  writeFileSync(inRepo('另一个.md'), '新的另一个\n')
  writeFileSync(inRepo('docs/另一个.md'), '旧的另一个\n')
  await refreshTree()

  // 取消
  await drag(item('重名.md'), item('docs'))
  await expect(modal()).toBeVisible()
  await expect(page.getByRole('dialog', { name: '「docs」里已经有文件「重名.md」了' })).toBeVisible()
  await expect(modal().getByText('「docs」里已经有文件「重名.md」了')).toBeVisible()
  await expect(modal().getByText(/保留两者：移过去的名字后面加上编号，如「重名 2\.md」。$/)).toBeVisible()
  await expect(modal().getByRole('checkbox')).toHaveCount(0)
  await expect(modal()).toHaveCSS('opacity', '1')
  await expect(modal()).toHaveCSS('transform', 'none')
  await page.screenshot({ path: 'test-results/file-move-3-conflict.png', animations: 'disabled' })
  await modal().getByRole('button', { name: '取消' }).click()
  await expect(modal()).toBeHidden()
  expect(read('重名.md')).toBe('新的\n')
  expect(read('docs/重名.md')).toBe('旧的\n')

  // 保留两者
  await drag(item('重名.md'), item('docs'))
  await modal().getByRole('button', { name: '保留两者' }).click()
  await expect(toast('已移到「docs」，重名的改叫「重名 2.md」')).toBeVisible()
  expect(read('docs/重名 2.md')).toBe('新的\n')
  expect(read('docs/重名.md')).toBe('旧的\n')
  await undo('重名的改叫「重名 2.md」')
  expect(read('重名.md')).toBe('新的\n')
  expect(existsSync(inRepo('docs/重名 2.md'))).toBe(false)
  // 弹窗收起的动画放完了再拖（还在收起时它挡着文件栏，按不到行上）
  await expect(modal()).toBeHidden()

  // 替换，再撤销：两个都回来
  await drag(item('重名.md'), item('docs'))
  await modal().getByRole('button', { name: '替换' }).click()
  await expect(toast(/^已移到「docs」，替换了 1 项/)).toBeVisible()
  expect(read('docs/重名.md')).toBe('新的\n')
  expect(existsSync(inRepo('重名.md'))).toBe(false)
  await expect(item('docs/重名.md')).toHaveAttribute('aria-selected', 'true')
  await undo(/替换了 1 项/)
  expect(read('重名.md')).toBe('新的\n')
  expect(read('docs/重名.md')).toBe('旧的\n')
  await expect(item('docs/重名.md')).toBeVisible()

  // 一起拖两项、只有一个重名：说清楚「取消」只是这一项留在原处，别的照常移动
  await item('答案.md').click()
  await item('重名.md').click({ modifiers: ['Meta'] })
  await drag(item('重名.md'), item('docs'))
  await expect(modal().getByText(/取消：这一项留在原处，别的照常移动。$/)).toBeVisible()
  await expect(modal().getByRole('checkbox')).toHaveCount(0)
  await modal().getByRole('button', { name: '取消' }).click()
  await expect(modal()).toBeHidden()
  await expect(toast('已移到「docs」').last()).toBeVisible()
  expect(read('docs/答案.md')).toBe('# 答案\n')
  expect(read('重名.md')).toBe('新的\n')
  await undo('已移到「docs」')
  expect(read('答案.md')).toBe('# 答案\n')

  // 两个都重名：勾「对所有冲突都这样」后保留两者，只问一次
  await item('另一个.md').click()
  await item('重名.md').click({ modifiers: ['Meta'] })
  await drag(item('重名.md'), item('docs'))
  await expect(modal().getByText('「docs」里已经有文件「另一个.md」了')).toBeVisible()
  await modal().getByRole('checkbox', { name: '对所有冲突都这样（还有 1 个）' }).check()
  await expect(modal()).toHaveCSS('opacity', '1')
  await expect(modal()).toHaveCSS('transform', 'none')
  await page.screenshot({ path: 'test-results/file-move-4-conflict-all.png', animations: 'disabled' })
  await modal().getByRole('button', { name: '保留两者' }).click()
  await expect(modal()).toBeHidden()
  await expect(toast('已把 2 项移到「docs」，2 项重名的名字后面加了编号')).toBeVisible()
  expect(read('docs/另一个 2.md')).toBe('新的另一个\n')
  expect(read('docs/重名 2.md')).toBe('新的\n')
  await undo('2 项重名的名字后面加了编号')
  expect(read('另一个.md')).toBe('新的另一个\n')
  expect(read('重名.md')).toBe('新的\n')
})

test('替换打开着、没保存的文件：它的标签关掉（修改先存好、和它一起放着，撤销时回来），同一个路径只有一个标签；⌘S、撤销都不会把移过去的盖掉', async () => {
  writeFileSync(inRepo('换掉.md'), '# 新的\n\n新的内容\n')
  writeFileSync(inRepo('docs/换掉.md'), '# 旧的\n\n旧的内容\n')
  await refreshTree()
  if ((await item('docs').getAttribute('aria-expanded')) !== 'true') await item('docs').click()
  await item('docs/换掉.md').click()
  await editor('docs/换掉.md').getByText('旧的内容', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('，编辑中')
  await item('换掉.md').click()
  await expect(editor('换掉.md')).toContainText('新的内容')
  await drag(item('换掉.md'), item('docs'))
  await modal().getByRole('button', { name: '替换' }).click()
  await expect(toast(/^已移到「docs」，替换了 1 项/).last()).toBeVisible()
  expect(read('docs/换掉.md')).toBe('# 新的\n\n新的内容\n')
  await expect(tabsAt('docs/换掉.md')).toHaveCount(1)
  await expect(tabsAt('换掉.md')).toHaveCount(0)
  await expect(page.locator(`[data-pane="${A}/docs/换掉.md"]:not([data-fading])`)).toHaveCount(1)
  await expect(tabsAt('docs/换掉.md').getByRole('img', { name: '未保存' })).toHaveCount(0)
  await expect(editor('docs/换掉.md')).toContainText('新的内容')
  await page.keyboard.press('Meta+KeyS')
  // 撤销：两个都回到原来的位置，被替换的那个带着编辑中的修改；标签跟回去，还是一个路径一个
  await undo(/替换了 1 项/)
  expect(read('换掉.md')).toBe('# 新的\n\n新的内容\n')
  expect(read('docs/换掉.md')).toContain('旧的内容，编辑中')
  await expect(tabsAt('换掉.md')).toHaveCount(1)
  await expect(tabsAt('docs/换掉.md')).toHaveCount(0)
  await expect(editor('换掉.md')).toContainText('新的内容')
  await page.keyboard.press('Meta+KeyS')
  expect(read('换掉.md')).toBe('# 新的\n\n新的内容\n')
})

test('Esc：焦点在文件栏的空白处也不再多选；拿起来的那一行移走了，焦点到移过去的那一行上，键盘接着能用', async () => {
  writeFileSync(inRepo('u1.md'), 'u1\n')
  writeFileSync(inRepo('u2.md'), 'u2\n')
  await refreshTree()
  await item('u1.md').click()
  await item('u2.md').click({ modifiers: ['Meta'] })
  await expect(item('u2.md')).toHaveAttribute('aria-selected', 'true')
  const box = (await tree().locator('xpath=..').boundingBox())!
  await page.mouse.click(box.x + 30, box.y + box.height - 16)
  await page.keyboard.press('Escape')
  await expect(item('u2.md')).toHaveAttribute('aria-selected', 'false')
  await expect(item('u1.md')).toHaveAttribute('aria-selected', 'true')

  // 没提交过的 u2.md 移走了（原来的那一行没了）
  await drag(item('u2.md'), item('docs'))
  await expect(toast('已移到「docs」').last()).toBeVisible()
  await expect(item('u2.md')).toHaveCount(0)
  await expect(item('docs/u2.md')).toBeFocused()
  await expect(item('docs/u2.md')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(item('docs/u2.md')).toHaveAttribute('aria-selected', 'false')
  await page.keyboard.press('ArrowDown')
  await expect(item('docs/u2.md')).not.toBeFocused()
  await expect(tree().locator('[role="treeitem"]:focus')).toHaveCount(1)
  await undo('已移到「docs」')
  expect(read('u2.md')).toBe('u2\n')
  // 收拾干净（后面的用例按文件栏里的顺序选）
  rmSync(inRepo('u1.md'))
  rmSync(inRepo('u2.md'))
  await refreshTree()
  await expect(item('u1.md')).toHaveCount(0)
})

test('拖着停在收起的文件夹上一会儿就展开，接着拖进里面的文件夹', async () => {
  await expect(item('archive')).toHaveAttribute('aria-expanded', 'false')
  const a = await center(item('README.md'))
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  const b = await center(item('archive'))
  await page.mouse.move(b.x, b.y, { steps: 10 })
  await expect(item('archive')).toHaveAttribute('aria-expanded', 'true')
  const c = await center(item('archive/2025'))
  await page.mouse.move(c.x, c.y, { steps: 6 })
  await expect(item('archive/2025')).toHaveAttribute('aria-expanded', 'true')
  await expect(hint()).toHaveText('松开鼠标，移到「2025」')
  await page.mouse.up()
  await expect(toast('已移到「2025」')).toBeVisible()
  expect(existsSync(inRepo('archive/2025/README.md'))).toBe(true)
  await expect(item('archive/2025/README.md')).toHaveAttribute('aria-selected', 'true')
  await undo('已移到「2025」')
  expect(existsSync(inRepo('README.md'))).toBe(true)
})

test('打开着、没保存的文件移走了：标签跟着走，照样是没保存的，⌘S 存到新的位置', async () => {
  await item('笔记.md').click()
  await editor('笔记.md').getByText('第一段', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('，还没保存')
  // 马上拖（编辑器还没报告刚打的字）
  await drag(item('笔记.md'), item('docs'))
  await expect(toast('已移到「docs」').last()).toBeVisible()
  const tab = leftBar().locator('[data-tab-path]').filter({ has: page.getByRole('tab', { name: '笔记.md' }) })
  await expect(tab.getByRole('tab')).toHaveAttribute('title', `${A}/docs/笔记.md`)
  await expect(tab.getByRole('img', { name: '未保存' })).toBeVisible()
  await expect(editor('docs/笔记.md')).toContainText('第一段，还没保存')
  expect(read('docs/笔记.md')).toBe('# 笔记\n\n第一段\n')
  await page.keyboard.press('Meta+KeyS')
  await expect(tab.getByRole('img', { name: '未保存' })).toHaveCount(0)
  expect(read('docs/笔记.md')).toContain('第一段，还没保存')
  expect(existsSync(inRepo('笔记.md'))).toBe(false)
  // 放回来（标签也跟回来）
  await undo('已移到「docs」')
  expect(read('笔记.md')).toContain('第一段，还没保存')
  await expect(tab.getByRole('tab')).toHaveAttribute('title', `${A}/笔记.md`)
})

test('拖到编辑区上是打开：左半边在这一栏、右半边在右边打开，几个一起打开；文件夹不打开；文件都没有移动', async () => {
  const box = (await editorArea().boundingBox())!
  const left = { x: box.x + box.width * 0.25, y: box.y + box.height / 2 }
  const right = { x: box.x + box.width * 0.75, y: box.y + box.height / 2 }
  await drag(item('答案.md'), left, {
    check: async () => {
      await expect(zone()).toHaveText('在这里打开')
      await expect(zone()).toHaveAttribute('data-drop-zone', 'main')
      // 拖到右半边：还是这一个框（滑过去），字换了；再回到左半边
      const box = await zone().elementHandle()
      await page.mouse.move(right.x, right.y, { steps: 4 })
      await expect(zone()).toHaveText('在右边打开')
      await expect(zone()).toHaveAttribute('data-drop-zone', 'right')
      expect(await zone().evaluate((el, b) => el === b, box)).toBe(true)
      await page.mouse.move(left.x, left.y, { steps: 4 })
      await expect(zone()).toHaveText('在这里打开')
    }
  })
  await expect(zone()).toHaveCount(0)
  await expect(leftBar().getByRole('tab', { name: '答案.md' })).toHaveAttribute('aria-selected', 'true')
  expect(existsSync(inRepo('答案.md'))).toBe(true)

  await drag(item('data.csv'), right, {
    check: async () => {
      await expect(zone()).toHaveText('在右边打开')
    }
  })
  await expect(rightBar().getByRole('tab', { name: 'data.csv' })).toHaveAttribute('aria-selected', 'true')
  expect(existsSync(inRepo('data.csv'))).toBe(true)

  // 几个一起（⌘ 点从高亮着的当前文件 data.csv 开始加，再把它去掉）：分栏了，拖到左边那一栏
  await item('重名.md').click({ modifiers: ['Meta'] })
  await item('另一个.md').click({ modifiers: ['Meta'] })
  if ((await item('data.csv').getAttribute('aria-selected')) === 'true') await item('data.csv').click({ modifiers: ['Meta'] })
  for (const name of ['重名.md', '另一个.md']) await expect(item(name)).toHaveAttribute('aria-selected', 'true')
  await expect(item('data.csv')).toHaveAttribute('aria-selected', 'false')
  await drag(item('重名.md'), left, {
    check: async () => {
      await expect(zone()).toHaveText('在左边打开')
    }
  })
  for (const name of ['重名.md', '另一个.md']) await expect(leftBar().getByRole('tab', { name })).toBeVisible()
  // 按文件栏里的顺序打开（另一个.md、重名.md），最后一个是当前标签
  await expect(leftBar().getByRole('tab', { selected: true })).toHaveText('重名.md')
  // 文件夹：拖到上面时就说打不开，松手什么都不做（不打开、不移动）
  await drag(item('docs'), right, {
    check: async () => {
      await expect(zone()).toHaveText('文件夹不能在这里打开')
      await expect(zone()).toHaveClass(/_dropZoneDenied_/)
    }
  })
  await expect(zone()).toHaveCount(0)
  await expect(page.locator(`[data-tab-path="${A}/docs"]`)).toHaveCount(0)
  expect(existsSync(inRepo('docs/readme.txt'))).toBe(true)
})

test('从 Finder 拖进来照样是复制', async () => {
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'e2e-files'
    input.style.display = 'none'
    document.body.appendChild(input)
  })
  await page.setInputFiles('#e2e-files', [join(desk, '实验.md')])
  await page.evaluate(() => {
    const input = document.getElementById('e2e-files') as HTMLInputElement
    const dt = new DataTransfer()
    for (const f of Array.from(input.files ?? [])) dt.items.add(f)
    input.remove()
    ;(window as unknown as { __e2eDT: DataTransfer }).__e2eDT = dt
  })
  const fire = (target: Locator, types: string[]): Promise<void> =>
    target.evaluate((el, types) => {
      const dt = (window as unknown as { __e2eDT: DataTransfer }).__e2eDT
      for (const type of types) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    }, types)
  await fire(item('docs'), ['dragenter', 'dragover'])
  await expect(hint()).toHaveText('松开鼠标，复制到「docs」文件夹')
  await fire(item('docs'), ['drop'])
  await expect(toast(`已复制「实验.md」到 ${A}/docs/`)).toBeVisible()
  expect(read('docs/实验.md')).toBe('# 实验\n')
  expect(readFileSync(join(desk, '实验.md'), 'utf8')).toBe('# 实验\n')
})

test('动画：高亮、变淡、提示、移过来的行、文件栏的虚线框、编辑区上的框有过渡；系统设置了「减少动态效果」时都是 0', async () => {
  const timing = (): Promise<Record<'row' | 'wrap' | 'hint' | 'hintIn' | 'scroll', string>> =>
    page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[role="treeitem"]')!
      const hint = document.querySelector<HTMLElement>('[class*="_dropHint_"]')
      return {
        row: getComputedStyle(row).transitionDuration,
        wrap: getComputedStyle(row.parentElement!).transitionDuration,
        hint: hint ? getComputedStyle(hint).transitionDuration : 'none',
        hintIn: hint ? getComputedStyle(hint).animationDuration : 'none',
        scroll: getComputedStyle(row.closest('[role="tree"]')!.parentElement!).transitionDuration
      }
    })
  const zoneTiming = (): Promise<Record<'zone' | 'label', string>> =>
    page.evaluate(() => {
      const z = document.querySelector<HTMLElement>('[data-drop-zone]')
      const label = z?.querySelector('span')
      return { zone: z ? getComputedStyle(z).transitionDuration : 'none', label: label ? getComputedStyle(label).animationDuration : 'none' }
    })
  /** 拖着 README.md 停在 docs 上、编辑区上读一下 */
  const during = async (): Promise<Record<string, string>> => {
    let t!: Record<string, string>
    await drag(item('README.md'), item('README.md'), {
      check: async () => {
        const b = await center(item('docs'))
        await page.mouse.move(b.x, b.y, { steps: 4 })
        await expect(hint()).toHaveText('松开鼠标，移到「docs」')
        t = await timing()
        const e = (await editorArea().boundingBox())!
        await page.mouse.move(e.x + e.width * 0.25, e.y + e.height / 2, { steps: 4 })
        await expect(zone()).toBeVisible()
        t = { ...t, ...(await zoneTiming()) }
        // 拖回原处松手：什么都不变
        const a = await center(item('README.md'))
        await page.mouse.move(a.x, a.y, { steps: 4 })
      }
    })
    await expect(hint()).toHaveCount(0)
    await expect(zone()).toHaveCount(0)
    return t
  }
  const normal = await during()
  for (const v of Object.values(normal)) expect(v).not.toMatch(/^(0s(, 0s)*|none)$/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    const reduced = await during()
    expect(reduced).toEqual({ row: '0s, 0s', wrap: '0s', hint: '0s', hintIn: '0s', scroll: '0s, 0s', zone: '0s, 0s, 0s', label: '0s' })
    expect(existsSync(inRepo('README.md'))).toBe(true)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})
