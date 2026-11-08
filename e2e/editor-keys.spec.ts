// 编辑器的按键（离线，#16）：Tab 在列表项里哪都能缩进、⇧Tab 减少缩进；段落里的 Tab 不把光标带出编辑器、不改内容；代码块里的 Tab 是 4 个空格，选中了代码时不删代码；
// 三击选中一段（标题、任务也是）再 ⌘B 只加粗这一段的文字（下一段不被并进来）；全选、选了两整段再 ⌘B 不改内容、给提示；⇧⌘Z 重做；⌥⌘7 不切出即时渲染模式；
// ⇧↵ 在段落、列表项、引用里换行不分段（存成行尾两个空格），代码块里是普通的换行，输入法输入时不管，可以撤销，文件里原有的硬换行、软换行改了别的段落后不变；
// 光标在加粗等开头的标记里换在它前面，挨着软换行时把它变成硬换行，新的一行开头没有空格，连按两次马上分段，离开时不留空行，加粗不跨换行；
// 一行最后 ⇧↵ 换出来的新一行删光了字（退格、⌦、⌥⌫、⌘⌫、选中了删掉、剪切）空行还在、光标在那一行，再退格连回上一行，可以撤销、重做；
// 任务列表里打字、打勾、⇧↵、回车新建空的任务项：勾选框后面一个空格，没改的项照原文（markdownTasks.ts；勾选框后面是标题的、字一样的项、代码块里像任务的行也是）。每一项都看保存后的文件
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
  'mode.md': 'some text\n',
  'br-para.md': 'first second\n\nnext para\n',
  'br-end.md': 'first line\n\nnext para\n',
  'br-twice.md': 'aaa\n\nbbb ccc\n',
  'br-list.md': '- item one\n- item two\n',
  'br-quote.md': '> quote here\n',
  'br-inline.md': 'aa **bold text** `code` zz\n',
  'br-code.md': '```js\nlet a = 1\n```\n',
  'br-ime.md': 'ime text\n',
  'br-undo.md': 'undo me\n',
  'br-heading.md': '## Title here\n\nbody\n',
  'br-table.md': '| a | b |\n| - | - |\n| x | y |\n',
  // 行尾两个空格、反斜杠的硬换行，软换行
  'br-keep.md': 'x  \ny\n\nc\\\nd\n\ne\nf\n\nlast\n',
  'br-marker.md': 'aa **bold text** zz\n\nbb [link](https://example.com) yy\n\ncc `code` xx\n\ndd **more** ww\n\n**lead** rest\n',
  'br-across.md': '第一行第二行\n',
  'br-soft.md': 'a line\nb line\n\nc line\nd line\n',
  'br-edge.md': 'aa **bold** zz\n\nbb *it* yy\n',
  'br-space.md': 'bbb ccc\n',
  'br-away.md': 'first line\n\nnext para\n',
  // 一行最后按 ⇧↵、打了字又删光
  'del-para.md': 'para one\n\nnext para\n',
  'del-list.md': '- item one\n- item two\n',
  'del-ordered.md': '1. item one\n2. item two\n',
  'del-task.md': '- [ ] task one\n- [ ] task two\n',
  'del-nested.md': '- top\n  - sub one\n- next\n',
  'del-parent.md': '- item one\n  - sub\n',
  'del-quote.md': '> quote here\n',
  'del-table.md': '| a | b |\n| - | - |\n| x | y |\n',
  'del-join.md': 'first line\n\nnext para\n',
  'del-undo.md': 'undo me\n',
  // 任务列表：勾选框后面一个空格，没改的项照原文（[x] 还是小写、[X] 还是大写）
  'tk-type.md': '- [ ] task one\n- [x] task two\n- [ ] task three\n',
  'tk-nested.md': '1. [ ] first `code`\n   - [x] **nested** item\n2. [X] second\n',
  'tk-tick.md': '- [ ] task one\n- [x] task two\n',
  'tk-break.md': '- [ ] task one\n- [x] task two\n',
  'tk-enter.md': '- [ ] task one\n',
  'tk-head.md': '- [ ] # 第一题\n- [ ] other\n',
  'tk-dup.md': '```md\n- [ ]  code\n- [X] done\n```\n\n- [ ] code\n- [x] done\n- [X] same\n- [x] same\n- [ ] edit\n'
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

/** scope 里的字 text（可能分在几个文本节点里）第一个字在屏幕上的位置 */
async function textBox(scope: Locator, text: string): Promise<{ top: number; left: number; height: number }> {
  return scope.evaluate((el, t) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
    let i = nodes.map((n) => n.data).join('').indexOf(t)
    if (i < 0) throw new Error(`找不到 ${t}`)
    const node = nodes.find((n) => (i < n.data.length ? true : ((i -= n.data.length), false)))!
    const range = document.createRange()
    range.setStart(node, i)
    range.setEnd(node, i + 1)
    const { top, left, height } = range.getBoundingClientRect()
    return { top, left, height }
  }, text)
}

/** below 那行紧接在 above 那行的下面（不是隔了一段的距离） */
async function nextLine(scope: Locator, above: string, below: string): Promise<void> {
  const a = await textBox(scope, above)
  const b = await textBox(scope, below)
  expect(b.top).toBeGreaterThan(a.top + a.height / 2)
  expect(b.top - a.top).toBeLessThan(a.height * 1.9)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 按键\n\n截止时间：2099 年 1 月 1 日 21:00\n\n第一行  \n第二行\n' })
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

test('README 预览里行尾两个空格的硬换行显示成换行', async () => {
  const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
  const p = readme.locator('p').filter({ hasText: '第一行' })
  await expect(p.locator('br')).toHaveCount(1)
  await nextLine(p, '第一行', '第二行')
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
  await saved('task.md', '- [ ] **task one**\n- [ ] task two\n')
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

test('段落中间按 ⇧↵：换行不分段，下一行紧接着显示，光标在新的一行开头；存成行尾两个空格', async () => {
  await open('br-para.md')
  const p = editor().locator('p').first()
  await caret(p, 'first second', 6)
  await page.keyboard.press('Shift+Enter')
  await expect(editor().locator('p')).toHaveCount(2)
  await expect(p.locator('br')).toHaveCount(1)
  await nextLine(p, 'first', 'second')
  expect(await editor().evaluate((el) => el.contains(getSelection()!.anchorNode) && getSelection()!.isCollapsed)).toBe(true)
  await page.keyboard.type('X')
  await nextLine(p, 'first', 'Xsecond')
  await saved('br-para.md', 'first  \nXsecond\n\nnext para\n')
})

test('一段最后按 ⇧↵：马上多出新的一行，接着打的字在新的一行', async () => {
  await open('br-end.md')
  const p = editor().locator('p').first()
  await caret(p, 'first line', 'first line'.length)
  const one = await p.evaluate((el) => el.getBoundingClientRect().height)
  await page.keyboard.press('Shift+Enter')
  // 新的一行显示出来了（光标在那一行）
  expect(await p.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(one * 1.5)
  // 还没打字：不存多余的东西
  await saved('br-end.md', FILES['br-end.md'])
  await page.keyboard.type('second')
  await nextLine(p, 'first', 'second')
  await expect(editor().locator('p')).toHaveCount(2)
  await saved('br-end.md', 'first line  \nsecond\n\nnext para\n')
})

test('一段里换几次行；连按两次 ⇧↵ 中间是空行（Markdown 的段落里不能有空行），马上分成两段', async () => {
  await open('br-twice.md')
  await caret(editor().locator('p').first(), 'aaa', 3)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('b1')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('b2')
  await nextLine(editor().locator('p').first(), 'b1', 'b2')
  await saved('br-twice.md', 'aaa  \nb1  \nb2\n\nbbb ccc\n')
  await caret(editor().locator('p').filter({ hasText: 'bbb ccc' }), 'bbb ccc', 3)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')
  // 第二次按下去就是两段了（不是先显示一个段落里的空行，打字时再跳成两段）
  await expect(editor().locator('p')).toHaveText(['aaab1b2', 'bbb', 'ccc'])
  await page.keyboard.type('Z')
  await expect(editor().locator('p')).toHaveText(['aaab1b2', 'bbb', 'Zccc'])
  await saved('br-twice.md', 'aaa  \nb1  \nb2\n\nbbb\n\nZccc\n')

  // 一段最后连按两次：新的一段，光标在那里
  await caret(editor().locator('p').filter({ hasText: 'Zccc' }), 'ccc', 3)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('W')
  await expect(editor().locator('p')).toHaveText(['aaab1b2', 'bbb', 'Zccc', 'W'])
  await saved('br-twice.md', 'aaa  \nb1  \nb2\n\nbbb\n\nZccc\n\nW\n')
})

test('列表项、引用里按 ⇧↵：换行不分段（不会多出一个列表项）', async () => {
  await open('br-list.md')
  await caret(editor().locator('li').filter({ hasText: 'item one' }), 'item one', 5)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('X')
  await expect(editor().locator('li')).toHaveCount(2)
  await nextLine(editor().locator('li').first(), 'item', 'Xone')
  await saved('br-list.md', '- item  \n  Xone\n- item two\n')

  await open('br-quote.md')
  await caret(editor().locator('blockquote p'), 'quote here', 6)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Y')
  await expect(editor().locator('blockquote p')).toHaveCount(1)
  await saved('br-quote.md', '> quote  \n> Yhere\n')
})

test('⇧↵ 在加粗中间就在那里换行；在行内代码里换到它后面；在一段最前面什么都不做', async () => {
  await open('br-inline.md')
  const p = editor().locator('p').first()
  await caret(p, 'aa', 0)
  await page.keyboard.press('Shift+Enter')
  await expect(p.locator('br')).toHaveCount(0)
  await page.keyboard.type('S')
  await caret(p, 'bold text', 5)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Q')
  await caret(p, 'code', 2)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('W')
  await saved('br-inline.md', 'Saa **bold  \nQtext** `code`  \nWzz\n')
})

test('代码块里按 ⇧↵ 是普通的换行；标题里什么都不做；表格的格子里照旧（Vditor 插入 <br>）', async () => {
  await open('br-code.md')
  await caret(editor().locator('[data-type="code-block"] pre.vditor-ir__marker--pre'), 'let a = 1', 5)
  await page.keyboard.press('Shift+Enter')
  await saved('br-code.md', '```js\nlet a\n = 1\n```\n')

  await open('br-heading.md')
  const tip = page.locator('.vditor-tip').filter({ visible: true })
  await caret(editor().locator('h2'), 'Title here', 5)
  await page.keyboard.press('Shift+Enter')
  await expect(editor().locator('h2 br')).toHaveCount(0)
  await expect(tip).toContainText('标题只能有一行')
  await page.keyboard.type('Z')
  await saved('br-heading.md', '## TitleZ here\n\nbody\n')
  // 选区跨了几段：什么都不做，给提示
  await editor().evaluate((el) => {
    const range = document.createRange()
    range.setStart(el.querySelector('h2 .vditor-ir__marker--heading')!.nextSibling!, 2)
    range.setEnd(el.querySelector('p')!.firstChild!, 2)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
  })
  await page.keyboard.press('Shift+Enter')
  await expect(tip).toContainText('选中的文字跨了几段')
  await expect(editor().locator('h2')).toHaveText(/TitleZ here$/)
  await expect(editor().locator('p')).toHaveText('body')

  await open('br-table.md')
  await caret(editor().locator('td').first(), 'x', 1)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('W')
  await saved('br-table.md', /^\| a +\| b \|\n\| -+ \| - \|\n\| x<br \/>W(<br \/>)? *\| y \|\n$/)
})

test('输入法正在输入时的 ⇧↵（isComposing、keyCode 229）不管', async () => {
  await open('br-ime.md')
  const p = editor().locator('p').first()
  await caret(p, 'ime text', 3)
  const codes = await p.evaluate((el) => {
    const fire = (init: KeyboardEventInit & { keyCode: number }): number => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true, cancelable: true, ...init })
      el.dispatchEvent(e)
      return e.keyCode
    }
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    const codes = [fire({ isComposing: true, keyCode: 229 }), fire({ keyCode: 229 })]
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
    return codes
  })
  expect(codes).toEqual([229, 229])
  await expect(p.locator('br')).toHaveCount(0)
  await expect(p).toHaveText('ime text')
  // 输入结束时 Vditor 重画了这一段，光标还在原来的地方
  await page.keyboard.type('Q')
  await saved('br-ime.md', 'imeQ text\n')
})

test('⇧↵ 可以撤销（⌘Z）、重做（⇧⌘Z）', async () => {
  await open('br-undo.md')
  // Vditor 打开后要停顿 800ms 才记下打开时的样子（见上面的 ⇧⌘Z）
  await page.waitForTimeout(1000)
  const p = editor().locator('p').first()
  await caret(p, 'undo me', 5)
  await page.keyboard.press('Shift+Enter')
  await expect(p.locator('br')).toHaveCount(1)
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(p.locator('br')).toHaveCount(0)
  await expect(p).toHaveText('undo me')
  await page.keyboard.press('Shift+Meta+Z')
  await expect(p.locator('br')).toHaveCount(1)
  await saved('br-undo.md', 'undo  \nme\n')
})

test('文件里原有的硬换行（两个空格、反斜杠）、软换行显示成换行；改了别的段落，这几行一个字节都不变；改了这一段硬换行也还在', async () => {
  await open('br-keep.md')
  const paras = editor().locator('p')
  await expect(paras.nth(0).locator('br')).toHaveCount(1)
  await expect(paras.nth(1).locator('br')).toHaveCount(1)
  await nextLine(paras.nth(0), 'x', 'y')
  await nextLine(paras.nth(1), 'c', 'd')
  await nextLine(paras.nth(2), 'e', 'f')
  await caret(paras.filter({ hasText: 'last' }), 'last', 4)
  await page.keyboard.type('Q')
  await saved('br-keep.md', 'x  \ny\n\nc\\\nd\n\ne\nf\n\nlastQ\n')
  await caret(paras.nth(0), 'y', 1)
  await page.keyboard.type('Z')
  await expect(paras.nth(0).locator('br')).toHaveCount(1)
  await saved('br-keep.md', 'x  \nyZ\n\nc\\\nd\n\ne\nf\n\nlastQ\n')
})

test('光标在加粗、链接、行内代码开头的标记里（点在第一个字左边）按 ⇧↵：换在它们前面；一段开头的加粗前面什么都不做', async () => {
  await open('br-marker.md')
  const para = (text: string): Locator => editor().locator('p').filter({ hasText: text })
  /** 点在 text 第一个字的左边 */
  const clickBefore = async (scope: Locator, text: string): Promise<void> => {
    const box = await textBox(scope, text)
    await page.mouse.click(box.left + 1, box.top + box.height / 2)
  }
  await clickBefore(para('bold text'), 'bold')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Q')
  // 浏览器给的光标在开头的 ** 的最后（[、` 也一样）：直接放到那里
  await caret(para('link').locator('.vditor-ir__marker').first(), '[', 1)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('R')
  await caret(para('code').locator('.vditor-ir__marker').first(), '`', 1)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('S')
  await caret(para('more').locator('.vditor-ir__marker').first(), '**', 2)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('T')
  await caret(para('lead').locator('.vditor-ir__marker').first(), '**', 2)
  await page.keyboard.press('Shift+Enter')
  await expect(para('lead').locator('br')).toHaveCount(0)
  await saved('br-marker.md', 'aa  \nQ**bold text** zz\n\nbb  \nR[link](https://example.com) yy\n\ncc  \nS`code` xx\n\ndd  \nT**more** ww\n\n**lead** rest\n')
})

test('选中跨了 ⇧↵ 换行的字再 ⌘B（或点「加粗」）：不改内容（换行不会被删掉），给提示', async () => {
  await open('br-across.md')
  const p = editor().locator('p').first()
  const tip = page.locator('.vditor-tip').filter({ visible: true })
  await caret(p, '第一行第二行', 3)
  await page.keyboard.press('Shift+Enter')
  await saved('br-across.md', '第一行  \n第二行\n')
  // 选中「一行⏎第二」（字可能分在几个文本节点里）
  const select = (): Promise<void> =>
    p.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      let seen = 0
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        if (seen <= 1 && 1 <= seen + n.length) range.setStart(n, 1 - seen)
        if (seen < 5 && 5 <= seen + n.length) range.setEnd(n, 5 - seen)
        seen += n.length
      }
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
    })
  await select()
  await page.keyboard.press('Meta+B')
  await expect(tip).toContainText('不能跨过 ⇧↵ 的换行')
  await expect(tip).toHaveCount(0, { timeout: 6000 })
  await select()
  await page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).getByRole('button', { name: '加粗' }).click()
  await expect(tip).toContainText('不能跨过 ⇧↵ 的换行')
  await expect(p.locator('[data-type="strong"]')).toHaveCount(0)
  await expect(p.locator('br')).toHaveCount(1)
  await saved('br-across.md', '第一行  \n第二行\n')
  // 同一行里的照常加粗
  await caret(p, '第二行', 0, 2)
  await page.keyboard.press('Meta+B')
  await saved('br-across.md', '第一行  \n**第二**行\n')
})

test('光标挨着文件里的软换行按 ⇧↵：软换行变成硬换行，不多出一行', async () => {
  await open('br-soft.md')
  const [ab, cd] = [editor().locator('p').first(), editor().locator('p').nth(1)]
  // 「a line」后面（软换行前面）
  await caret(ab, 'a line', 6)
  await page.keyboard.press('Shift+Enter')
  await expect(ab.locator('br')).toHaveCount(1)
  await nextLine(ab, 'a line', 'b line')
  await saved('br-soft.md', 'a line  \nb line\n\nc line\nd line\n')
  // 「d line」前面（软换行后面）
  await caret(cd, 'd line', 0)
  await page.keyboard.press('Shift+Enter')
  await expect(cd.locator('br')).toHaveCount(1)
  await nextLine(cd, 'c line', 'd line')
  await saved('br-soft.md', 'a line  \nb line\n\nc line  \nd line\n')
})

test('⇧↵ 后删掉加粗里一边的字：换行挪到加粗外面，存下来不会多出星号', async () => {
  await open('br-edge.md')
  await caret(editor().locator('strong'), 'bold', 2)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Delete')
  await caret(editor().locator('em'), 'it', 1)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Backspace')
  await expect(editor().locator('strong')).toHaveText('bo')
  await expect(editor().locator('em')).toHaveText(/^​?t$/)
  await saved('br-edge.md', 'aa **bo**  \nzz\n\nbb  \n*t* yy\n')
})

test('光标在空格前面按 ⇧↵：新的一行开头没有空格，打字时字不往左跳', async () => {
  await open('br-space.md')
  const p = editor().locator('p').first()
  await caret(p, 'bbb ccc', 3)
  await page.keyboard.press('Shift+Enter')
  const first = await textBox(p, 'bbb')
  const second = await textBox(p, 'ccc')
  expect(Math.abs(second.left - first.left)).toBeLessThan(1)
  await saved('br-space.md', 'bbb  \nccc\n')
  await page.keyboard.type('Q')
  expect(Math.abs((await textBox(p, 'Q')).left - first.left)).toBeLessThan(1)
  await saved('br-space.md', 'bbb  \nQccc\n')
})

test('一段最后按 ⇧↵ 后没打字就离开这一段：多出来的空行去掉', async () => {
  await open('br-away.md')
  const p = editor().locator('p').first()
  await caret(p, 'first line', 'first line'.length)
  const one = await p.evaluate((el) => el.getBoundingClientRect().height)
  await page.keyboard.press('Shift+Enter')
  await expect.poll(() => p.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(one * 1.5)
  await caret(editor().locator('p').nth(1), 'next para', 5)
  await expect(p.locator('br')).toHaveCount(0)
  expect(await p.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(one * 1.2)
  await page.keyboard.type('Q')
  await saved('br-away.md', 'first line\n\nnext Qpara\n')
})

const height = (scope: Locator): Promise<number> => scope.evaluate((el) => el.getBoundingClientRect().height)
/** 这一行（段落、列表项）自己的 <br>，不算子列表里的 */
const ownBreaks = (line: Locator): Promise<number> => line.evaluate((el) => el.querySelectorAll(':scope > br').length)

/**
 * 在 line 里 text 的最后按 ⇧↵、打 typed，再 remove 把它删光：空的新一行还在（多出一行高，自己的 <br> 和刚按 ⇧↵ 时一样是换行加占位的两个），
 * 光标在那一行上：接着打的 next 在 text 下面紧接着的一行
 */
async function emptyNewLine(line: Locator, text: string, typed: string, remove: () => Promise<void>, next: string): Promise<void> {
  await caret(line, text, text.length)
  const before = await height(line)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type(typed)
  await remove()
  await expect.poll(() => ownBreaks(line)).toBe(2)
  expect(await height(line)).toBeGreaterThan(before + (await textBox(line, text)).height / 2)
  await page.keyboard.type(next)
  await nextLine(line, text, next)
}

test('一行最后按 ⇧↵、打了字又删光（退格、⌦、⌥⌫、⌘⌫、选中了删掉、剪切）：空的新一行还在，光标在那一行，接着打的字在新的一行', async () => {
  const keys =
    (...list: string[]): (() => Promise<void>) =>
    async () => {
      for (const key of list) await page.keyboard.press(key)
    }
  await open('del-para.md')
  // 输入法在这一行上开始又结束（没打出字）：Vditor 重画这一段，空行也还在
  await emptyNewLine(editor().locator('p').first(), 'para one', 'X', async () => {
    await page.keyboard.press('Backspace')
    await editor().evaluate((el) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
    })
  }, 'Z')
  await saved('del-para.md', 'para one  \nZ\n\nnext para\n')

  await open('del-list.md')
  await emptyNewLine(editor().locator('li').filter({ hasText: 'item one' }), 'item one', 'X', keys('ArrowLeft', 'Delete'), 'Z')
  await saved('del-list.md', '- item one  \n  Z\n- item two\n')

  await open('del-ordered.md')
  await emptyNewLine(editor().locator('li').filter({ hasText: 'item one' }), 'item one', 'XY', keys('Alt+Backspace'), 'Z')
  await saved('del-ordered.md', '1. item one  \n   Z\n2. item two\n')

  await open('del-task.md')
  await emptyNewLine(editor().locator('li').filter({ hasText: 'task one' }), 'task one', 'XY', keys('Shift+ArrowLeft', 'Shift+ArrowLeft', 'Backspace'), 'Z')
  await saved('del-task.md', '- [ ] task one  \n  Z\n- [ ] task two\n')

  await open('del-nested.md')
  await emptyNewLine(editor().locator('li li').filter({ hasText: 'sub one' }), 'sub one', 'XY', keys('Meta+Backspace'), 'Z')
  await saved('del-nested.md', '- top\n  - sub one  \n    Z\n- next\n')

  // 后面是子列表的列表项
  await open('del-parent.md')
  await emptyNewLine(editor().locator('li').filter({ hasText: 'item one' }), 'item one', 'X', keys('Backspace'), 'Z')
  await saved('del-parent.md', '- item one  \n  Z\n  - sub\n')

  await open('del-quote.md')
  await emptyNewLine(editor().locator('blockquote p'), 'quote here', 'X', keys('Shift+ArrowLeft', 'Meta+X'), 'Z')
  await saved('del-quote.md', '> quote here  \n> Z\n')

  // 表格的格子里照旧（Vditor 插入的 <br>，Lute 自己放了占位的，不多放）
  await open('del-table.md')
  const td = editor().locator('td').first()
  await caret(td, 'x', 1)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('W')
  await page.keyboard.press('Backspace')
  await expect(td.locator('br')).toHaveCount(2)
  await page.keyboard.type('V')
  await saved('del-table.md', /^\| a +\| b \|\n\| -+ \| - \|\n\| x<br \/>V *\| y \|\n$/)
})

test('⇧↵ 后删光了字的空行：没打字就保存不存空行；再按退格删掉换行、连回上一行的最后（不留空格）；没打字就离开这一段：空行去掉', async () => {
  await open('del-join.md')
  const p = editor().locator('p').first()
  await caret(p, 'first line', 'first line'.length)
  const one = await height(p)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('X')
  await page.keyboard.press('Backspace')
  await expect.poll(() => ownBreaks(p)).toBe(2)
  await saved('del-join.md', FILES['del-join.md'])
  await page.keyboard.press('Backspace')
  await expect(p.locator('br')).toHaveCount(0)
  expect(await height(p)).toBeLessThan(one * 1.2)
  await page.keyboard.type('Z')
  await expect(p).toHaveText('first lineZ')
  await saved('del-join.md', 'first lineZ\n\nnext para\n')

  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('XY')
  await page.keyboard.press('Alt+Backspace')
  await expect.poll(() => ownBreaks(p)).toBe(2)
  await caret(editor().locator('p').nth(1), 'next para', 5)
  await expect(p.locator('br')).toHaveCount(0)
  expect(await height(p)).toBeLessThan(one * 1.2)
  await page.keyboard.type('Q')
  await saved('del-join.md', 'first lineZ\n\nnext Qpara\n')
})

test('⇧↵ 后删光了字可以撤销：⌘Z 字回来，再 ⌘Z 回到刚换行，再 ⌘Z 换行没了；⇧⌘Z 一直重做回到空的新一行，接着打的字在新的一行', async () => {
  await open('del-undo.md')
  // Vditor 每次改动后停顿 800ms 才记一步撤销（见上面的 ⇧⌘Z）
  await page.waitForTimeout(1000)
  const p = editor().locator('p').first()
  await caret(p, 'undo me', 'undo me'.length)
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(1000)
  await page.keyboard.type('X')
  await page.waitForTimeout(1000)
  await page.keyboard.press('Backspace')
  await expect.poll(() => ownBreaks(p)).toBe(2)
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(p).toHaveText('undo meX')
  await expect(p.locator('br')).toHaveCount(1)
  await page.keyboard.press('Meta+Z')
  await expect(p).toHaveText('undo me')
  await expect.poll(() => ownBreaks(p)).toBe(2)
  await page.keyboard.press('Meta+Z')
  await expect(p.locator('br')).toHaveCount(0)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Meta+Z')
  await expect(p).toHaveText('undo me')
  await expect.poll(() => ownBreaks(p)).toBe(2)
  await page.keyboard.type('Z')
  await nextLine(p, 'undo me', 'Z')
  await saved('del-undo.md', 'undo me  \nZ\n')
})

/** 列表项（含 text 的最里面那一项）的勾选框 */
const checkbox = (text: string): Locator => editor().locator('li').filter({ hasText: text }).last().locator(':scope > input[type="checkbox"]')

test('任务列表里打字（打了几次、存了几次）：勾选框后面还是一个空格，没改的项一个字节都不变', async () => {
  await open('tk-type.md')
  await caret(editor().locator('li').filter({ hasText: 'task one' }), 'task one', 8)
  await page.keyboard.type('Z')
  await saved('tk-type.md', '- [ ] task oneZ\n- [x] task two\n- [ ] task three\n')
  await page.keyboard.type('Y')
  await saved('tk-type.md', '- [ ] task oneZY\n- [x] task two\n- [ ] task three\n')
  await caret(editor().locator('li').filter({ hasText: 'task three' }), 'task three', 4)
  await page.keyboard.type('W')
  await saved('tk-type.md', '- [ ] task oneZY\n- [x] task two\n- [ ] taskW three\n')

  // 编号的列表里套着的、开头是行内代码、加粗的；改了字的项打了勾的照原文里多数的写法
  await open('tk-nested.md')
  await caret(editor().locator('li li'), 'item', 4)
  await page.keyboard.type('Z')
  await saved('tk-nested.md', '1. [ ] first `code`\n   - [x] **nested** itemZ\n2. [X] second\n')
  await caret(editor().locator('li').filter({ hasText: 'first' }).first(), 'first', 5)
  await page.keyboard.type('Y')
  await saved('tk-nested.md', '1. [ ] firstY `code`\n   - [x] **nested** itemZ\n2. [X] second\n')
})

test('任务列表里打勾、取消打勾：存成 [x]、[ ]，后面一个空格，只有这一项变了', async () => {
  await open('tk-tick.md')
  await checkbox('task one').click()
  await expect(checkbox('task one')).toBeChecked()
  await saved('tk-tick.md', '- [x] task one\n- [x] task two\n')
  await checkbox('task two').click()
  await expect(checkbox('task two')).not.toBeChecked()
  await saved('tk-tick.md', '- [x] task one\n- [ ] task two\n')
  await checkbox('task one').click()
  await saved('tk-tick.md', '- [ ] task one\n- [ ] task two\n')
})

test('任务项里按 ⇧↵：换行不分段，存成行尾两个空格，勾选框后面一个空格', async () => {
  await open('tk-break.md')
  await caret(editor().locator('li').filter({ hasText: 'task one' }), 'task one', 5)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('X')
  await expect(editor().locator('li')).toHaveCount(2)
  await nextLine(editor().locator('li').first(), 'task', 'Xone')
  await saved('tk-break.md', '- [ ] task  \n  Xone\n- [x] task two\n')
})

test('任务最后按回车新建的空任务项：存成「- [ ] 」，接着打的字前面一个空格', async () => {
  await open('tk-enter.md')
  await caret(editor().locator('li').filter({ hasText: 'task one' }), 'task one', 8)
  await page.keyboard.press('Enter')
  await expect(editor().locator('li')).toHaveCount(2)
  await expect(editor().locator('li > input[type="checkbox"]')).toHaveCount(2)
  await saved('tk-enter.md', '- [ ] task one\n- [ ] \n')
  await page.keyboard.type('new')
  await saved('tk-enter.md', '- [ ] task one\n- [ ] new\n')
})

test('勾选框后面是标题的任务项（「- [ ] # 第一题」）：改了、打勾别的项，标题还在勾选框后面', async () => {
  await open('tk-head.md')
  await caret(editor().locator('li').filter({ hasText: 'other' }), 'other', 5)
  await page.keyboard.type('Z')
  await saved('tk-head.md', '- [ ] # 第一题\n- [ ] otherZ\n')
  await checkbox('otherZ').click()
  await expect(checkbox('otherZ')).toBeChecked()
  await saved('tk-head.md', '- [ ] # 第一题\n- [x] otherZ\n')
})

test('字一样的项、代码块里像任务的行：改了、打勾别的项，没改的项照原文', async () => {
  await open('tk-dup.md')
  await caret(editor().locator('li').filter({ hasText: 'edit' }), 'edit', 4)
  await page.keyboard.type('Z')
  const doc = FILES['tk-dup.md']
  await saved('tk-dup.md', doc.replace('- [ ] edit', '- [ ] editZ'))
  await checkbox('editZ').click()
  await expect(checkbox('editZ')).toBeChecked()
  await saved('tk-dup.md', doc.replace('- [ ] edit', '- [x] editZ'))
})
