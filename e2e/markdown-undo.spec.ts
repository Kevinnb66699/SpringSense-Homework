// Markdown 编辑器的撤销（离线，markdownUndo.ts）：Vditor 停顿 800ms 才记一步，打开后也要 800ms 才记下打开时的样子。
// 刚打完字（还不到 800ms）就 ⌘Z：只撤掉刚打的这一段，前面的字还在，⇧⌘Z 还回来（以前两段一起没了，刚打的再也回不来）；
// 撤销后打了字马上 ⇧⌘Z：打的字不丢；打开后马上打字、粘贴、点工具条：⌘Z 回到打开时的样子（以前撤不回去）；
// ⇧↵（接着打了字的、什么都没打的）、粘贴、工具条（列表、公式、标题）、全部替换、行首 $$ 变成公式块之后马上 ⌘Z 撤回这一步、⇧⌘Z 重做；离开作业再回来（标签记着）打开的文件一样；
// 全部替换后打了字马上在查找框里 ⌘Z：⇧⌘Z（查找框里的、编辑区里的）重做回来光标在刚打的字后面（以前在所有段落外面，接着打的字到了最前面）；
// 打开后第一次按键记光标时不改编辑区（以前停够了再在表格格子里 ⇧↵，换行没了）。
// 一步有多大不变：停顿够了的每一段各是一步。每一项都看编辑区里的字和保存后的文件
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const FILES = {
  'quick-100.md': 'start\n',
  'quick-500.md': 'start\n',
  'redo-typed.md': 'start\n',
  'first.md': 'start\n',
  'first-quick.md': 'start\n',
  'first-paste.md': 'start\n',
  'first-list.md': 'start\n',
  'bursts.md': 'start\n',
  'break.md': 'start\n',
  'break-bare.md': 'start\n',
  'paste.md': 'start\n',
  'list.md': 'start\n',
  'math.md': 'start\n',
  'heading.md': 'start\n',
  'replace.md': 'foo one\n\nfoo two\n',
  'replace-typed.md': 'foo one\n\nfoo two\n',
  'replace-redo.md': 'foo one\n\nfoo two\n',
  'dollars.md': 'aaa\n',
  'tabs.md': 'start\n',
  'table.md': '| a | b |\n| - | - |\n| x | y |\n'
}

const root = makeTempDir('markdown-undo-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const toolbar = (): Locator => page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
const mathBlocks = (): Locator => editor().locator('[data-type="math-block"].vditor-ir__node')
const pendingDollars = (): Locator => editor().locator('[data-math-pending]')
/** 编辑区里的字（去掉 Vditor 的零宽空格），段落之间、换行处都是一个换行 */
const text = (): Promise<string> => editor().evaluate((el) => (el as HTMLElement).innerText.replace(/​/g, '').replace(/\n+/g, '\n').trim())
/** 和打字的人一样快：每个字隔 30ms */
const type = (s: string): Promise<void> => page.keyboard.type(s, { delay: 30 })
/** 停够 Vditor 记一步要的 800ms */
const settle = (): Promise<void> => page.waitForTimeout(1500)

/** 在文件树里打开 assignment-01/name，等编辑器出来（不等 Vditor 记下打开时的样子） */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 光标放到编辑区里最后一个字后面 */
async function caretEnd(): Promise<void> {
  await editor().evaluate((el) => {
    ;(el as HTMLElement).focus()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let last: Text | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.trim()) last = n as Text
    if (!last) throw new Error('编辑区里没有字')
    const range = document.createRange()
    range.setStart(last, last.data.replace(/\n+$/, '').length)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
  })
}

/** 光标放到含 t 的字第 offset 个字前；length：再往后选中这么多字 */
async function caret(t: string, offset: number, length = 0): Promise<void> {
  await editor().evaluate(
    (el, [s, o, len]) => {
      ;(el as HTMLElement).focus()
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(s as string) ?? -1
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(n, i + (o as number))
        range.setEnd(n, i + (o as number) + (len as number))
        getSelection()?.removeAllRanges()
        getSelection()?.addRange(range)
        return
      }
      throw new Error(`找不到 ${s}`)
    },
    [t, offset, length] as const
  )
}

/** 粘贴纯文本（和 ⌘V 一样经过 Vditor 的粘贴） */
async function paste(s: string): Promise<void> {
  await editor().evaluate((el, value) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', value)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, s)
}

const undo = (): Promise<void> => page.keyboard.press('Meta+Z')
const redo = (): Promise<void> => page.keyboard.press('Shift+Meta+Z')

/** 编辑区里的字变成 expected（一直是它：等一会儿 Vditor 那次计时到了也不变） */
async function shows(expected: string, stay = 0): Promise<void> {
  await expect.poll(text).toBe(expected)
  if (!stay) return
  await page.waitForTimeout(stay)
  expect(await text()).toBe(expected)
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

/** 打开查找栏，把 foo 全部替换成 bar（文件里有两处），返回查找栏 */
async function replaceAll(): Promise<Locator> {
  await page.keyboard.press('Meta+Alt+F')
  const bar = page.getByRole('search', { name: '查找和替换' })
  await bar.getByRole('textbox', { name: '查找' }).fill('foo')
  await bar.getByRole('textbox', { name: '替换为' }).fill('bar')
  await expect(bar.getByRole('status')).toHaveText('1/2')
  await bar.getByRole('button', { name: '全部替换' }).click()
  await expect(bar.getByRole('status')).toHaveText('已替换 2 处')
  await shows('bar one\nbar two')
  return bar
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 撤销\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries(Object.entries(FILES).map(([name, t]) => [`assignment-01/${name}`, t])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

for (const wait of [100, 500])
  test(`刚打完字 ${wait}ms 就 ⌘Z：只撤掉刚打的这一段，前面停够了的那段还在；⇧⌘Z 还回来，再撤、再重做每段各一步`, async () => {
    const name = `quick-${wait}.md`
    await open(name)
    await settle()
    await caretEnd()
    await type(' AAA')
    await settle()
    await type(' BBB')
    await page.waitForTimeout(wait)
    await undo()
    // 以前：两段一起没了（start），⇧⌘Z 只回来 AAA
    await shows('start AAA', 1500)
    await redo()
    await shows('start AAA BBB')
    await redo()
    await shows('start AAA BBB')
    await undo()
    await shows('start AAA')
    await undo()
    await shows('start')
    await undo()
    await shows('start')
    await redo()
    await shows('start AAA')
    await redo()
    await shows('start AAA BBB')
    await saved(name, 'start AAA BBB\n')
  })

test('撤销后又打了字、马上 ⇧⌘Z：打的字不丢（没有能重做的了），⌘Z 只撤掉它', async () => {
  await open('redo-typed.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await type(' BBB')
  await settle()
  await undo()
  await shows('start AAA')
  await type(' CCC')
  await page.waitForTimeout(100)
  await redo()
  // 以前：⇧⌘Z 把 BBB 放回来，刚打的 CCC 没了
  await shows('start AAA CCC', 1500)
  await undo()
  await shows('start AAA')
  await redo()
  await shows('start AAA CCC')
  await saved('redo-typed.md', 'start AAA CCC\n')
})

test('打开后马上打字（不到 800ms）、停够了再 ⌘Z：回到打开时的样子，⇧⌘Z 还回来', async () => {
  await open('first.md')
  await caretEnd()
  await type(' fast')
  await settle()
  await undo()
  // 以前：撤不回去（记下的「打开时」已经有 fast）
  await shows('start')
  await undo()
  await shows('start')
  await redo()
  await shows('start fast')
  // 撤回打开时的样子后光标还在编辑区里，接着打的字在原来的地方
  await undo()
  await shows('start')
  await type('!')
  await shows('start!')
  await saved('first.md', 'start!\n')
})

test('打开后马上打字、马上 ⌘Z：回到打开时的样子，⇧⌘Z 还回来', async () => {
  await open('first-quick.md')
  await caretEnd()
  await type(' fast')
  await page.waitForTimeout(100)
  await undo()
  await shows('start', 1500)
  await redo()
  await shows('start fast')
  await saved('first-quick.md', 'start fast\n')
})

test('打开后马上粘贴、点工具条（不到 800ms）：⌘Z 一样回到打开时的样子，⇧⌘Z 重做', async () => {
  await open('first-paste.md')
  await caretEnd()
  await paste('XYZ')
  await shows('startXYZ')
  await settle()
  await undo()
  await shows('start')
  await redo()
  await shows('startXYZ')
  await saved('first-paste.md', 'startXYZ\n')

  await open('first-list.md')
  await caretEnd()
  await toolbar().getByRole('button', { name: '列表' }).click()
  await page.getByRole('menu', { name: '列表' }).getByRole('menuitem', { name: '无序列表' }).click()
  await expect(editor().locator('li')).toHaveText('start')
  await settle()
  await undo()
  await expect(editor().locator('li')).toHaveCount(0)
  await shows('start')
  await redo()
  await expect(editor().locator('li')).toHaveText('start')
  await saved('first-list.md', '* start\n')
})

test('停够了的几段各是一步（一步有多大不变）：一段一段撤回去、重做回来', async () => {
  await open('bursts.md')
  await caretEnd()
  await type(' one')
  await settle()
  await type(' two')
  await settle()
  await type(' three')
  await settle()
  await undo()
  await shows('start one two')
  await undo()
  await shows('start one')
  await undo()
  await shows('start')
  await redo()
  await redo()
  await shows('start one two')
  await saved('bursts.md', 'start one two\n')
})

test('⇧↵ 换行接着打字、马上 ⌘Z：撤回这一步（换行和字），前面的字还在；⇧⌘Z 重做', async () => {
  await open('break.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await page.keyboard.press('Shift+Enter')
  await type('x')
  await page.waitForTimeout(100)
  await undo()
  await shows('start AAA', 1500)
  await expect(editor().locator('p br')).toHaveCount(0)
  await redo()
  await shows('start AAA\nx')
  await saved('break.md', 'start AAA  \nx\n')
})

test('⇧↵ 换行后什么都没打、马上 ⌘Z：撤回换行，前面的字还在；⇧⌘Z 重做回到新的一行，接着打的字在那一行', async () => {
  await open('break-bare.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  const p = editor().locator('p').first()
  const one = await p.evaluate((el) => el.getBoundingClientRect().height)
  await page.keyboard.press('Shift+Enter')
  await expect(p.locator('br')).not.toHaveCount(0)
  await page.waitForTimeout(100)
  await undo()
  await shows('start AAA', 1500)
  await expect(editor().locator('p br')).toHaveCount(0)
  await redo()
  // 新的一行又显示出来了（占位的 <br> 也回来了）；还没打字：不存多余的东西
  await expect.poll(() => p.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(one * 1.5)
  await saved('break-bare.md', 'start AAA\n')
  await type('y')
  await shows('start AAA\ny')
  await expect(editor().locator('p')).toHaveCount(1)
  await saved('break-bare.md', 'start AAA  \ny\n')
})

test('粘贴后马上 ⌘Z：只撤掉粘贴的，前面打的字还在；⇧⌘Z 重做', async () => {
  await open('paste.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await paste('XYZ')
  await shows('start AAAXYZ')
  await page.waitForTimeout(100)
  await undo()
  await shows('start AAA', 1500)
  await redo()
  await shows('start AAAXYZ')
  await saved('paste.md', 'start AAAXYZ\n')
})

test('工具条变成列表后马上 ⌘Z：变回段落，前面打的字还在；⇧⌘Z 重做', async () => {
  await open('list.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await toolbar().getByRole('button', { name: '列表' }).click()
  await page.getByRole('menu', { name: '列表' }).getByRole('menuitem', { name: '无序列表' }).click()
  await expect(editor().locator('li')).toHaveText('start AAA')
  await undo()
  await expect(editor().locator('li')).toHaveCount(0)
  await shows('start AAA', 1500)
  await redo()
  await expect(editor().locator('li')).toHaveText('start AAA')
  await saved('list.md', '* start AAA\n')
})

test('工具条插入公式块后马上 ⌘Z：公式块没了，前面打的字还在；⇧⌘Z 重做', async () => {
  await open('math.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await toolbar().getByRole('button', { name: '公式' }).click()
  await expect(mathBlocks()).toHaveCount(1)
  await page.waitForTimeout(100)
  await undo()
  await expect(mathBlocks()).toHaveCount(0)
  await shows('start AAA', 1500)
  await redo()
  await expect(mathBlocks()).toHaveCount(1)
  await caret('AAA', 3)
  // 和不撤销、不重做时存的一样（空的公式块）
  await saved('math.md', 'start AAA\n\n$$\n\n\n$$\n')
})

test('工具条变成二级标题后马上 ⌘Z：变回段落，前面打的字还在；⇧⌘Z 重做', async () => {
  await open('heading.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await toolbar().getByRole('button', { name: '标题' }).click()
  await page.getByRole('menu', { name: '标题' }).getByRole('menuitem', { name: '二级标题' }).click()
  await expect(editor().locator('h2')).toHaveText('## start AAA')
  await page.waitForTimeout(100)
  await undo()
  await expect(editor().locator('h2')).toHaveCount(0)
  await shows('start AAA', 1500)
  await redo()
  await expect(editor().locator('h2')).toHaveText('## start AAA')
  await saved('heading.md', '## start AAA\n')
})

test('全部替换后马上 ⌘Z：一步撤回全部替换，前面打的字还在；⇧⌘Z 重做', async () => {
  await open('replace.md')
  await settle()
  await caretEnd()
  await type(' AAA')
  await settle()
  await page.keyboard.press('Meta+Alt+F')
  const bar = page.getByRole('search', { name: '查找和替换' })
  await bar.getByRole('textbox', { name: '查找' }).fill('foo')
  await bar.getByRole('textbox', { name: '替换为' }).fill('bar')
  await expect(bar.getByRole('status')).toHaveText('1/2')
  await bar.getByRole('button', { name: '全部替换' }).click()
  await expect(bar.getByRole('status')).toHaveText('已替换 2 处')
  await shows('bar one\nbar two AAA')
  await caretEnd()
  await undo()
  await shows('foo one\nfoo two AAA', 1500)
  await redo()
  await shows('bar one\nbar two AAA')
  await saved('replace.md', 'bar one\n\nbar two AAA\n')
})

test('全部替换后在编辑区打字、马上回到查找框 ⌘Z：只撤掉刚打的字；⇧⌘Z 还回来、光标在它后面，Esc 后接着打的字跟在后面', async () => {
  await open('replace-typed.md')
  await settle()
  await caretEnd()
  const bar = await replaceAll()
  await caretEnd()
  await type(' X')
  await bar.getByRole('textbox', { name: '查找' }).click()
  await undo()
  await shows('bar one\nbar two', 1500)
  await redo()
  await shows('bar one\nbar two X')
  await page.keyboard.press('Escape')
  await expect(editor()).toBeFocused()
  await type('!')
  // 以前：! 打在了最前面（!bar one）
  await shows('bar one\nbar two X!')
  await saved('replace-typed.md', 'bar one\n\nbar two X!\n')
})

test('全部替换后打字、马上在查找框 ⌘Z 撤掉，回到编辑区 ⇧⌘Z：字回来、光标在它后面，接着打的字跟在后面', async () => {
  await open('replace-redo.md')
  await settle()
  await caretEnd()
  const bar = await replaceAll()
  await caretEnd()
  await type(' X')
  await bar.getByRole('textbox', { name: '查找' }).click()
  await undo()
  await shows('bar one\nbar two', 1500)
  await page.keyboard.press('Escape')
  await expect(editor()).toBeFocused()
  await redo()
  await shows('bar one\nbar two X')
  await type('Q')
  // 以前：重做回来光标在所有段落外面（编辑区本身的开头），Q 打在了最前面（Qbar one）
  await shows('bar one\nbar two XQ')
  await saved('replace-redo.md', 'bar one\n\nbar two XQ\n')
})

test('行首 $$ 没接着打字、光标离开变成空公式块后马上 ⌘Z：回到打 $$ 之前；⇧⌘Z 回到空公式块', async () => {
  await open('dollars.md')
  await settle()
  await caretEnd()
  await page.keyboard.press('Enter')
  await page.keyboard.type('$$')
  await expect(pendingDollars()).toHaveText('$$')
  await caret('aaa', 3)
  await expect(mathBlocks()).toHaveCount(1)
  await undo()
  await expect(mathBlocks()).toHaveCount(0)
  await expect(pendingDollars()).toHaveCount(0)
  await shows('aaa', 1500)
  await redo()
  await expect(mathBlocks()).toHaveCount(1)
  await caret('aaa', 3)
  await saved('dollars.md', 'aaa\n\n$$\n\n\n$$\n')
})

test('离开作业再回来（标签记着，重新打开）后马上打字、马上 ⌘Z：回到打开时的样子；⇧⌘Z 重做', async () => {
  await open('tabs.md')
  await page.getByRole('button', { name: '返回看板' }).click()
  await expect(page.getByRole('tab', { name: 'tabs.md', exact: true })).toHaveCount(0)
  await page.locator('article').filter({ hasText: 'assignment-01' }).first().click()
  await expect(page.getByRole('tab', { name: 'tabs.md', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toHaveText('start')
  await caretEnd()
  await type(' fast')
  await page.waitForTimeout(100)
  await undo()
  await shows('start', 1500)
  await redo()
  await shows('start fast')
  await saved('tabs.md', 'start fast\n')
})

test('打开后停够了、第一次按键是表格格子里的 ⇧↵：换行还在（记光标时不拆开文字节点），⌘Z 撤回、⇧⌘Z 重做', async () => {
  await open('table.md')
  await settle()
  await caret('x', 1)
  await page.keyboard.press('Shift+Enter')
  await type('W')
  await expect(editor().locator('td').first().locator('br')).not.toHaveCount(0)
  await page.waitForTimeout(100)
  await undo()
  await expect(editor().locator('td').first()).toHaveText('x')
  await redo()
  await expect(editor().locator('td').first()).toHaveText('xW')
  // 以前存成 | xW |
  await saved('table.md', '| a        | b |\n| -------- | - |\n| x<br />W | y |\n')
})
