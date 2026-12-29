// 表格的行和列（#45，离线，tableActions.ts / useTableTools.ts / TableTools.tsx / main/appMenu.ts）：
// 光标在格子里时表格上面有小工具条（上方 / 下方插入行、左侧 / 右侧插入列、删除行 / 列、对齐），跟着滚动，光标离开、编辑区没有焦点、表格滚出去时收起（动画放完才拿掉）；
// 格子里右键有同样的菜单（键盘能用，Esc 关掉回到原来的光标，表格外面右键照旧没有菜单）；快捷键 ⌘= ⇧⌘F ⇧⌘G ⇧⌘= ⌘- ⇧⌘- ⇧⌘L ⇧⌘C ⇧⌘R（⇧= ⇧- 给的是 + _ 也认）。
// 三种做法保存的文件逐字节对：改了的表格按 Lute 的格式重写（对齐行、格子里的 \|），别的块（Setext 标题、* 列表、紧凑的表格）一个字不变；插入后光标在新的格子里；
// 表头那一行不能删、只剩一列不能删列；⌘Z / ⇧⌘Z 撤销重做。应用菜单换成自己的：没有放大 / 缩小，⌘= ⌘- 之后界面不缩放；编辑菜单还在。
// 表头上「上方插入行」后原来的表头是普通的一行（不打字接着做也对）；HTML 块预览里的表格不管；菜单在焦点到了外面、切到别的窗口时关掉；在表格里打字时工具条不滑。
// 「减少动态效果」时工具条、菜单的过渡时长是 0
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

/** 改了表格也不能动的块：Lute 重写时会变（=== 标题、* 列表、紧凑的表格） */
const HEAD = '标题\n===\n\n* 星号列表\n\n'
const TAIL = '\n|紧凑|表格|\n|-|-|\n|1|2|\n'
/** 第一列左对齐、第二列右对齐；格子里有转义的 |、加粗 */
const T = '| a | b |\n| :-- | --: |\n| x\\|1 | **y** |\n'
const DOC = HEAD + T + TAIL
/** 改过之后这张表格应该存成的样子（其余不变） */
const doc = (table: string): string => HEAD + table + TAIL

const NAMES = ['show', 'scroll', 'one-col', 'two', 'track', 'header-only', 'head-twice', 'head-delrow', 'head-below', 'html', 'menu-focus', 'menu-frame', 'undo']
const ACTIONS = ['bar-above', 'bar-below', 'bar-left', 'bar-right', 'bar-delrow', 'bar-delcol', 'bar-align', 'menu', 'menu-head', 'menu-esc']
const KEYS = ['key-below', 'key-above', 'key-left', 'key-right', 'key-delrow', 'key-delcol', 'key-align', 'key-zoom']
const FILLER = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段。`).join('\n\n')
const FILES: Record<string, string> = Object.fromEntries([...NAMES, ...ACTIONS, ...KEYS].map((n) => [`${n}.md`, DOC]))
FILES['scroll.md'] = `${FILLER}\n\n${T}\n${FILLER}\n\n| c | d |\n| - | - |\n| 1 | 2 |\n\n${FILLER}\n`
FILES['one-col.md'] = 'p\n\n| only |\n| - |\n| v |\n'
FILES['two.md'] = 'p\n\n| a | b |\n| - | - |\n| x | y |\n\nq\n\n| c | d |\n| - | - |\n| 1 | 2 |\n'
FILES['track.md'] = FILES['two.md']
/** 原始 HTML 的表格：Vditor 在 HTML 块的预览里画成真的表格，存的是源码 */
const HTML = 'p\n\n<table><tr><td>h1</td></tr></table>\n\nq\n'
FILES['html.md'] = HTML
FILES['header-only.md'] = HEAD + '| a | b |\n| - | - |\n' + TAIL

const root = makeTempDir('table-rows-columns-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const bar = (): Locator => page.getByRole('toolbar', { name: '表格' })
const tool = (name: string): Locator => bar().getByRole('button', { name, exact: true })
const menu = (): Locator => page.getByRole('menu', { name: '表格' })
const item = (name: string): Locator => menu().getByRole(/对齐|居中/.test(name) ? 'menuitemcheckbox' : 'menuitem', { name })
const zoom = (): Promise<number> => launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
const tip = (): Locator => page.locator('.vditor-tip').filter({ visible: true })

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 光标放到编辑区里第一个含 text 的文字节点、text 后面 */
async function caret(text: string): Promise<void> {
  await editor().evaluate((el, t) => {
    el.focus()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf(t) ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + t.length)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      return
    }
    throw new Error(`找不到 ${t}`)
  }, text)
}

/** 光标所在格子的字；不在格子里时 null */
const caretCellText = (): Promise<string | null> =>
  page.evaluate(() => {
    const n = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).startContainer : null
    const el = n instanceof Element ? n : (n?.parentElement ?? null)
    return el?.closest('td, th')?.textContent ?? null
  })

/** 光标所在格子在表格里是第几行（table.rows 的下标）；不在格子里时 -1 */
const caretRow = (): Promise<number> =>
  page.evaluate(() => {
    const n = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).startContainer : null
    const el = n instanceof Element ? n : (n?.parentElement ?? null)
    return el?.closest('tr')?.rowIndex ?? -1
  })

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

test('应用菜单：没有放大 / 缩小 / 实际大小（⌘= ⌘- 留给表格），编辑菜单的撤销、重做、剪切、拷贝、粘贴、全选都在', async () => {
  const items = await launched.app.evaluate(({ Menu }) => {
    const all: { role: string | null; accelerator: string | null; top: string }[] = []
    const walk = (m: Electron.Menu, top: string): void => {
      for (const i of m.items) {
        all.push({ role: i.role ?? null, accelerator: i.accelerator ?? null, top })
        if (i.submenu) walk(i.submenu, top || i.label)
      }
    }
    walk(Menu.getApplicationMenu()!, '')
    return all
  })
  const roles = items.map((i) => i.role?.toLowerCase())
  for (const r of ['zoomin', 'zoomout', 'resetzoom', 'help']) expect(roles).not.toContain(r)
  for (const a of items.map((i) => i.accelerator ?? '')) expect(a).not.toMatch(/(Plus|=|-)$/)
  const edit = items.filter((i) => i.top === 'Edit').map((i) => `${i.role}:${i.accelerator}`)
  expect(edit).toEqual(
    expect.arrayContaining([
      'undo:CommandOrControl+Z',
      'redo:Shift+CommandOrControl+Z',
      'cut:CommandOrControl+X',
      'copy:CommandOrControl+C',
      'paste:CommandOrControl+V',
      'pasteandmatchstyle:Cmd+Option+Shift+V',
      'selectall:CommandOrControl+A'
    ])
  )
  // 开发时（没打包）还有重新载入、开发者工具，打包版没有；全屏、窗口菜单照旧
  for (const r of ['reload', 'forcereload', 'toggledevtools']) expect(roles.includes(r)).toBe(!process.env.E2E_EXECUTABLE)
  for (const r of ['togglefullscreen', 'minimize']) expect(roles).toContain(r)
})

test('工具条：光标进表格时出现在表格上面，离开表格、编辑区没有焦点时收起（动画放完才拿掉）；对齐按钮按下的是这一列的对齐，表头上「删除行」灰掉', async () => {
  await open('show.md')
  await expect(bar()).toHaveCount(0)
  await caret('x')
  await expect(bar()).toBeVisible()
  // 在表格上沿上面，左边和表格对齐
  const box = await bar().boundingBox()
  const table = await editor().locator('table').first().boundingBox()
  expect(box!.y + box!.height).toBeLessThanOrEqual(table!.y)
  expect(box!.y + box!.height).toBeGreaterThan(table!.y - 12)
  expect(Math.abs(box!.x - table!.x)).toBeLessThanOrEqual(1)
  await expect(tool('左对齐')).toHaveAttribute('aria-pressed', 'true')
  await expect(tool('右对齐')).toHaveAttribute('aria-pressed', 'false')
  await expect(tool('删除行')).not.toHaveAttribute('aria-disabled')
  await expect(tool('上方插入行')).toHaveAttribute('title', '上方插入行（⇧⌘F）')
  await caret('y')
  await expect(tool('右对齐')).toHaveAttribute('aria-pressed', 'true')
  await caret('a')
  await expect(tool('删除行')).toHaveAttribute('aria-disabled', 'true')
  await expect(tool('删除行')).toHaveAttribute('title', /表头这一行不能删除/)
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'test-results/table-tools-bar.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'test-results/table-tools-bar-dark.png' })
  await page.emulateMedia({ colorScheme: 'light' })

  // 光标离开表格：先变成收起的样子（inert、淡出），放完才拿掉
  await caret('星号列表')
  await expect(bar()).toHaveAttribute('inert', '')
  await expect(bar()).toHaveCount(0)
  // 回到表格、再点编辑区外面（提交说明）：收起
  await caret('x')
  await expect(bar()).toBeVisible()
  await page.getByRole('textbox', { name: '提交说明' }).click()
  await expect(bar()).toHaveCount(0)
  await caret('b')
  await expect(bar()).toBeVisible()

  // 只剩一列：「删除列」灰掉，⇧⌘- 给个提示、什么都不删
  await open('one-col.md')
  await caret('v')
  await expect(tool('删除列')).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Meta+Shift+-')
  await expect(tip()).toContainText('只剩一列了')
  // 灰掉的按钮（aria-disabled）点了也只是提示
  await tool('删除列').click({ force: true })
  await expect(editor().locator('table')).toHaveCount(1)
  expect(file('one-col.md')).toBe('p\n\n| only |\n| - |\n| v |\n')
})

test('工具条跟着表格滚动，表格上面滚出去一截时贴在编辑区顶上，整个滚出去时收起；换到另一张表格时滑过去', async () => {
  await open('scroll.md')
  await caret('x')
  const scroller = editor()
  // 表格滚到编辑区中间
  await scroller.evaluate((el) => {
    const t = el.querySelector('table')!
    el.scrollTop += t.getBoundingClientRect().top - el.getBoundingClientRect().top - 200
  })
  await expect(bar()).toBeVisible()
  const gap = async (): Promise<number> => {
    const b = await bar().boundingBox()
    const t = await scroller.locator('table').first().boundingBox()
    return Math.round(t!.y - (b!.y + b!.height))
  }
  // 工具条下沿离表格上沿 6px（出现的动画放完以后）；滚动后还是 6px
  await expect.poll(gap).toBe(6)
  await scroller.evaluate((el) => (el.scrollTop += 60))
  await expect.poll(gap).toBe(6)
  // 表格上沿滚到编辑区外面（还看得见一部分）：贴在编辑区顶上
  await scroller.evaluate((el) => {
    const t = el.querySelector('table')!
    el.scrollTop += t.getBoundingClientRect().top - el.getBoundingClientRect().top + 20
  })
  await expect
    .poll(async () => Math.round((await bar().boundingBox())!.y - (await scroller.boundingBox())!.y))
    .toBe(6)
  // 整个滚出去：收起；滚回来又出来
  await scroller.evaluate((el) => (el.scrollTop += 600))
  await expect(bar()).toHaveCount(0)
  await scroller.evaluate((el) => (el.scrollTop -= 600))
  await expect(bar()).toBeVisible()
  // 换到看得见的另一张表格：滑过去（换表格的那一下加上 top / left 的过渡），停在那张表格上面
  await open('two.md')
  await caret('x')
  await expect(bar()).toBeVisible()
  await expect(bar()).toHaveCSS('transition-property', 'opacity, transform')
  await caret('1')
  await expect(bar()).toHaveCSS('transition-property', /top/)
  await expect
    .poll(async () => Math.round((await scroller.locator('table').nth(1).boundingBox())!.y - ((await bar().boundingBox())!.y + (await bar().boundingBox())!.height)))
    .toBe(6)
})

test('工具条：在表格里打字（Vditor 每次把整张表格换成新的）不算换了表格，位置不带过渡、跟着表格走', async () => {
  await open('track.md')
  await caret('x')
  await expect(bar()).toBeVisible()
  await expect(bar()).toHaveCSS('transition-property', 'opacity, transform')
  await editor().evaluate((el) => ((el.querySelector('table') as unknown as { __old: boolean }).__old = true))
  await page.keyboard.type('k')
  // 打字后表格是新的元素
  await expect.poll(() => editor().evaluate((el) => !!(el.querySelector('table') as unknown as { __old?: boolean }).__old)).toBe(false)
  await page.waitForTimeout(300)
  await expect(bar()).toHaveCSS('transition-property', 'opacity, transform')
  // 换到另一张表格时照样滑过去
  await caret('1')
  await expect(bar()).toHaveCSS('transition-property', /top/)
  await saved('track.md', 'p\n\n| a  | b |\n| -- | - |\n| xk | y |\n\nq\n\n| c | d |\n| - | - |\n| 1 | 2 |\n')
})

test('工具条的每个按钮：保存的文件逐字节对（改了的表格按格式重写、对齐行和 \\| 都对，别的块不动），插入后光标在新的格子里', async () => {
  await open('bar-above.md')
  await caret('x')
  await tool('上方插入行').click()
  expect(await caretCellText()).toBe(' ')
  await page.keyboard.type('n')
  await saved('bar-above.md', doc('| a    |     b |\n| :--- | ----: |\n| n    |       |\n| x\\|1 | **y** |\n'))

  // 表头上「下方插入行」：插在表头下面
  await open('bar-below.md')
  await caret('a')
  await tool('下方插入行').click()
  await page.keyboard.type('n')
  await saved('bar-below.md', doc('| a    |     b |\n| :--- | ----: |\n| n    |       |\n| x\\|1 | **y** |\n'))

  await open('bar-left.md')
  await caret('y')
  await tool('左侧插入列').click()
  await page.keyboard.type('n')
  await saved('bar-left.md', doc('| a    |   |     b |\n| :--- | - | ----: |\n| x\\|1 | n | **y** |\n'))

  await open('bar-right.md')
  await caret('a')
  await tool('右侧插入列').click()
  await page.keyboard.type('n')
  await saved('bar-right.md', doc('| a    | n |     b |\n| :--- | - | ----: |\n| x\\|1 |   | **y** |\n'))

  // 删除行：光标到上一行的同一列
  await open('bar-delrow.md')
  await caret('y')
  await tool('删除行').click()
  expect(await caretCellText()).toBe('b')
  await saved('bar-delrow.md', doc('| a | b |\n| :- | -: |\n'))

  // 删除列：光标到左边一列的同一行
  await open('bar-delcol.md')
  await caret('y')
  await tool('删除列').click()
  expect(await caretCellText()).toBe('x\\|1')
  await saved('bar-delcol.md', doc('| a    |\n| :--- |\n| x\\|1 |\n'))

  // 对齐：第一列改成居中；第二列已经是右对齐，再点「右对齐」去掉对齐（---）；光标在加粗里也改对的那一列
  await open('bar-align.md')
  await caret('x')
  await tool('居中').click()
  await expect(tool('居中')).toHaveAttribute('aria-pressed', 'true')
  await caret('y')
  await tool('右对齐').click()
  await expect(tool('右对齐')).toHaveAttribute('aria-pressed', 'false')
  await saved('bar-align.md', doc('|  a  | b     |\n| :--: | ----- |\n| x\\|1 | **y** |\n'))
})

test('只有表头的表格：在表头上「上方插入行」，原来的表头变成第一行（Vditor 自己做会报错、把表格存坏）', async () => {
  await open('header-only.md')
  await caret('a')
  await tool('上方插入行').click()
  await page.keyboard.type('h')
  await saved('header-only.md', doc('| h |   |\n| - | - |\n| a | b |\n'))
})

test('表头上「上方插入行」之后、不打字接着做：原来的表头（有对齐、短的格子）变成普通的一行，上方插入行 / 删除行 / 下方插入行都对、存的字节对', async () => {
  /** 光标在表头 a 里「上方插入行」：原来的表头挪进表身，里面不能留着表头的格子（th） */
  const headAbove = async (name: string): Promise<void> => {
    await open(name)
    await caret('a')
    await expect(editor().locator('th[align="left"]').first()).toHaveAttribute('data-short', '')
    await tool('上方插入行').click()
    expect(await caretRow()).toBe(0)
    await expect(editor().locator('table').first().locator('thead')).toHaveCount(1)
    await expect(editor().locator('table').first().locator('tbody th')).toHaveCount(0)
    await expect(editor().locator('table').first().locator('tbody td[align="left"]').first()).toHaveText('a')
    // 光标回到原来的表头那一行（不打字）
    await caret('a')
    expect(await caretRow()).toBe(1)
  }
  await headAbove('head-twice.md')
  await expect(tool('删除行')).not.toHaveAttribute('aria-disabled')
  await tool('上方插入行').click()
  expect(await caretRow()).toBe(1)
  expect(await caretCellText()).toBe(' ')
  await expect(editor().locator('table').first().locator('thead')).toHaveCount(1)
  await expect(editor().locator('table').first().locator('tbody th')).toHaveCount(0)
  await saved('head-twice.md', doc('|      |       |\n| :--- | ----: |\n|      |       |\n| a    |     b |\n| x\\|1 | **y** |\n'))

  await headAbove('head-delrow.md')
  await tool('删除行').click()
  await expect(tip()).toHaveCount(0)
  expect(await caretRow()).toBe(0)
  await saved('head-delrow.md', doc('|      |       |\n| :--- | ----: |\n| x\\|1 | **y** |\n'))

  await headAbove('head-below.md')
  await tool('下方插入行').click()
  expect(await caretRow()).toBe(2)
  expect(await caretCellText()).toBe(' ')
  await expect(editor().locator('table').first().locator('tbody')).toHaveCount(1)
  await saved('head-below.md', doc('|      |       |\n| :--- | ----: |\n| a    |     b |\n|      |       |\n| x\\|1 | **y** |\n'))
})

test('HTML 块里的表格（预览）：右键没有菜单、光标在里面时没有工具条、快捷键不改它（存的是 HTML 源码）', async () => {
  await open('html.md')
  const cell = editor().locator('.vditor-ir__preview td')
  await expect(cell).toHaveText('h1')
  // 右键：光标落进预览的格子里（左键点的时候 Vditor 会挪到源码里），没有菜单、没有工具条
  await cell.click({ button: 'right' })
  await page.waitForTimeout(300)
  await expect(menu()).toHaveCount(0)
  await expect(bar()).toHaveCount(0)
  expect(await page.evaluate(() => !!getSelection()?.getRangeAt(0).startContainer.parentElement?.closest('.vditor-ir__preview td'))).toBe(true)
  // 快捷键：什么都不做（Vditor 自己会往预览里加一行，存不进去）
  for (const key of ['Meta+=', 'Meta+Shift+F', 'Meta+Shift+G', 'Meta+Shift+Equal', 'Meta+Shift+C']) await page.keyboard.press(key)
  await page.waitForTimeout(300)
  await expect(cell).toHaveCount(1)
  await expect(editor().locator('.vditor-ir__preview td[align]')).toHaveCount(0)
  await expect(bar()).toHaveCount(0)
  expect(await zoom()).toBe(1)
  await page.keyboard.press('Meta+S')
  await page.waitForTimeout(300)
  expect(file('html.md')).toBe(HTML)
})

test('右键菜单开着时焦点挪到了别处（⌘J 打开终端之类，没有点鼠标）：关掉，焦点留在那里', async () => {
  await open('menu-focus.md')
  // 刚打开时编辑区还会滚一下（滚动编辑区会关掉菜单）
  await page.waitForTimeout(300)
  await editor().locator('td').first().click({ button: 'right' })
  await expect(item('上方插入行')).toBeFocused()
  const commit = page.getByRole('textbox', { name: '提交说明' })
  await commit.focus()
  await expect(menu()).toHaveCount(0)
  await expect(commit).toBeFocused()
  expect(file('menu-focus.md')).toBe(DOC)
})

test('右键菜单开着时切到别的窗口：关掉、回到编辑区；焦点只是到了同一个窗口里的 iframe（另一栏的 PDF 预览之类）：关掉，焦点留在 iframe 里，不拉回编辑区', async () => {
  await open('menu-frame.md')
  await page.evaluate(() => {
    const f = document.createElement('iframe')
    f.title = 'frame-test'
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:80px;height:40px'
    document.body.append(f)
    f.contentDocument!.body.innerHTML = '<input>'
  })
  await page.waitForTimeout(300)
  try {
    // 切到别的窗口（测试里窗口是隐藏的：假装 document 没有焦点、窗口收到 blur）：关掉，焦点回到编辑区，光标还在右键的那一格
    await editor().locator('td').first().click({ button: 'right' })
    await expect(item('上方插入行')).toBeFocused()
    await page.evaluate(() => {
      document.hasFocus = () => false
      window.dispatchEvent(new Event('blur'))
      delete (document as { hasFocus?: unknown }).hasFocus
    })
    await expect(menu()).toHaveCount(0)
    await expect(editor()).toBeFocused()
    expect(await caretCellText()).toBe('x\\|1')

    await editor().locator('td').first().click({ button: 'right' })
    await expect(item('上方插入行')).toBeFocused()
    await page.evaluate(() => {
      const f = document.querySelector<HTMLIFrameElement>('iframe[title="frame-test"]')!
      f.contentWindow!.focus()
      f.contentDocument!.querySelector('input')!.focus()
    })
    await expect(menu()).toHaveCount(0)
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => document.activeElement?.getAttribute('title'))).toBe('frame-test')
  } finally {
    await page.evaluate(() => document.querySelector('iframe[title="frame-test"]')?.remove())
  }
})

test('右键菜单：只在表格的格子里有，键盘能用（↑↓、Enter），和工具条一样做；Esc 关掉、光标回到右键的地方；表头上的「删除行」灰掉、给提示', async () => {
  await open('menu.md')
  // 表格外面右键：没有菜单（和以前一样）
  await editor().getByText('星号列表').click({ button: 'right' })
  await page.waitForTimeout(300)
  await expect(menu()).toHaveCount(0)

  await editor().locator('td').nth(1).click({ button: 'right' })
  await expect(menu()).toBeVisible()
  await expect(menu().getByRole('menuitem')).toHaveCount(6)
  await expect(menu().getByRole('menuitemcheckbox')).toHaveCount(3)
  await expect(item('右对齐')).toHaveAttribute('aria-checked', 'true')
  await expect(item('上方插入行')).toBeFocused()
  await expect(item('下方插入行')).toContainText('⌘=')
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/table-tools-menu.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/table-tools-menu-dark.png' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(item('右侧插入列')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu()).toHaveCount(0)
  await page.keyboard.type('m')
  await saved('menu.md', doc('| a    |     b |   |\n| :--- | ----: | - |\n| x\\|1 | **y** | m |\n'))

  // 表头上：「删除行」灰掉，选了给提示、什么都不删
  await open('menu-head.md')
  await editor().locator('th').first().click({ button: 'right' })
  await expect(item('删除行')).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('End')
  await expect(item('右对齐')).toBeFocused()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp')
  await expect(item('删除行')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(tip()).toContainText('表头这一行不能删除')
  await expect(menu()).toHaveCount(0)
  await expect(editor().locator('table').first().locator('tr')).toHaveCount(2)
  // 点菜单外面：关掉
  await editor().locator('td').first().click({ button: 'right' })
  await expect(menu()).toBeVisible()
  await editor().getByText('星号列表').click()
  await expect(menu()).toHaveCount(0)
  expect(file('menu-head.md')).toBe(DOC)

  // Esc：关掉，焦点回到编辑区、光标还在右键的那一格里，接着打的字在那一格
  // （键盘打开的右键菜单、光标已经在这一格里：不挪光标。用合成的 contextmenu，鼠标右键按下时会先把光标挪到点的地方）
  await open('menu-esc.md')
  await caret('x')
  const td = await editor().locator('td').first().boundingBox()
  await editor()
    .locator('td')
    .first()
    .dispatchEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: td!.x + 4, clientY: td!.y + 4 })
  await expect(menu()).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(menu()).toHaveCount(0)
  await expect(editor()).toBeFocused()
  expect(await caretCellText()).toBe('x\\|1')
  await page.keyboard.type('Z')
  await saved('menu-esc.md', doc('| a     |     b |\n| :---- | ----: |\n| xZ\\|1 | **y** |\n'))
})

test('快捷键：⌘= ⇧⌘F ⇧⌘G ⇧⌘=（+ 也认）⌘- ⇧⌘-（_ 也认）⇧⌘L ⇧⌘C ⇧⌘R，和工具条一样存；界面不缩放', async () => {
  await open('key-below.md')
  await caret('x')
  await page.keyboard.press('Meta+=')
  await page.keyboard.type('n')
  await saved('key-below.md', doc('| a    |     b |\n| :--- | ----: |\n| x\\|1 | **y** |\n| n    |       |\n'))

  await open('key-above.md')
  await caret('x')
  await page.keyboard.press('Meta+Shift+F')
  await page.keyboard.type('n')
  await saved('key-above.md', doc('| a    |     b |\n| :--- | ----: |\n| n    |       |\n| x\\|1 | **y** |\n'))

  await open('key-left.md')
  await caret('y')
  await page.keyboard.press('Meta+Shift+G')
  await page.keyboard.type('n')
  await saved('key-left.md', doc('| a    |   |     b |\n| :--- | - | ----: |\n| x\\|1 | n | **y** |\n'))

  // ⇧= 给的是 +（按键的 code 是 Equal）
  await open('key-right.md')
  await caret('a')
  await page.keyboard.press('Meta+Shift+Equal')
  await page.keyboard.type('n')
  await saved('key-right.md', doc('| a    | n |     b |\n| :--- | - | ----: |\n| x\\|1 |   | **y** |\n'))

  await open('key-delrow.md')
  await caret('y')
  await page.keyboard.press('Meta+-')
  await saved('key-delrow.md', doc('| a | b |\n| :- | -: |\n'))
  // 表头上 ⌘-：给个提示，不删
  await caret('a')
  await page.keyboard.press('Meta+-')
  await expect(tip()).toContainText('表头这一行不能删除')
  await expect(editor().locator('table').first().locator('tr')).toHaveCount(1)

  // ⇧- 给的是 _
  await open('key-delcol.md')
  await caret('y')
  await page.keyboard.press('Meta+Shift+Minus')
  await saved('key-delcol.md', doc('| a    |\n| :--- |\n| x\\|1 |\n'))

  await open('key-align.md')
  await caret('x')
  await page.keyboard.press('Meta+Shift+C')
  await caret('y')
  await page.keyboard.press('Meta+Shift+L')
  await saved('key-align.md', doc('|  a  | b     |\n| :--: | :---- |\n| x\\|1 | **y** |\n'))
  await page.keyboard.press('Meta+Shift+R')
  await page.keyboard.press('Meta+Shift+R')
  await saved('key-align.md', doc('|  a  | b     |\n| :--: | ----- |\n| x\\|1 | **y** |\n'))
  expect(await zoom()).toBe(1)

  // 表格外面：⌘= ⌘- ⇧⌘= ⇧⌘- 什么都不做，界面不放大缩小
  await open('key-zoom.md')
  await caret('星号列表')
  for (const key of ['Meta+=', 'Meta+-', 'Meta+Shift+=', 'Meta+Shift+-', 'Meta+Shift+Equal', 'Meta+Shift+Minus']) await page.keyboard.press(key)
  await page.waitForTimeout(300)
  expect(await zoom()).toBe(1)
  await page.keyboard.press('Meta+S')
  await page.waitForTimeout(300)
  expect(file('key-zoom.md')).toBe(DOC)
})

test('撤销 / 重做：工具条插入一行后马上 ⌘Z 回到原来的字节，⇧⌘Z 又回来', async () => {
  await open('undo.md')
  await caret('x')
  await tool('下方插入行').click()
  await saved('undo.md', doc('| a    |     b |\n| :--- | ----: |\n| x\\|1 | **y** |\n|      |       |\n'))
  await page.keyboard.press('Meta+Z')
  await saved('undo.md', DOC)
  await page.keyboard.press('Meta+Shift+Z')
  await saved('undo.md', doc('| a    |     b |\n| :--- | ----: |\n| x\\|1 | **y** |\n|      |       |\n'))
})

test('减少动态效果：工具条、右键菜单出现和收起的过渡时长都是 0；平时有过渡', async () => {
  await open('show.md')
  const durations = (l: Locator): Promise<string[]> =>
    l.evaluate((el) => {
      const s = getComputedStyle(el)
      return [s.transitionDuration, s.animationDuration]
    })
  await caret('x')
  await expect(bar()).toBeVisible()
  expect((await durations(bar()))[0]).not.toMatch(/^0s(, 0s)*$/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await caret('星号列表')
    // 收起时直接拿掉（不等动画）
    await expect(bar()).toHaveCount(0)
    await caret('x')
    await expect(bar()).toBeVisible()
    expect((await durations(bar()))[0]).toMatch(/^0s(, 0s)*$/)
    await expect(tool('左对齐')).toHaveCSS('transition-duration', /^0s(, 0s)*$/)
    await editor().locator('td').first().click({ button: 'right' })
    await expect(menu()).toBeVisible()
    const [t, a] = await durations(menu())
    expect(t).toMatch(/^0s(, 0s)*$/)
    expect(a).toBe('0s')
    await page.keyboard.press('Escape')
    await expect(menu()).toHaveCount(0)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})
