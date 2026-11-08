// 表格格子里的编辑（离线，markdownTables.ts）：格子里打的「|」存成「\|」，这一格不断开、后面的格子不挪、最后一格不丢；原来就有的「\|」（字里的、行内代码里的）改了别的格子还在；
// 格子里打了「|」又删掉、换掉：不多出一个「\」；
// 粘贴几行字、几段、Excel / 网页上的表格到格子里：留在这一格，行和行之间是 <br />（和格子里按回车一样），可以撤销；只有一行的照旧，Markdown 读成块的一行（「- 项」「# 标题」）也留在这一格；
// Tab / ⇧Tab 光标到下一格 / 上一格的字的最后（不选中，接着打的字接在后面），跨行、跨表头，最后一格不动；
// 打开一会儿后第一次修改就是在格子里回车 / ⇧↵、马上接着打字：换的行还在；在文件最后（空文件、引用里也一样）打「| a | b |」回车建的表格，前面只空一行。每一项都看保存后的文件
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const TABLE = '| a | b |\n| - | - |\n| x | y |\n'
const TABLE3 = '| a | b | c |\n| - | - | - |\n| x | y | z |\n'
const FILES = {
  'pipe.md': TABLE3,
  'pipe-edge.md': TABLE3,
  'pipe-bs.md': TABLE,
  'pipe-del.md': TABLE,
  'pipe-over.md': TABLE,
  'pipe-kept.md': '| a | b |\n| - | - |\n| p\\|q | `x\\|y` |\n| 1 | 2 |\n',
  'code.md': '| a | b |\n| - | - |\n| `ab` | `cd` |\n',
  'paste-lines.md': TABLE,
  'paste-paras.md': TABLE,
  'paste-excel.md': TABLE,
  'paste-one.md': TABLE,
  'paste-block.md': TABLE3,
  'paste-block-html.md': TABLE,
  'paste-undo.md': TABLE,
  'tab.md': TABLE,
  'tab-back.md': TABLE,
  'tab-rows.md': '| a | b |\n| - | - |\n| x | y |\n| p | q |\n',
  'tab-empty.md': '| a | b |\n| - | - |\n| x |   |\n',
  'tab-br.md': '| a | b |\n| - | - |\n| x | y<br />w |\n',
  'tab-last.md': TABLE,
  'enter.md': TABLE,
  'enter-shift.md': TABLE,
  'end.md': 'start\n',
  'end-empty.md': '',
  'end-quote.md': '> q\n'
}

const root = makeTempDir('table-editing-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const cell = (text: string): Locator => editor().locator('td, th').filter({ hasText: text }).first()

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 光标放到 scope 里含 text 的文字第 offset 个字前；length：从那里往后选中几个字 */
async function caret(scope: Locator, text: string, offset: number, length = 0): Promise<void> {
  await scope.evaluate(
    (el, [t, o, l]) => {
      ;(el.closest('.vditor-reset') as HTMLElement).focus()
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(t as string) ?? -1
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(n, i + (o as number))
        if (l) range.setEnd(n, i + (o as number) + (l as number))
        getSelection()?.removeAllRanges()
        getSelection()?.addRange(range)
        return
      }
      throw new Error(`找不到 ${t}`)
    },
    [text, offset, length] as const
  )
}

/** 在光标处粘贴（合成的粘贴事件，不碰系统剪贴板） */
async function paste(data: Record<string, string>): Promise<void> {
  await editor().evaluate((el, d) => {
    const dt = new DataTransfer()
    for (const [type, value] of Object.entries(d)) dt.setData(type, value)
    const node = getSelection()?.anchorNode
    const target = (node instanceof Element ? node : node?.parentElement) ?? el
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, data)
}

/** 光标在哪一格（格子的字）、选区是不是收起来的 */
async function caretCell(): Promise<{ cell: string | null; collapsed: boolean }> {
  return page.evaluate(() => {
    const sel = getSelection()
    const n = sel?.rangeCount ? sel.getRangeAt(0).startContainer : null
    const el = n instanceof Element ? n : (n?.parentElement ?? null)
    return { cell: el?.closest('td, th')?.textContent ?? null, collapsed: Boolean(sel?.isCollapsed) }
  })
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 表格\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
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

test('格子里打「|」：存成「\\|」，这一行还是三格，后面的格子不挪、最后一格不丢', async () => {
  await open('pipe.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.type('p|q', { delay: 30 })
  await expect(editor().locator('tbody tr').first().locator('td')).toHaveCount(3)
  await expect(editor().locator('tbody td').nth(2)).toHaveText('z')
  // 显示成「|」：转义的「\」只在光标挨着时显示（和别的标记一样），点到别的格子就看不见了
  const slash = editor().locator('tbody td').first().locator('[data-type="backslash"] .vditor-ir__marker')
  await editor().locator('tbody td').nth(1).click()
  await expect.poll(() => slash.evaluate((m) => m.getBoundingClientRect().width)).toBe(0)
  await saved('pipe.md', '| a     | b | c |\n| ----- | - | - |\n| xp\\|q | y | z |\n')
})

test('格子开头、最后打「|」，连打两个', async () => {
  await open('pipe-edge.md')
  await caret(cell('y'), 'y', 0)
  await page.keyboard.type('|')
  await caret(cell('z'), 'z', 1)
  await page.keyboard.type('||')
  await expect(editor().locator('tbody tr').first().locator('td')).toHaveCount(3)
  await saved('pipe-edge.md', '| a | b   | c     |\n| - | --- | ----- |\n| x | \\|y | z\\|\\| |\n')
})

test('格子里打了「|」又按 Backspace 删掉：「\\」也一起删掉，接着打的字前面没有「\\」', async () => {
  await open('pipe-bs.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.type('|')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('q')
  await expect(editor().locator('tbody td').first()).toHaveText('xq')
  await saved('pipe-bs.md', '| a  | b |\n| -- | - |\n| xq | y |\n')
})

test('格子里打的「|」用 Delete 删掉、选中换成别的字：也不留「\\」', async () => {
  await open('pipe-del.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.type('|')
  // 光标在「\」和「|」中间
  await caret(cell('x'), '|', 0)
  await page.keyboard.press('Delete')
  await page.keyboard.type('q')
  await expect(editor().locator('tbody td').first()).toHaveText('xq')
  await saved('pipe-del.md', '| a  | b |\n| -- | - |\n| xq | y |\n')
  await open('pipe-over.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.type('|')
  await caret(cell('x'), '|', 0, 1)
  await page.keyboard.type('q')
  await expect(editor().locator('tbody td').first()).toHaveText('xq')
  await saved('pipe-over.md', '| a  | b |\n| -- | - |\n| xq | y |\n')
})

test('原来就有的「\\|」（字里的、行内代码里的）：改了别的格子，保存后还是「\\|」', async () => {
  await open('pipe-kept.md')
  await caret(cell('2'), '2', 1)
  await page.keyboard.type('0')
  await saved('pipe-kept.md', '| a    | b      |\n| ---- | ------ |\n| p\\|q | `x\\|y` |\n| 1    | 20     |\n')
})

test('格子里的行内代码：打的「|」存成 `a\\|b`；粘贴两行字用空格接起来（代码里的 <br /> 不是换行）', async () => {
  await open('code.md')
  await caret(cell('ab'), 'ab', 1)
  await page.keyboard.type('|')
  await caret(cell('cd'), 'cd', 1)
  await paste({ 'text/plain': 'p\nq' })
  await expect(editor().locator('tbody tr')).toHaveCount(1)
  await expect(editor().locator('tbody tr').first().locator('td')).toHaveCount(2)
  await saved('code.md', '| a      | b       |\n| ------ | ------- |\n| `a\\|b` | `cp qd` |\n')
})

test('粘贴两行字到格子里：留在这一格，用 <br /> 接起来，这一行不断开', async () => {
  await open('paste-lines.md')
  await caret(cell('x'), 'x', 1)
  await paste({ 'text/plain': 'p\nq' })
  await expect(editor().locator('tbody tr')).toHaveCount(1)
  await expect(cell('xp').locator('br')).toHaveCount(1)
  await saved('paste-lines.md', '| a         | b |\n| --------- | - |\n| xp<br />q | y |\n')
})

test('粘贴几段（中间空一行）：空行也留着', async () => {
  await open('paste-paras.md')
  await caret(cell('x'), 'x', 1)
  await paste({ 'text/plain': 'p\n\nq\n' })
  await expect(editor().locator('tbody tr')).toHaveCount(1)
  await saved('paste-paras.md', '| a               | b |\n| --------------- | - |\n| xp<br /><br />q | y |\n')
})

test('粘贴 Excel / 网页上的表格：当成纯文字放进这一格（格子之间空一格），里面的「|」也转义', async () => {
  await open('paste-excel.md')
  await caret(cell('y'), 'y', 1)
  await paste({
    'text/html': '<table><thead><tr><th>Name</th><th>Score</th></tr></thead><tbody><tr><td>A</td><td>90</td></tr><tr><td>B|C</td><td>80</td></tr></tbody></table>',
    'text/plain': 'Name\tScore\r\nA\t90\r\nB|C\t80\r\n'
  })
  await expect(editor().locator('table')).toHaveCount(1)
  await expect(editor().locator('tbody tr')).toHaveCount(1)
  await saved(
    'paste-excel.md',
    '| a | b                                  |\n| - | ---------------------------------- |\n| x | yName Score<br />A 90<br />B\\|C 80 |\n'
  )
})

test('只有一行的字照旧交给 Vditor', async () => {
  await open('paste-one.md')
  await caret(cell('x'), 'x', 1)
  await paste({ 'text/plain': 'hello' })
  await saved('paste-one.md', '| a      | b |\n| ------ | - |\n| xhello | y |\n')
})

test('粘贴一行 Markdown 读成块的字（「- 项」「# 标题」「---」）：留在这一格，表格后面不多出列表、标题', async () => {
  await open('paste-block.md')
  await caret(cell('x'), 'x', 1)
  // 编辑器里复制的列表项：纯文字是一行 Markdown，HTML 是空的
  await paste({ 'text/plain': '- item', 'text/html': '' })
  await caret(cell('y'), 'y', 1)
  await paste({ 'text/plain': '# T' })
  await caret(cell('z'), 'z', 1)
  await paste({ 'text/plain': '---' })
  await expect(editor().locator('table')).toHaveCount(1)
  await expect(editor().locator('ul, h1, [data-type="yaml-front-matter"]')).toHaveCount(0)
  await saved('paste-block.md', '| a       | b    | c    |\n| ------- | ---- | ---- |\n| x- item | y# T | z--- |\n')
})

test('网页、别的编辑器里复制的一行（HTML 里的字是「1. 步骤」）：也留在这一格', async () => {
  await open('paste-block-html.md')
  await caret(cell('x'), 'x', 1)
  await paste({ 'text/html': '<meta charset="utf-8"><div><span>1. step</span></div>', 'text/plain': '1. step' })
  await expect(editor().locator('ol')).toHaveCount(0)
  await saved('paste-block-html.md', '| a        | b |\n| -------- | - |\n| x1. step | y |\n')
})

test('粘贴到格子里的可以撤销', async () => {
  await open('paste-undo.md')
  await page.waitForTimeout(1000)
  await caret(cell('x'), 'x', 1)
  await paste({ 'text/plain': 'p\nq' })
  await saved('paste-undo.md', '| a         | b |\n| --------- | - |\n| xp<br />q | y |\n')
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(cell('x')).toHaveText('x')
  await saved('paste-undo.md', TABLE)
})

test('Tab：光标到下一格的字的最后、不选中，接着打的字接在后面', async () => {
  await open('tab.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.press('Tab')
  expect(await caretCell()).toEqual({ cell: 'y', collapsed: true })
  await page.keyboard.type('Z')
  await saved('tab.md', '| a | b  |\n| - | -- |\n| x | yZ |\n')
})

test('⇧Tab：光标到上一格的字的最后', async () => {
  await open('tab-back.md')
  await caret(cell('y'), 'y', 1)
  await page.keyboard.press('Shift+Tab')
  expect(await caretCell()).toEqual({ cell: 'x', collapsed: true })
  await page.keyboard.type('W')
  await saved('tab-back.md', '| a  | b |\n| -- | - |\n| xW | y |\n')
})

test('Tab / ⇧Tab 跨行、跨表头', async () => {
  await open('tab-rows.md')
  await caret(cell('b'), 'b', 0)
  for (const [key, text] of [
    ['Tab', '1'],
    ['Tab', '2'],
    ['Tab', '3'],
    ['Shift+Tab', ''],
    ['Shift+Tab', '4']
  ]) {
    await page.keyboard.press(key)
    if (text) await page.keyboard.type(text)
  }
  await saved('tab-rows.md', '| a   | b  |\n| --- | -- |\n| x14 | y2 |\n| p3  | q  |\n')
  // 表身第一格 ⇧Tab 到表头的最后一格
  await page.keyboard.press('Shift+Tab')
  expect(await caretCell()).toEqual({ cell: 'b', collapsed: true })
  await page.keyboard.type('5')
  await saved('tab-rows.md', '| a   | b5 |\n| --- | -- |\n| x14 | y2 |\n| p3  | q  |\n')
})

test('Tab 到空的格子、有 <br /> 的格子（光标在最后一行的最后）', async () => {
  await open('tab-empty.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.press('Tab')
  await page.keyboard.type('Z')
  await saved('tab-empty.md', '| a | b |\n| - | - |\n| x | Z |\n')
  await open('tab-br.md')
  await caret(cell('x'), 'x', 1)
  await page.keyboard.press('Tab')
  await page.keyboard.type('Z')
  await saved('tab-br.md', '| a | b         |\n| - | --------- |\n| x | y<br />wZ |\n')
})

test('最后一格按 Tab：光标不动（和以前一样）', async () => {
  await open('tab-last.md')
  await caret(cell('y'), 'y', 1)
  await page.keyboard.press('Tab')
  expect(await caretCell()).toEqual({ cell: 'y', collapsed: true })
  await page.keyboard.type('Q')
  await saved('tab-last.md', '| a | b  |\n| - | -- |\n| x | yQ |\n')
})

// 打开后过了 Vditor 记下第一条撤销记录的时间（800ms）、还没改过：这时它每次按键都在光标处插入又删掉一个 <span>，回车后的光标会被挪回上一行
test('打开一会儿后第一次修改就是在格子里回车 / ⇧↵、马上接着打字：换的行还在，字在新的一行', async () => {
  for (const [name, key] of [
    ['enter.md', 'Enter'],
    ['enter-shift.md', 'Shift+Enter']
  ]) {
    await open(name)
    await page.waitForTimeout(1200)
    await caret(cell('x'), 'x', 1)
    await page.keyboard.press(key)
    await page.keyboard.type('Z')
    await saved(name, '| a        | b |\n| -------- | - |\n| x<br />Z | y |\n')
  }
})

test('在文件最后打「| a | b |」回车建表格：前面只空一行', async () => {
  await open('end.md')
  await caret(editor().locator('p').first(), 'start', 5)
  await page.keyboard.press('Enter')
  await page.keyboard.type('| a | b |', { delay: 20 })
  await page.keyboard.press('Enter')
  await expect(editor().locator('table')).toHaveCount(1)
  await page.keyboard.type('x')
  await saved('end.md', 'start\n\n| a | b |\n| - | - |\n| x |   |\n')
})

test('新建的空文件里打一段、再打「| a | b |」回车建表格：前面也只空一行', async () => {
  await open('end-empty.md')
  await editor().click()
  await page.keyboard.type('start')
  await page.keyboard.press('Enter')
  await page.keyboard.type('| a | b |', { delay: 20 })
  await page.keyboard.press('Enter')
  await expect(editor().locator('table')).toHaveCount(1)
  await page.keyboard.type('x')
  await saved('end-empty.md', 'start\n\n| a | b |\n| - | - |\n| x |   |\n')
})

test('引用里打「| a | b |」回车建表格：前面只有一行「>」', async () => {
  await open('end-quote.md')
  await caret(editor().locator('blockquote p').first(), 'q', 1)
  await page.keyboard.press('Enter')
  await page.keyboard.type('| a | b |', { delay: 20 })
  await page.keyboard.press('Enter')
  await expect(editor().locator('blockquote table')).toHaveCount(1)
  await page.keyboard.type('x')
  await saved('end-quote.md', '> q\n>\n> | a | b |\n> | - | - |\n> | x |   |\n')
})
