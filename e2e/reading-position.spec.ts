// 每个文件读到哪了（离线）：应用开着期间记住滚到哪、光标在哪——切到别的文件再回来、关了标签再打开、回看板再进来、
// 重新加载页面、关了窗口再打开（macOS）都回到原来的地方（Markdown 编辑器、代码编辑器、作业说明预览、图片的缩放）；
// 回来时不抢焦点（光标等焦点不是点进来的时候再放回去）；文件在别处改短了也不出错（滚动按比例、光标放到最后）；退出应用再打开就从头开始。
// 没点编辑器就用工具条、查找时用的是记着的光标；⇧↵ 之后的光标、只打了字没滚动时的位置也记得准
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

/** 一张晚一点才载入、有高度的图（还原时内容会变高） */
const TALL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="420"><rect width="240" height="420" fill="#8ac"/></svg>'
/** 很长的笔记：段落中间夹着公式（KaTeX 晚一点才画好）和图片 */
const longMd = (n: number): string =>
  '# 很长的笔记\n\n' +
  Array.from({ length: n }, (_, i) => {
    const p = `第 ${i + 1} 段：这是一段用来把编辑器撑满的文字。`
    if (i === 3) return `![图](assets/tall.svg)\n\n${p}`
    return i % 25 === 10 ? `$$\n\\int_0^${i} x^2 \\, dx = \\frac{${i}^3}{3}\n$$\n\n${p}` : p
  }).join('\n\n') +
  '\n'
const CODE = Array.from({ length: 400 }, (_, i) => `x${i} = ${i}  # 第 ${i + 1} 行`).join('\n') + '\n'
const README = '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n\n' + Array.from({ length: 120 }, (_, i) => `说明第 ${i + 1} 段：请认真阅读。`).join('\n\n') + '\n'
/** 放大后要滚动着看的大图 */
const BIG_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="#c8a"/></svg>'

let root = ''
let launched: LaunchedApp
let page: Page
let course: Course
let userData = ''
let errors: string[] = []

const env = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
const tab = (name: string): Locator => page.getByRole('tab', { name, exact: true })
const activeTab = (): Locator => page.getByRole('tablist', { name: '打开的文件' }).getByRole('tab', { selected: true })
const editArea = (): Locator => page.getByRole('region', { name: '编辑区' })
const md = (): Locator => page.locator('.vditor-ir pre.vditor-reset').filter({ visible: true }).first()
const code = (): Locator => page.locator('.cm-scroller').filter({ visible: true }).first()
const readme = (): Locator => editArea().locator('[class*="_scroll_"]').filter({ visible: true }).first()
const status = (): Locator => editArea().getByText(/^第 \d+ 行，第 \d+ 列$/)
/** 光标移到这一行末尾 */
const END = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End'

function watch(p: Page): void {
  p.on('pageerror', (e) => errors.push(e.message))
}

/** 从看板进作业，等标签恢复好 */
async function enter(): Promise<void> {
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: 'assignment-01' }).first().click()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(activeTab()).toBeVisible()
}

async function back(): Promise<void> {
  await page.getByRole('button', { name: '返回看板' }).click()
  await expect(editArea()).toHaveCount(0)
}

async function openInTree(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(tab(name)).toHaveAttribute('aria-selected', 'true')
}

/** 等两帧（滚动事件、选区变化都处理完） */
const frames = (): Promise<unknown> => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

/** 像用户转滚轮那样把含 text 的那一块滚到滚动区顶上往下 80px，返回 scrollTop */
async function scrollToText(scroller: Locator, text: string): Promise<number> {
  const top = await scroller.evaluate((el, t) => {
    const block = [...el.querySelectorAll('p')].find((p) => p.textContent?.includes(t))
    if (!block) throw new Error('找不到 ' + t)
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    el.scrollTop += block.getBoundingClientRect().top - el.getBoundingClientRect().top - 80
    return el.scrollTop
  }, text)
  await frames()
  return top
}

/** 滚动区滚回到了 top（差不到 2px）：还原要等内容画好、图片和公式撑开 */
async function expectTop(scroller: Locator, top: number): Promise<void> {
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(top - 2)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(top + 2)
}

/** 选区在 el 里的话：光标所在的文字和位置 */
const caretIn = (scroller: Locator): Promise<{ text: string; offset: number } | null> =>
  scroller.evaluate((el) => {
    const s = getSelection()
    if (!s?.anchorNode || !el.contains(s.anchorNode)) return null
    return { text: s.anchorNode.textContent ?? '', offset: s.anchorOffset }
  })

test.beforeAll(async () => {
  root = makeTempDir('reading-pos-')
  const ctx = testContext(root)
  userData = ctx.paths.userData
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': README,
    'assignment-01/long.md': longMd(200),
    'assignment-01/assets/tall.svg': TALL_SVG,
    'assignment-01/other.md': '# 另一个文件\n\n很短。\n',
    // 要在里面打字的（不动 long.md）
    'assignment-01/edit.md': longMd(200),
    'assignment-01/main.py': CODE,
    'assignment-01/big.svg': BIG_SVG
  })
  course = await cloneFixtureCourse(ctx, fixture)
  launched = await launchApp({ userData, env })
  page = launched.page
  watch(page)
})

test.afterEach(() => {
  expect(errors).toEqual([])
  errors = []
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

let mdTop = 0
let mdCaret: { text: string; offset: number } | null = null

test('Markdown：滚到很深的一段、光标放在那里；切到别的文件再回来、关了标签再打开，都回到原来的地方，不抢焦点', async () => {
  await enter()
  await openInTree('long.md')
  await expect(md()).toContainText('第 200 段')
  await expect(md().locator('.katex').first()).toBeVisible()
  mdTop = await scrollToText(md(), '第 150 段')
  // 光标放在这一段的末尾（和下一段的开头不混）
  await md().getByText('第 150 段', { exact: false }).click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
  await frames()
  mdCaret = await caretIn(md())
  expect(mdCaret?.text).toContain('第 150 段')
  expect(mdCaret?.offset).toBe(mdCaret?.text.length)
  mdTop = await md().evaluate((el) => el.scrollTop)

  // 切到别的文件再回来：滚动位置还在；焦点不是点进来的（Tab 键等）时光标回到原来的地方，滚动不动
  await openInTree('other.md')
  await tab('long.md').click()
  await expectTop(md(), mdTop)
  await expect(md()).not.toBeFocused()
  await md().focus()
  expect(await caretIn(md())).toEqual(mdCaret)
  await frames()
  await expectTop(md(), mdTop)

  // 关了标签再打开（编辑器重建）：滚回去，光标也记着；从文件树打开的，焦点照样在文件树里
  await page.getByRole('button', { name: '关闭 long.md' }).click()
  await expect(tab('long.md')).toHaveCount(0)
  await openInTree('long.md')
  await expect(md()).toContainText('第 150 段')
  await expectTop(md(), mdTop)
  await expect(md()).not.toBeFocused()
  await md().focus()
  expect(await caretIn(md())).toEqual(mdCaret)
  await frames()
  await expectTop(md(), mdTop)
})

test('Markdown：回看板再进来、重新加载页面，都回到原来的地方', async () => {
  await back()
  await enter()
  await expect(activeTab()).toHaveText('long.md')
  await expectTop(md(), mdTop)
  await md().focus()
  expect(await caretIn(md())).toEqual(mdCaret)

  // 滚了马上重新加载（还没攒够时间交给主进程）：离开页面前交了
  mdTop = await scrollToText(md(), '第 120 段')
  await page.reload()
  await expect(page.getByTitle('作业 1（assignment-01）')).toBeVisible()
  await expect(activeTab()).toHaveText('long.md')
  await expectTop(md(), mdTop)
  await md().focus()
  expect(await caretIn(md())).toEqual(mdCaret)
})

test('自己动了就不再跟着还原：刚开始滚回去就转了一下滚轮，停在自己滚到的地方', async () => {
  await openInTree('other.md')
  await page.getByRole('button', { name: '关闭 long.md' }).click()
  // 编辑器一滚回去（还在等图片、公式撑开、内容稳定）就转滚轮、往上滚
  const mine = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const tick = (): void => {
          const el = [...document.querySelectorAll<HTMLElement>('.vditor-ir pre.vditor-reset')].find((e) => e.clientHeight && e.textContent?.includes('第 200 段'))
          if (!el?.scrollTop) return void requestAnimationFrame(tick)
          el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -600 }))
          el.scrollTop = 200
          resolve(el.scrollTop)
        }
        tick()
      })
  )
  await openInTree('long.md')
  mdTop = await mine
  await page.waitForTimeout(600)
  await expectTop(md(), mdTop)

  // 焦点不是点进来的（光标放回去，浏览器把光标滚进来后再滚回原处）那一下马上自己滚：停在自己滚到的地方，不被滚回去
  const [mineNow, after] = await md().evaluate(async (el) => {
    el.focus()
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 300 }))
    el.scrollTop += 300
    const t = el.scrollTop
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return [t, el.scrollTop]
  })
  expect(after).toBe(mineNow)
  mdTop = mineNow
})

test('代码：滚到第 300 行附近、光标放在那里；关了标签再打开、回看板再进来，都回到原来的地方（状态栏的行列也是），不抢焦点', async () => {
  await openInTree('main.py')
  await expect(page.locator('.cm-content').filter({ visible: true }).first()).toContainText('x0 = 0')
  await code().evaluate((el) => (el.scrollTop = el.scrollHeight * 0.74))
  const line = page.locator('.cm-line').filter({ hasText: '# 第 301 行' })
  await expect(line).toBeVisible()
  await line.click()
  const where = (await status().textContent()) ?? ''
  expect(where).toMatch(/^第 301 行/)
  await frames()
  const top = await code().evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(1000)

  await openInTree('other.md')
  await page.getByRole('button', { name: '关闭 main.py' }).click()
  await openInTree('main.py')
  await expectTop(code(), top)
  await expect(status()).toHaveText(where)
  await expect(page.locator('.cm-editor').filter({ visible: true }).first()).not.toHaveClass(/cm-focused/)

  await back()
  await enter()
  await expect(activeTab()).toHaveText('main.py')
  await expectTop(code(), top)
  await expect(status()).toHaveText(where)

  // 进来时不是当前标签（编辑器建在藏着的标签里）：切过来时滚回去，看得见
  await openInTree('other.md')
  await back()
  await enter()
  await expect(activeTab()).toHaveText('other.md')
  await tab('main.py').click()
  await expectTop(code(), top)
  await expect(status()).toHaveText(where)
  await expect(page.locator('.cm-editor').filter({ visible: true }).first()).toBeVisible()
  expect(await code().evaluate((el) => getComputedStyle(el).visibility)).toBe('visible')
})

test('作业说明预览：滚到的位置回看板再进来还在；切过来之前一直藏着的标签（预览、Markdown 编辑器）也是', async () => {
  await tab('README.md').click()
  await expect(readme()).toContainText('说明第 120 段')
  const top = await scrollToText(readme(), '说明第 80 段')
  await openInTree('other.md')
  await back()
  await enter()
  await expect(activeTab()).toHaveText('other.md')
  await tab('README.md').click()
  await expectTop(readme(), top)
  await tab('long.md').click()
  await expectTop(md(), mdTop)
})

test('图片：放大后滚到的地方，关了标签再打开还在', async () => {
  await openInTree('big.svg')
  const pct = editArea().getByText(/^\d+%$/)
  await expect(pct).toBeVisible()
  await editArea().getByRole('button', { name: '放大' }).click()
  await editArea().getByRole('button', { name: '放大' }).click()
  const zoom = (await pct.textContent()) ?? ''
  const box = editArea().locator('[class*="_checker_"]').filter({ visible: true }).first()
  await expect.poll(() => box.evaluate((el) => el.scrollHeight > el.clientHeight + 200)).toBe(true)
  await box.evaluate((el) => {
    el.scrollTop = 300
    el.scrollLeft = 120
  })
  await frames()
  const at = await box.evaluate((el) => [el.scrollTop, el.scrollLeft])
  await page.getByRole('button', { name: '关闭 big.svg' }).click()
  await openInTree('big.svg')
  await expect(pct).toHaveText(zoom)
  await expect.poll(() => box.evaluate((el) => [el.scrollTop, el.scrollLeft])).toEqual(at)
})

test('关了窗口再打开（macOS 上应用还开着）：还在', async () => {
  test.skip(process.platform !== 'darwin', '只有 macOS 上关了窗口应用还开着')
  await openInTree('long.md')
  await expectTop(md(), mdTop)
  const { app } = launched
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0)
  const next = app.waitForEvent('window')
  await app.evaluate(({ app: a }) => void a.emit('activate'))
  page = await next
  watch(page)
  await page.waitForLoadState('domcontentloaded')
  await enter()
  await expect(activeTab()).toHaveText('long.md')
  await expectTop(md(), mdTop)
})

test('在文件树里改了名：读到哪跟着过去（编辑器换了名字重建，照样滚回去）', async () => {
  await openInTree('long.md')
  await expectTop(md(), mdTop)
  const menus = page.locator('.ant-dropdown:not(.ant-dropdown-hidden)')
  const rename = async (from: string, to: string): Promise<void> => {
    // 上一次的菜单收起来了再开
    await expect(menus).toHaveCount(0)
    await page.getByRole('treeitem', { name: from, exact: true }).click({ button: 'right' })
    await menus.getByRole('menuitem', { name: '重命名', exact: true }).click()
    const modal = page.locator('.ant-modal').filter({ hasText: '重命名' })
    await modal.getByRole('textbox').fill(to)
    await modal.getByRole('button', { name: '确定' }).click()
    await expect(modal).toHaveCount(0)
    await expect(tab(to)).toHaveAttribute('aria-selected', 'true')
  }
  await rename('long.md', 'notes.md')
  await expect(md()).toContainText('第 150 段')
  await expectTop(md(), mdTop)
  await rename('notes.md', 'long.md')
  await expect(md()).toContainText('第 150 段')
  await expectTop(md(), mdTop)
})

test('文件在别处改短了：回来时不出错，滚动不超出内容，光标放到最后', async () => {
  await openInTree('long.md')
  await md().getByText('第 150 段', { exact: false }).click()
  await frames()
  await back()
  writeFileSync(join(course.localPath, 'assignment-01/long.md'), longMd(30))
  await enter()
  await expect(activeTab()).toHaveText('long.md')
  await expect(md()).toContainText('第 30 段')
  await expect(md()).not.toContainText('第 31 段')
  await expect.poll(() => md().evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await frames()
  expect(await md().evaluate((el) => el.scrollTop <= el.scrollHeight - el.clientHeight + 1)).toBe(true)
  await md().focus()
  const caret = await caretIn(md())
  expect(caret?.text).toContain('第 30 段')
})

/** 保存当前文件，等标签上的「未保存」点消失 */
async function saveNow(name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+s')
  await expect(tab(name).getByRole('img', { name: '未保存' })).toHaveCount(0)
}

test('没点编辑器就用记着的光标：⌘F 找不到再 Esc 回到那里，点「公式」插在那一段后面（打开时上面的公式还没画好也一样）', async () => {
  await openInTree('edit.md')
  await expect(md().locator('.katex').first()).toBeVisible()
  await scrollToText(md(), '第 150 段')
  await md().getByText('第 150 段', { exact: false }).click()
  await page.keyboard.press(END)
  await frames()
  const caret = await caretIn(md())
  expect(caret?.text).toContain('第 150 段')
  expect(caret?.offset).toBe(caret?.text.length)
  // 关了再从文件树打开：编辑器重建，焦点在文件树里
  const reopen = async (): Promise<void> => {
    await page.getByRole('button', { name: '关闭 edit.md' }).click()
    await expect(tab('edit.md')).toHaveCount(0)
    await openInTree('edit.md')
    await expect(md().locator('.katex').first()).toBeVisible()
    await expect(md()).not.toBeFocused()
  }
  await reopen()
  await page.keyboard.press('ControlOrMeta+f')
  const find = page.getByRole('search', { name: '查找和替换' }).getByRole('textbox', { name: '查找' })
  await expect(find).toBeFocused()
  await find.fill('没有这个词')
  await page.keyboard.press('Escape')
  await expect(md()).toBeFocused()
  expect(await caretIn(md())).toEqual(caret)

  await reopen()
  await page.getByRole('button', { name: '公式', exact: true }).click()
  // 新的（空的）公式块紧跟在第 150 段后面
  await expect
    .poll(() =>
      md().evaluate((el) => {
        const blocks = [...el.children]
        const i = blocks.findIndex((b) => b.getAttribute('data-type') === 'math-block' && !b.textContent?.includes('int'))
        return i < 0 ? null : (blocks[i - 1]?.textContent ?? '')
      })
    )
    .toContain('第 150 段')
  await saveNow('edit.md')
})

test('⇧↵ 换行后光标在新一行开头：焦点出去再回来、关了标签再打开，都还在新一行开头；切到别的窗口再回来选区一点不动', async () => {
  await md().getByText('第 110 段', { exact: false }).click()
  await page.keyboard.press(END)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('XYZ')
  await page.keyboard.press('ArrowLeft', { delay: 10 })
  await page.keyboard.press('ArrowLeft', { delay: 10 })
  await page.keyboard.press('ArrowLeft', { delay: 10 })
  await frames()
  const lineStart = { text: 'XYZ', offset: 0 }
  expect(await caretIn(md())).toEqual(lineStart)
  // 焦点出去再回来（没点进来，Tab 键等）：光标不动
  await md().evaluate((el) => {
    el.dispatchEvent(new FocusEvent('blur'))
    el.dispatchEvent(new FocusEvent('focus'))
  })
  await frames()
  expect(await caretIn(md())).toEqual(lineStart)

  await saveNow('edit.md')
  await page.getByRole('button', { name: '关闭 edit.md' }).click()
  await openInTree('edit.md')
  await expect(md()).toContainText('XYZ')
  await md().focus()
  // 放回新一行开头，不是上一行末尾
  const c = await caretIn(md())
  expect(c?.text.slice(c.offset)).toMatch(/^XYZ/)

  // 切到别的窗口再回来：失去焦点时窗口已经不在前面了（document.hasFocus() 是 false），回来时浏览器原样还回选区，不再放一次。
  // 选区放在按「第几个字」放回去会换一个节点的地方（这一行末尾，按段落里第几个子节点算），看它动没动
  expect(
    await md().evaluate(async (el) => {
      const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.includes('第 110 段'))!
      const s = getSelection()!
      s.collapse(p, 1)
      document.hasFocus = () => false
      el.dispatchEvent(new FocusEvent('blur'))
      Reflect.deleteProperty(document, 'hasFocus')
      el.dispatchEvent(new FocusEvent('focus'))
      await new Promise((r) => requestAnimationFrame(r))
      return s.anchorNode === p && s.anchorOffset === 1
    })
  ).toBe(true)
})

test('没滚动、只是打了几段字：回看板再进来还是原来的地方', async () => {
  await scrollToText(md(), '第 98 段')
  await md().getByText('第 104 段', { exact: false }).click()
  await page.keyboard.press(END)
  for (const w of ['aa', 'bb', 'cc']) {
    await page.keyboard.press('Enter')
    await page.keyboard.type(w)
  }
  await frames()
  const top = await md().evaluate((el) => el.scrollTop)
  await back()
  await enter()
  await expect(activeTab()).toHaveText('edit.md')
  await expect(md()).toContainText('第 104 段')
  await expectTop(md(), top)
})

test('退出应用再打开：不再记着，从头开始', async () => {
  await launched.app.close()
  launched = await launchApp({ userData, env })
  page = launched.page
  watch(page)
  await enter()
  await expect(activeTab()).toHaveText('README.md')
  await expect(readme()).toContainText('说明第 120 段')
  await openInTree('long.md')
  await expect(md()).toContainText('第 30 段')
  await page.waitForTimeout(300)
  expect(await md().evaluate((el) => el.scrollTop)).toBe(0)
  await tab('README.md').click()
  expect(await readme().evaluate((el) => el.scrollTop)).toBe(0)
})
