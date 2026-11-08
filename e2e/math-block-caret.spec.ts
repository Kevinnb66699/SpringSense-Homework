// 公式块前后打字（离线，#39，markdownMathCaret.ts、markdownMathLines.ts）：最外层、列表项、引用、列表项里的引用（issue 里的例子）里，
// 点公式左边 / 右边、在公式原文第一行按 ↑ / 最开头按 ←、最后一行按 ↓ / 最后按 →：光标到公式块前面 / 后面的一行（没有就在这个容器里新开一个空行），
// 打的字存成这个容器里的一段；写成一行的 $$…$$ 存下来还是一行，不多一行「>」。新开的空行没打字就离开、保存：文件一个字节都不变；
// 点在公式上照旧是改公式（打字、回车换行、Tab）；打了字可以撤销；KaTeX 渲染不了、换成 MathJax 的公式一样；全部替换后公式还是一行。每一项都看保存后的文件
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

/** 四种容器：原文、点左边 / ↑ / ← 打了 X、点右边 / ↓ / → 打了 X 存下来是什么 */
const CONTAINERS = {
  top: { md: '$$asdfasdf$$\n', before: 'X\n\n$$asdfasdf$$\n', after: '$$asdfasdf$$\n\nX\n' },
  // 公式前面是列表项开头的字：接着这一行打；后面没有了：列表项里新开一段
  li: { md: '1. asdfasdf\n   $$asdfasdf$$\n2. asdf\n', before: '1. asdfasdfX\n   $$asdfasdf$$\n2. asdf\n', after: '1. asdfasdf\n\n   $$asdfasdf$$\n\n   X\n2. asdf\n' },
  quote: { md: '> $$asdfasdf$$\n', before: '> X\n>\n> $$asdfasdf$$\n', after: '> $$asdfasdf$$\n>\n> X\n' },
  // issue #39 的例子（四个空格的缩进 Lute 重写这个列表时写成三个，和改了列表里别的字一样）
  'quote-li': {
    md: '1. asdfasdf\n    > $$asdfasdf$$\n2. asdf\n',
    before: '1. asdfasdf\n   > X\n   >\n   > $$asdfasdf$$\n2. asdf\n',
    after: '1. asdfasdf\n   > $$asdfasdf$$\n   >\n   > X\n2. asdf\n'
  }
}
type Container = keyof typeof CONTAINERS
const ACTIONS = ['click-left', 'click-right', 'up', 'down', 'left', 'right'] as const
type Action = (typeof ACTIONS)[number]
const SIDE: Record<Action, 'before' | 'after'> = { 'click-left': 'before', 'click-right': 'after', up: 'before', down: 'after', left: 'before', right: 'after' }

const MULTLINE = '\\begin{multline}a+b+c\\\\+d+e\\end{multline}'
const FILES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(CONTAINERS).flatMap(([c, { md }]) => ACTIONS.map((a) => [`${c}-${a}.md`, md]))),
  'neighbours.md': 'before\n\n$$asdfasdf$$\n\nafter\n',
  'first-li.md': '- $$asdfasdf$$\n- b\n',
  'leave.md': '1. asdfasdf\n    > $$asdfasdf$$\n2. asdf\n',
  'leave-save.md': '> $$asdfasdf$$\n',
  'edit.md': '1. asdfasdf\n    > $$asdfasdf$$\n2. asdf\n',
  'enter.md': '- a\n  $$x+y$$\n',
  'tab.md': '$$x$$\n',
  'undo.md': '> $$asdfasdf$$\n',
  'mathjax.md': `- a\n  > $$${MULTLINE}$$\n`,
  'other.md': '1. asdfasdf\n    > $$ a + b $$\n2. asdf\n',
  'replace.md': '1. asdfasdf\n    > $$asdfasdf$$\n2. asdf\n',
  // KaTeX、MathJax 都渲染不了（\half 没有定义）：显示报错
  'error.md': '> $$\\begin{multline}\\half+1\\end{multline}$$\n'
}

const root = makeTempDir('math-caret-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const mathBlock = (): Locator => editor().locator('.vditor-ir__node[data-type="math-block"]').first()
const gaps = (): Locator => editor().locator('[data-math-gap]')

/** 在文件树里打开 assignment-01/name，等编辑器渲染好、公式渲染出来（rendered：等的是什么） */
async function open(name: string, rendered = '.katex-html .base, mjx-container svg'): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
  await expect(mathBlock().locator('.vditor-ir__preview').locator(rendered).first()).toBeVisible()
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

/** 第一个公式块里渲染出来的公式（KaTeX 的式子 / MathJax 的 SVG）在屏幕上的位置 */
function formulaBox(): Promise<{ left: number; right: number; top: number; bottom: number }> {
  return mathBlock().evaluate((node) => {
    const rects = Array.from(node.querySelectorAll('.vditor-ir__preview .katex-html > .base, .vditor-ir__preview mjx-container > svg'), (e) => e.getBoundingClientRect())
    return {
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom))
    }
  })
}

/** 点公式左边 / 右边 30px（公式框里，和公式一样高） */
async function clickBeside(side: 'left' | 'right'): Promise<void> {
  const f = await formulaBox()
  await page.mouse.click(side === 'left' ? f.left - 30 : f.right + 30, (f.top + f.bottom) / 2)
}

/** 点在公式上：照旧把光标放进公式原文的开头 */
async function clickFormula(): Promise<void> {
  const f = await formulaBox()
  await page.mouse.click((f.left + f.right) / 2, (f.top + f.bottom) / 2)
  await expect(mathBlock()).toHaveClass(/vditor-ir__node--expand/)
  expect(await where()).toEqual({ inMath: true, offset: 0 })
}

/** 光标在哪：在不在公式原文里，在原文的第几个字前 */
const where = (): Promise<{ inMath: boolean; offset: number }> =>
  page.evaluate(() => {
    const r = getSelection()!.getRangeAt(0)
    const el = r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement
    const code = el?.closest('code[data-type="math-block"]')
    if (!code) return { inMath: false, offset: -1 }
    const before = document.createRange()
    before.setStart(code, 0)
    before.setEnd(r.startContainer, r.startOffset)
    return { inMath: true, offset: before.toString().length }
  })

/** 用 action 把光标挪出公式块 */
async function leave(action: Action): Promise<void> {
  if (action === 'click-left') return clickBeside('left')
  if (action === 'click-right') return clickBeside('right')
  await clickFormula()
  if (action === 'up') await page.keyboard.press('ArrowUp')
  else if (action === 'left') await page.keyboard.press('ArrowLeft')
  else {
    // 到这一行最后（macOS 上 End 不挪光标）
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.press(action === 'down' ? 'ArrowDown' : 'ArrowRight')
  }
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 公式\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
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

for (const [container, expected] of Object.entries(CONTAINERS) as [Container, (typeof CONTAINERS)[Container]][]) {
  for (const action of ACTIONS) {
    test(`${container}：${action} 后打字，存成公式块${SIDE[action] === 'before' ? '前' : '后'}的一行，公式还是一行`, async () => {
      const name = `${container}-${action}.md`
      await open(name)
      await leave(action)
      expect((await where()).inMath).toBe(false)
      // 公式块收起来了，还是居中的公式；新开的空行一下子出现，没有过渡
      await expect(mathBlock()).not.toHaveClass(/vditor-ir__node--expand/)
      expect(await editor().evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
      await page.keyboard.type('X')
      await saved(name, expected[SIDE[action]])
      await expect(gaps()).toHaveCount(0)
    })
  }
}

test('前后有段落：点左边接着前面一段的最后打，点右边在后面一段的开头打（不新开空行）', async () => {
  await open('neighbours.md')
  await clickBeside('left')
  await expect(gaps()).toHaveCount(0)
  await page.keyboard.type('X')
  await clickBeside('right')
  await expect(gaps()).toHaveCount(0)
  await page.keyboard.type('Y')
  await saved('neighbours.md', 'beforeX\n\n$$asdfasdf$$\n\nYafter\n')
})

test('列表项最前面就是公式：点左边在这个列表项里新开一行，不是新的列表项', async () => {
  await open('first-li.md')
  await clickBeside('left')
  await expect(gaps()).toHaveCount(1)
  await expect(editor().locator('li').first().locator('[data-math-gap]')).toHaveCount(1)
  await page.keyboard.type('L')
  await saved('first-li.md', '- L\n\n  $$asdfasdf$$\n- b\n')
})

test('新开的空行没打字就离开：空行去掉，存下来一个字节都不变', async () => {
  await open('leave.md')
  await clickBeside('right')
  await expect(gaps()).toHaveCount(1)
  // 点左边：右边的空行去掉，左边新开一个
  await clickBeside('left')
  await expect(gaps()).toHaveCount(1)
  await expect(editor().locator('blockquote > [data-math-gap] + .vditor-ir__node')).toHaveCount(1)
  await editor().locator('li').filter({ hasText: /^asdf$/ }).click()
  await expect(gaps()).toHaveCount(0)
  await saved('leave.md', FILES['leave.md'])
})

test('光标还在新开的空行上就保存：不存这个空行（不多一行「>」）', async () => {
  await open('leave-save.md')
  await leave('down')
  await expect(gaps()).toHaveCount(1)
  await saved('leave-save.md', FILES['leave-save.md'])
  await expect(gaps()).toHaveCount(1)
})

test('点在公式上照旧改公式：打的字在公式里，存下来还是一行；改同一个列表里别的字时公式那一行照原文', async () => {
  await open('edit.md')
  await clickFormula()
  await page.keyboard.type('R')
  await expect(mathBlock().locator('code[data-type="math-block"]')).toHaveText('Rasdfasdf')
  await saved('edit.md', '1. asdfasdf\n   > $$Rasdfasdf$$\n2. asdf\n')
  await open('other.md')
  await editor().locator('li').filter({ hasText: /^asdf$/ }).click()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.type('Z')
  await saved('other.md', '1. asdfasdf\n   > $$ a + b $$\n2. asdfZ\n')
})

test('公式里按回车是公式的新一行（存成几行）；中间的行上 ↑ ↓ 照旧在公式里', async () => {
  await open('enter.md')
  await clickFormula()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.type('z')
  await expect(mathBlock().locator('code[data-type="math-block"]')).toHaveText('x+y\nz')
  await page.keyboard.press('ArrowUp')
  expect((await where()).inMath).toBe(true)
  await saved('enter.md', '- a\n  $$\n  x+y\n  z\n  $$\n')
})

test('公式里按 Tab 是 4 个空格', async () => {
  await open('tab.md')
  await clickFormula()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('Tab')
  await page.keyboard.type('y')
  await expect(mathBlock().locator('code[data-type="math-block"]')).toHaveText('x    y')
  await saved('tab.md', '$$x    y$$\n')
})

test('新开的空行上打的字可以撤销（空行也没了），重做回来', async () => {
  await open('undo.md')
  // Vditor 打开后要停顿 800ms 才记下打开时的样子
  await page.waitForTimeout(1000)
  await clickBeside('right')
  await page.keyboard.type('X')
  await expect(editor().locator('blockquote p')).toHaveText('X')
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(editor().locator('blockquote p')).toHaveCount(0)
  await expect(mathBlock()).toBeVisible()
  await expect(gaps()).toHaveCount(0)
  await page.keyboard.press('Shift+Meta+Z')
  await expect(editor().locator('blockquote p')).toHaveText('X')
  await saved('undo.md', '> $$asdfasdf$$\n>\n> X\n')
  await page.keyboard.press('Meta+Z')
  await expect(editor().locator('blockquote p')).toHaveCount(0)
  await saved('undo.md', FILES['undo.md'])
})

test('KaTeX 渲染不了、换成 MathJax 的公式：点右边一样到后面新开的一行', async () => {
  await open('mathjax.md')
  await expect(mathBlock().locator('mjx-container svg')).toBeVisible()
  await clickBeside('right')
  expect((await where()).inMath).toBe(false)
  await page.keyboard.type('X')
  await saved('mathjax.md', `- a\n  > $$${MULTLINE}$$\n  >\n  > X\n`)
})

test('全部替换（公式原文里的也换）：存下来公式还是一行，不多一行「>」', async () => {
  await open('replace.md')
  await editor().locator('li').filter({ hasText: /^asdf$/ }).click()
  await page.keyboard.press('Meta+Alt+F')
  const bar = page.getByRole('search', { name: '查找和替换' })
  await bar.getByRole('textbox', { name: '查找' }).fill('asdfasdf')
  await expect(bar.getByRole('status')).toHaveText(/^\d\/2$/)
  await bar.getByRole('textbox', { name: '替换为' }).fill('qq')
  await bar.getByRole('button', { name: '全部替换' }).click()
  await expect(bar.getByRole('status')).toHaveText('已替换 2 处')
  await page.keyboard.press('Escape')
  await saved('replace.md', '1. qq\n   > $$qq$$\n2. asdf\n')
})

test('公式渲染不出来（显示报错）：点公式框里报错下面的空白，一样到后面新开的一行', async () => {
  await open('error.md', '.language-math.vditor-reset--error')
  const box = (await mathBlock().locator('.vditor-ir__preview > .language-math').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 3)
  expect((await where()).inMath).toBe(false)
  await page.keyboard.type('X')
  await saved('error.md', `${FILES['error.md']}>\n> X\n`)
})
