// 编辑器的按键（离线，#16）：Tab 在列表项里哪都能缩进、⇧Tab 减少缩进；段落里的 Tab 不把光标带出编辑器、不改内容；代码块里的 Tab 是 4 个空格，选中了代码时不删代码；
// 三击选中一段（标题、任务也是）再 ⌘B 只加粗这一段的文字（下一段不被并进来）；全选、选了两整段再 ⌘B 不改内容、给提示；⇧⌘Z 重做；⌥⌘7 不切出即时渲染模式。每一项都看保存后的文件
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const FILES = {
  'list.md': '- item one\n- item two\n- item three\n',
  'para.md': 'first line here\n\nsecond para\n',
  'code.md': '```js\nlet a = 1\n```\n',
  'codesel.md': '```py\nline1\nline2\nline3\n```\n\nafter para\n',
  'bold.md': 'first line here\n\nsecond para\n',
  'heading.md': '## Title here\n\nnext para\n',
  'task.md': '- [ ] task one\n- [ ] task two\n',
  'three.md': 'para one\n\npara two\n\npara three\n',
  'all.md': 'first line here\n\nsecond para\n\n- an item\n',
  'redo.md': 'hello world\n',
  'mode.md': 'some text\n'
}

const root = makeTempDir('editor-keys-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 光标放到 scope 里含 text 的文字第 offset 个字前；length：再往后选中这么多字 */
async function caret(scope: Locator, text: string, offset: number, length = 0): Promise<void> {
  await scope.evaluate(
    (el, [t, o, len]) => {
      ;(el.closest('.vditor-reset') as HTMLElement).focus()
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(t as string) ?? -1
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(n, i + (o as number))
        range.setEnd(n, i + (o as number) + (len as number))
        getSelection()?.removeAllRanges()
        getSelection()?.addRange(range)
        return
      }
      throw new Error(`找不到 ${t}`)
    },
    [text, offset, length] as const
  )
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string | RegExp): Promise<void> {
  await page.keyboard.press('Meta+S')
  if (typeof expected === 'string') await expect.poll(() => file(name)).toBe(expected)
  else await expect.poll(() => file(name)).toMatch(expected)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 按键\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`assignment-01/${name}`, text])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('列表项里光标在中间按 Tab 缩进一级，⇧Tab 回来', async () => {
  await open('list.md')
  await caret(editor().locator('li').filter({ hasText: 'item two' }), 'item two', 3)
  await page.keyboard.press('Tab')
  await expect(editor().locator('li li')).toHaveText('item two')
  await saved('list.md', /^- item one\n {2,4}- item two\n- item three\n$/)
  await page.keyboard.press('Shift+Tab')
  await expect(editor().locator('li li')).toHaveCount(0)
  await saved('list.md', FILES['list.md'])
})

test('段落里按 Tab：光标还在编辑器里，内容不变（不会变成代码块）', async () => {
  await open('para.md')
  await caret(editor(), 'first line here', 5)
  await page.keyboard.press('Tab')
  expect(await editor().evaluate((el) => document.activeElement === el)).toBe(true)
  await page.keyboard.press('Shift+Tab')
  expect(await editor().evaluate((el) => document.activeElement === el)).toBe(true)
  await expect(editor().locator('[data-type="code-block"]')).toHaveCount(0)
  await expect(editor().locator('p').first()).toHaveText('first line here')
  // 光标还在原来的位置：接着打的字在 first 后面
  await page.keyboard.type('X')
  await saved('para.md', 'firstX line here\n\nsecond para\n')
})

test('代码块里按 Tab 插入 4 个空格', async () => {
  await open('code.md')
  await caret(editor().locator('[data-type="code-block"] pre.vditor-ir__marker--pre'), 'let a', 0)
  await page.keyboard.press('Tab')
  await saved('code.md', '```js\n    let a = 1\n```\n')
})

test('代码块里选中几行再按 Tab：什么都不做，选中的代码不会被换成空格（一直选到后面一段的也一样）', async () => {
  await open('codesel.md')
  const code = editor().locator('[data-type="code-block"] pre.vditor-ir__marker--pre')
  await caret(code, 'line1', 0, 'line1\nline2\nline3'.length)
  await page.keyboard.press('Tab')
  await expect(code).toContainText('line1\nline2\nline3')
  // 从代码块的 line2 选到后面一段的 after
  await editor().evaluate((el) => {
    const text = (sel: string, has: string): Node => {
      const walker = document.createTreeWalker(el.querySelector(sel)!, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(has)) return n
      throw new Error(`找不到 ${has}`)
    }
    const range = document.createRange()
    range.setStart(text('pre.vditor-ir__marker--pre', 'line2'), 'line1\n'.length)
    range.setEnd(text('p', 'after'), 'after'.length)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
  })
  await page.keyboard.press('Tab')
  await expect(editor().locator('p')).toHaveText('after para')
  await caret(editor().locator('p'), 'after para', 'after para'.length)
  await page.keyboard.type('X')
  await saved('codesel.md', '```py\nline1\nline2\nline3\n```\n\nafter paraX\n')
})

test('三击选中一段再 ⌘B：只加粗这一段，下一段不被并进来', async () => {
  await open('bold.md')
  await editor().getByText('first line here').click({ clickCount: 3 })
  // 三击选中的结尾落在下一段的开头（以前 ⌘B 会把两段并成一段）
  expect(await editor().evaluate(() => getSelection()?.getRangeAt(0).endContainer.textContent)).toBe('second para')
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('p')).toHaveCount(2)
  await saved('bold.md', '**first line here**\n\nsecond para\n')
})

test('三击选中标题、任务再 ⌘B：只加粗文字，## 和勾选框还在', async () => {
  await open('heading.md')
  await editor().getByText('Title here').click({ clickCount: 3 })
  await page.keyboard.press('Meta+B')
  await saved('heading.md', '## **Title here**\n\nnext para\n')

  await open('task.md')
  await editor().locator('li').filter({ hasText: 'task one' }).click({ clickCount: 3 })
  await page.keyboard.press('Meta+B')
  // Vditor 存任务列表时勾选框后面总是两个空格（不改别的、只打一个字也这样）
  await saved('task.md', /^- \[ \] +\*\*task one\*\*\n- \[ \] +task two\n$/)
})

test('选了两整段（结尾在第三段开头）再 ⌘B：不改内容，给提示', async () => {
  await open('three.md')
  const tip = page.locator('.vditor-tip').filter({ visible: true })
  await editor().evaluate((el) => {
    const [p1, , p3] = Array.from(el.querySelectorAll('p'))
    const range = document.createRange()
    range.setStart(p1.firstChild!, 0)
    range.setEnd(p3, 0)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
  })
  await page.keyboard.press('Meta+B')
  await expect(tip).toContainText('加粗、斜体等只能用在同一段文字里')
  expect(await editor().locator('[data-type="strong"]').count()).toBe(0)
  await expect(editor().locator('p')).toHaveText(['para one', 'para two', 'para three'])
})

test('全选再 ⌘B：不改内容，提示只能用在同一段里', async () => {
  await open('all.md')
  const tip = page.locator('.vditor-tip').filter({ visible: true })
  await caret(editor(), 'second para', 0)
  await page.keyboard.press('Meta+A')
  // 自己画的「加粗」按钮
  await page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).getByRole('button', { name: '加粗' }).click()
  await expect(tip).toContainText('加粗、斜体等只能用在同一段文字里')
  await expect(tip).toHaveCount(0, { timeout: 6000 })
  for (const key of ['Meta+B', 'Meta+I']) await page.keyboard.press(key)
  await expect(tip).toContainText('加粗、斜体等只能用在同一段文字里')
  expect(await editor().locator('[data-type="strong"], [data-type="em"]').count()).toBe(0)
  await expect(editor().locator('p')).toHaveCount(2)
  await expect(editor().locator('li')).toHaveText('an item')
  await saved('all.md', FILES['all.md'])
})

test('⇧⌘Z 重做', async () => {
  await open('redo.md')
  // Vditor 打开后、每次改动后都要停顿 800ms 才记一步撤销（打开后马上改，打开时的样子就记不上）
  await page.waitForTimeout(1000)
  await caret(editor(), 'world', 0, 5)
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('[data-type="strong"]')).toHaveCount(1)
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(editor().locator('[data-type="strong"]')).toHaveCount(0)
  await page.keyboard.press('Shift+Meta+Z')
  await expect(editor().locator('[data-type="strong"]')).toHaveCount(1)
  await saved('redo.md', 'hello **world**\n')
})

test('⌥⌘7 不会切出即时渲染模式', async () => {
  await open('mode.md')
  await caret(editor(), 'some text', 2)
  for (const key of ['Alt+Meta+Digit7', 'Alt+Meta+Digit9']) await page.keyboard.press(key)
  await expect(editor()).toBeVisible()
  await expect(page.locator('.vditor-wysiwyg, .vditor-sv').filter({ visible: true })).toHaveCount(0)
  await page.keyboard.type('Z')
  await saved('mode.md', 'soZme text\n')
})
