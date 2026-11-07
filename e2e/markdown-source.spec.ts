// 「源码 + 预览」模式（离线，#29）：工具条最右边换成「源码 + 预览」后，左边是 Markdown 原文（CodeMirror），右边是实时预览。
// 保存的和原文逐字节一样（错位的表格、中文文件名的链接、两种硬换行、嵌套列表的缩进、\r\n 都不变），只多了打的字；预览跟着变；
// ⇧↵ 是行末两个空格再换行；⌘F 是代码编辑器的查找面板；工具条往原文里插记号；粘贴的图片存到 assets/；两边按块一起滚；
// 「预览」收起 / 展开、拖动条调宽度；模式和宽度记在本机（重新加载后还是）；有没保存的修改时换模式，内容、未保存、读到哪都还在；
// 编辑区窄时预览放到原文下面；作业说明照旧先是只读预览；系统设置了「减少动态效果」时切换、收起没有过渡
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const DOC = `---
title: 作业 3
---

# 第三次作业

说明段落，第一行
第二行（两个空格的硬换行）\\
第三行（反斜杠）

| 题号 | 答案 |   分数 |
|---|:--|--:|
| 1 | $x^2$ | 5 |
| 2 | [链式法则](链式法则.md) | 10 |

参考：[链式法则](链式法则.md)、[导数](../笔记/导数.md)

- 第一层
    - 第二层（四个空格缩进）
* 星号的列表项

- [x] 做完的任务
- [ ] 没做完的任务

$$E = mc^2$$

最后一段。
`
const CRLF = DOC.replace(/\n/g, '\r\n')
/** 很长的笔记：段落中间夹着标题和公式 */
const LONG =
  '# 很长的笔记\n\n' +
  Array.from({ length: 160 }, (_, i) => {
    const p = `第 ${i + 1} 段：这是一段用来把编辑器撑满的文字，长一点，窄的时候会折成两行。`
    if (i % 20 === 5) return `## 第 ${i + 1} 节\n\n${p}`
    return i % 30 === 12 ? `$$\n\\int_0^${i} x^2 \\, dx\n$$\n\n${p}` : p
  }).join('\n\n') +
  '\n'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
const FILES: Record<string, string> = {
  'answer.md': DOC,
  'crlf.md': CRLF,
  'tools.md': '# 工具\n\n重点内容\n',
  'long.md': LONG,
  'switch.md': LONG
}

/** CodeMirror 的 EditorView：测试里从 .cm-content 上取（el.cmTile.root.view） */
interface CmView {
  state: { doc: { toString(): string; lineAt(p: number): { from: number; text: string } } }
  dispatch(spec: unknown): void
  focus(): void
  lineBlockAt(p: number): { top: number }
  lineBlockAtHeight(h: number): { from: number }
  documentTop: number
}
type CmContent = Element & { cmTile: { root: { view: CmView } } }

const root = makeTempDir('markdown-source-')
let launched: LaunchedApp
let page: Page
let course: Course
let errors: string[] = []

const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const toolbar = (): Locator => page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
const modeButton = (name: '即时渲染' | '源码 + 预览'): Locator => toolbar().getByRole('button', { name, exact: true })
const source = (): Locator => page.locator('.cm-content').filter({ visible: true }).first()
const sourceScroller = (): Locator => page.locator('.cm-scroller').filter({ visible: true }).first()
const preview = (): Locator => page.getByRole('region', { name: '预览' })
/** 源码 + 预览：放原文和预览的那一层（左右 / 上下排） */
const split = (): Locator => page.getByRole('region', { name: '编辑区' }).locator('[class*="_split_"]').filter({ visible: true })
const sourcePane = (): Locator => split().locator(':scope > [class*="_source_"]')
const vditor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const tab = (name: string): Locator => page.getByRole('tablist', { name: '打开的文件' }).getByRole('tab', { name, exact: true })
const dirtyDot = (name: string): Locator => page.locator(`[data-tab-path="assignment-01/${name}"]`).getByRole('img', { name: '未保存' })

async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
}

/** 切到某个模式（按钮在工具条最右边），等换好的编辑器出来 */
async function mode(name: '即时渲染' | '源码 + 预览'): Promise<void> {
  await modeButton(name).click()
  await expect(modeButton(name)).toHaveAttribute('aria-pressed', 'true')
  if (name === '源码 + 预览') await expect(source()).toBeVisible()
  else await expect(vditor()).toBeVisible()
}

/** 原文里光标放到 text 后面（或前面），焦点放进编辑器 */
async function caret(text: string, before = false): Promise<void> {
  await source().evaluate(
    (el, [t, b]) => {
      const view = (el as unknown as CmContent).cmTile.root.view
      const i = view.state.doc.toString().indexOf(t as string)
      if (i < 0) throw new Error(`找不到 ${t}`)
      const pos = b ? i : i + (t as string).length
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
      view.focus()
    },
    [text, before] as const
  )
}

/** 原文（编辑器里的） */
const sourceText = (): Promise<string> =>
  source().evaluate((el) => (el as unknown as CmContent).cmTile.root.view.state.doc.toString())

async function save(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
  await expect(dirtyDot(name)).toHaveCount(0)
}

/** 原文顶上（往下第一行有字的）是第几段 */
const topParagraph = (): Promise<number> =>
  sourceScroller().evaluate((el) => {
    const view = (el.querySelector('.cm-content') as CmContent).cmTile.root.view
    let pos = view.lineBlockAtHeight(el.scrollTop - (view.documentTop - el.getBoundingClientRect().top + el.scrollTop) + 2).from
    for (let line = view.state.doc.lineAt(pos); ; line = view.state.doc.lineAt(pos)) {
      const m = /第 (\d+) 段/.exec(line.text)
      if (m) return Number(m[1])
      pos = line.from + line.text.length + 1
    }
  })

/** 等两帧（滚动事件处理完） */
const frames = (): Promise<unknown> => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 作业说明\n\n截止时间：2099 年 1 月 1 日 21:00\n\n请认真完成。\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`assignment-01/${name}`, text])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => errors.push(e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterEach(() => {
  expect(errors).toEqual([])
  errors = []
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('换成「源码 + 预览」：左边原文、右边预览；作业说明照旧先是只读预览', async () => {
  await open('answer.md')
  await expect(vditor()).toBeVisible()
  await expect(modeButton('即时渲染')).toHaveAttribute('aria-pressed', 'true')
  await mode('源码 + 预览')
  await expect(page.locator('.vditor-ir')).toHaveCount(0)
  await expect(source()).toContainText('| 题号 | 答案 |   分数 |')
  await expect(preview().locator('h1')).toHaveText('第三次作业')
  await expect(preview().locator('table')).toBeVisible()
  await expect(preview().locator('.katex').first()).toBeVisible()
  // 没改过，不算未保存
  await expect(dirtyDot('answer.md')).toHaveCount(0)
  // 作业说明还是先只读预览，点「编辑」后是源码 + 预览
  await open('README.md')
  await expect(page.getByRole('button', { name: '编辑' })).toBeVisible()
  await expect(page.getByRole('region', { name: '编辑区' }).locator('.cm-content').filter({ visible: true })).toHaveCount(0)
  await page.getByRole('button', { name: '编辑' }).click()
  await expect(source()).toContainText('请认真完成。')
  await expect(preview().locator('h1')).toHaveText('作业说明')
})

test('打字：预览跟着变；⌘S 保存的和原文逐字节一样，只多了打的字', async () => {
  await open('answer.md')
  await caret('最后一段')
  await page.keyboard.type('改')
  await expect(dirtyDot('answer.md')).toHaveCount(1)
  await expect(preview().locator('p').last()).toHaveText('最后一段改。')
  await save('answer.md', DOC.replace('最后一段。', '最后一段改。'))
  // 在表格里改一格：别的格子照原样（不重新对齐）
  await caret('| 5 |', true)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type('1')
  await expect(preview().locator('td').filter({ hasText: /^15$/ })).toBeVisible()
  await save('answer.md', DOC.replace('最后一段。', '最后一段改。').replace('| 5 |', '| 15 |'))
})

test('\\r\\n 的文件：改了再保存还是 \\r\\n', async () => {
  await open('crlf.md')
  await caret('最后一段')
  await page.keyboard.type('改')
  await save('crlf.md', CRLF.replace('最后一段。', '最后一段改。'))
})

test('⇧↵：行末两个空格再换行，预览里是换行、不分段', async () => {
  await open('tools.md')
  await caret('重点内容')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('第二行')
  await expect(preview().locator('p').filter({ hasText: '重点内容' }).locator('br')).toHaveCount(1)
  await save('tools.md', '# 工具\n\n重点内容  \n第二行\n')
})

test('工具条往原文里插记号（加粗、标题、表格、公式）；⌘F 是代码编辑器的查找面板', async () => {
  await open('tools.md')
  // 选中「重点」再加粗
  await source().evaluate((el) => {
    const view = (el as unknown as CmContent).cmTile.root.view
    const i = view.state.doc.toString().indexOf('重点')
    view.dispatch({ selection: { anchor: i, head: i + 2 } })
    view.focus()
  })
  await toolbar().getByRole('button', { name: '加粗' }).click()
  await expect.poll(sourceText).toContain('**重点**内容')
  await expect(preview().locator('strong')).toHaveText('重点')
  // 标题：第二行变成二级标题
  await caret('第二行')
  await toolbar().getByRole('button', { name: '标题' }).click()
  await page.getByRole('menu', { name: '标题' }).getByRole('menuitem', { name: /二级标题/ }).click()
  await expect(page.getByRole('menu', { name: '标题' })).toHaveCount(0)
  await expect.poll(sourceText).toContain('\n## 第二行')
  await expect(preview().locator('h2')).toHaveText('第二行')
  // 表格、公式插在后面，单独成一块
  await toolbar().getByRole('button', { name: '表格' }).click()
  await expect.poll(sourceText).toContain('## 第二行\n\n| col1 | col2 | col3 |\n| --- | --- | --- |')
  await expect(preview().locator('th').first()).toHaveText('col1')
  await page.keyboard.type('题号')
  await caret('|  |  |  |\n|  |  |  |')
  await toolbar().getByRole('button', { name: '公式' }).click()
  await page.keyboard.type('a^2')
  await expect.poll(sourceText).toContain('|  |  |  |\n\n$$\na^2\n$$')
  await expect(preview().locator('.katex').first()).toBeVisible()
  // ⌘F：CodeMirror 的查找面板（中文）
  await page.keyboard.press('Meta+F')
  const panel = page.locator('.cm-search').filter({ visible: true })
  await expect(panel.locator('input[name="search"]')).toBeFocused()
  await expect(panel.getByRole('button', { name: '下一个' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-search')).toHaveCount(0)
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('tools.md')).toContain('| 题号 | col2 | col3 |')
})

test('粘贴图片：存到 assets/，插入 ![](assets/…)，提示存到了哪', async () => {
  await open('tools.md')
  await caret('# 工具')
  await page.keyboard.press('Enter')
  await source().evaluate((el, b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bin], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, PNG)
  await expect(page.getByRole('status').filter({ hasText: '图片已保存到' })).toBeVisible()
  await expect.poll(sourceText).toMatch(/# 工具\n!\[\]\(assets\/[^)]+\)\n/)
  await expect(preview().locator('img[src^="hwfile://"]')).toBeVisible()
  await page.keyboard.press('Meta+S')
  await expect.poll(() => /!\[\]\((assets\/[^)]+)\)/.exec(file('tools.md'))?.[1] ?? null).not.toBeNull()
  const rel = /!\[\]\((assets\/[^)]+)\)/.exec(file('tools.md'))![1]
  expect(existsSync(join(course.localPath, 'assignment-01', decodeURI(rel)))).toBe(true)
  // 提示过一会儿淡出
  await expect(page.getByRole('status').filter({ hasText: '图片已保存到' })).toHaveCount(0, { timeout: 6000 })
})

test('两边按块一起滚：原文滚到第 80 段，预览里这一段也在顶上；反过来也一样', async () => {
  await open('long.md')
  await expect(preview().locator('p').filter({ hasText: '第 160 段' })).toHaveCount(1)
  await expect(preview().locator('.katex').first()).toBeVisible()
  /** 预览里第 n 段的上沿离预览顶上多远 */
  const offsetIn = (n: number): Promise<number> =>
    preview().evaluate((el, k) => {
      const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.startsWith(`第 ${k} 段`))!
      return p.getBoundingClientRect().top - el.getBoundingClientRect().top
    }, n)
  // 原文：像用户转滚轮那样把「第 80 段」那一行滚到顶上（没画出来的行高是 CodeMirror 估的，滚过去之后量准了再滚一次）
  for (let i = 0; i < 2; i++) {
    await sourceScroller().evaluate((el) => {
      const view = (el.querySelector('.cm-content') as CmContent).cmTile.root.view
      const at = view.state.doc.toString().indexOf('第 80 段')
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      el.scrollTop = view.lineBlockAt(at).top + (view.documentTop - el.getBoundingClientRect().top + el.scrollTop)
    })
    await frames()
  }
  const n = await topParagraph()
  expect(Math.abs(n - 80)).toBeLessThanOrEqual(1)
  await expect.poll(() => offsetIn(n)).toBeGreaterThan(-30)
  expect(await offsetIn(n)).toBeLessThan(30)
  // 预览：把「第 30 段」滚到顶上，原文顶上那一段就是它
  await preview().evaluate((el) => {
    const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.startsWith('第 30 段'))!
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top
  })
  await frames()
  await expect.poll(topParagraph).toBe(30)
})

test('「预览」收起 / 展开预览；拖动条调宽度；模式和宽度记在本机', async () => {
  await open('long.md')
  const editorBox = async (): Promise<{ source: number; all: number }> =>
    split().evaluate((el) => ({
      source: (el.firstElementChild as HTMLElement).getBoundingClientRect().width,
      all: el.getBoundingClientRect().width
    }))
  await toolbar().getByRole('button', { name: '预览', exact: true }).click()
  await expect(toolbar().getByRole('button', { name: '预览', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(preview()).toHaveCount(0)
  await expect.poll(async () => (await editorBox()).source / (await editorBox()).all).toBeGreaterThan(0.99)
  await toolbar().getByRole('button', { name: '预览', exact: true }).click()
  await expect(preview()).toBeVisible()
  await expect.poll(async () => Math.abs((await editorBox()).source / (await editorBox()).all - 0.5)).toBeLessThan(0.02)
  // 拖到 30% 左右
  const handle = page.getByRole('separator', { name: '拖动调整原文和预览的大小' }).filter({ visible: true })
  const box = (await split().boundingBox())!
  const h = (await handle.boundingBox())!
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.3, h.y + h.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => Math.abs((await editorBox()).source / (await editorBox()).all - 0.3)).toBeLessThan(0.03)
  // 重新加载页面：还是源码 + 预览、还是 30%
  await page.reload()
  await expect(modeButton('源码 + 预览')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 })
  await expect(source()).toBeVisible()
  await expect.poll(async () => Math.abs((await editorBox()).source / (await editorBox()).all - 0.3)).toBeLessThan(0.03)
  // 用方向键调回一半
  await handle.focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await expect.poll(async () => Math.abs((await editorBox()).source / (await editorBox()).all - 0.5)).toBeLessThan(0.03)
})

test('有没保存的修改时换模式：内容、未保存都还在，滚到哪也跟过去', async () => {
  await mode('即时渲染')
  await open('switch.md')
  await expect(vditor()).toContainText('第 160 段')
  // 即时渲染里滚到很深的地方，打几个字，马上（Vditor 还没报告内容）换成源码 + 预览
  const scroller = page.locator('.vditor-ir pre.vditor-reset').filter({ visible: true }).first()
  await scroller.evaluate((el) => {
    const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.startsWith('第 120 段'))!
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top
  })
  await frames()
  await vditor().locator('p').filter({ hasText: '第 120 段' }).click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
  await page.keyboard.type('甲')
  await frames()
  /** 即时渲染里顶上是第几段 */
  const irTop = await scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top
    const p = [...el.querySelectorAll('p')].find((x) => x.getBoundingClientRect().bottom > top + 1)!
    return Number(/第 (\d+) 段/.exec(p.textContent ?? '')![1])
  })
  expect(irTop).toBeGreaterThan(100)
  await mode('源码 + 预览')
  await expect.poll(sourceText).toContain('窄的时候会折成两行。甲')
  await expect(dirtyDot('switch.md')).toHaveCount(1)
  // 滚到的地方按比例换过来（差不多是同一段，不是在最上面）
  await expect.poll(topParagraph).toBeGreaterThan(irTop - 12)
  expect(await topParagraph()).toBeLessThan(irTop + 12)
  // 即时渲染里的光标（按编辑区里的字数的）不放进原文（原文里按位置数，放进来会到别的段落）
  expect(await source().evaluate((el) => (el as unknown as { cmTile: { root: { view: { state: { selection: { main: { head: number } } } } } } }).cmTile.root.view.state.selection.main.head)).toBe(0)
  // 源码里再打字，换回即时渲染：两次打的字都在，还是未保存
  await caret('第 3 段')
  await page.keyboard.type('乙')
  await mode('即时渲染')
  await expect(vditor()).toContainText('第 3 段乙')
  await expect(vditor()).toContainText('折成两行。甲')
  await expect(dirtyDot('switch.md')).toHaveCount(1)
  await save('switch.md', LONG.replace('第 3 段', '第 3 段乙').replace('第 120 段：这是一段用来把编辑器撑满的文字，长一点，窄的时候会折成两行。', '第 120 段：这是一段用来把编辑器撑满的文字，长一点，窄的时候会折成两行。甲'))
  await mode('源码 + 预览')
})

test('编辑区窄时预览放到原文下面，拖动条横过来', async () => {
  await page.evaluate(() => localStorage.setItem('ss.workspace.layout', JSON.stringify({ leftW: 420, rightW: 480, leftOpen: true, rightOpen: true, termH: 240 })))
  await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 760))
  await page.reload()
  await expect(source()).toBeVisible({ timeout: 20_000 })
  await open('long.md')
  const src = (await sourcePane().boundingBox())!
  const pre = (await preview().boundingBox())!
  expect(pre.y).toBeGreaterThanOrEqual(src.y + src.height - 2)
  expect(Math.abs(pre.x - src.x)).toBeLessThan(2)
  await expect(page.getByRole('separator', { name: '拖动调整原文和预览的大小' }).filter({ visible: true })).toHaveAttribute('aria-orientation', 'horizontal')
  // 工具条的按钮都在编辑区里
  const box = (await toolbar().boundingBox())!
  for (const b of await toolbar().getByRole('button').all()) {
    const r = (await b.boundingBox())!
    expect(r.x).toBeGreaterThanOrEqual(box.x - 0.5)
    expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
  }
  await page.screenshot({ path: 'test-results/markdown-source-narrow.png' })
  await page.evaluate(() => localStorage.removeItem('ss.workspace.layout'))
  await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.reload()
  await expect(source()).toBeVisible({ timeout: 20_000 })
})

test('减少动态效果：换模式、收起预览都没有过渡', async () => {
  await open('long.md')
  const duration = (pane: Locator): Promise<string> => pane.evaluate((el) => getComputedStyle(el).transitionDuration)
  expect(await duration(sourcePane())).not.toBe('0s')
  expect(await duration(preview())).not.toBe('0s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await duration(sourcePane())).toBe('0s')
    expect(await duration(preview())).toBe('0s')
    // 换模式：没有淡出的那一层
    await modeButton('即时渲染').click()
    expect(await page.locator('[data-fading]').count()).toBe(0)
    await expect(vditor()).toBeVisible()
    await modeButton('源码 + 预览').click()
    expect(await page.locator('[data-fading]').count()).toBe(0)
    await expect(source()).toBeVisible()
    // 收起预览：马上就收好了
    await toolbar().getByRole('button', { name: '预览', exact: true }).click()
    await expect(preview()).toHaveCount(0)
    await toolbar().getByRole('button', { name: '预览', exact: true }).click()
    await expect(preview()).toBeVisible()
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await page.screenshot({ path: 'test-results/markdown-source.png' })
})
