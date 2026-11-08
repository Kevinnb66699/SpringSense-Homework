// 行首打的 $$（离线，markdownDollars.ts）：打完还是两个普通的 $，接着打字（字、回车、空格）才变成公式块，和原来一样；
// 光标挪到两个 $ 中间再打字是行内公式 $x$（以前按 ← 光标跳出公式块、字打到了上一段的最后）；
// 还只有 $$ 时光标离开这一段、⌘S、编辑区失去焦点、切到别的标签：变成空公式块，存下来没有落单的 $$ 行。
// 列表项、引用、⇧↵ 的下一行一样；段落中间的 $$、粘贴的 $$ 照旧；输入法上屏时变成公式块；可以撤销、重做；没改的块一个字节都不变。
// 还只有 $$ 时整篇重画（全部替换）不吞掉后面的段落；输入法直接上屏的 “、拖进来的字一样变成公式块；切回标签、焦点回来时光标在公式块里；
// ⇧↵ 的下一行是 $$ 时回上一行改字不多出光标。每一项都看保存后的文件
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const FILES = {
  'type.md': 'aaa\n',
  'enter.md': 'aaa\n',
  'space.md': 'aaa\n',
  'inline.md': 'aaa\n',
  'leave.md': 'aaa\n',
  'save.md': 'aaa\n',
  'blur.md': 'aaa\n',
  'tab-a.md': 'aaa\n',
  'tab-b.md': 'bbb\n',
  'list.md': '- item\n',
  'list-inline.md': '- item\n',
  'quote.md': '> quote\n',
  'quote-leave.md': '> quote\n\nafter\n',
  'break.md': 'aaa\n',
  'middle.md': 'aaa\n',
  'paste.md': 'aaa\n',
  'ime.md': 'aaa\n',
  'undo.md': 'aaa\n',
  // 25 段 foo（多于 20 块：全部替换时整篇重画一次）
  'replace-all.md': `aaa\n\n${Array.from({ length: 25 }, (_, i) => `foo ${i}`).join('\n\n')}\n`,
  'ime-quote.md': 'aaa\n\nbbb\n',
  'drop.md': 'aaa\n\nbbb\n',
  'refocus-enter.md': 'aaa\n\nccc\n',
  'refocus-back.md': 'aaa\n\nccc\n',
  'refocus-break.md': 'aaa\n\nccc\n',
  'break-up.md': 'aaa\n\nccc\n',
  // 对不齐的表格、指向中文文件名的链接、段落里缩进的 $$（Lute 画成这一段里的一行字）：Lute 重写时会变，没改的块要照原文
  'keep.md': '| a | bbbb |\n|---|---|\n| 1 | 2 |\n\n[说明](./说明.md)\n\n缩进的公式接在段落里\n    $$\n还是这一段\n\nlast\n'
}

const root = makeTempDir('math-dollars-')
let launched: LaunchedApp
let page: Page
let course: Course

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const mathBlocks = (): Locator => editor().locator('[data-type="math-block"].vditor-ir__node')
const pendingDollars = (): Locator => editor().locator('[data-math-pending]')

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editor()).toBeVisible()
}

/** 光标放到 scope 里含 text 的字后面（offset：放在第几个字前；不传 = 最后） */
async function caret(scope: Locator, text: string, offset = text.length): Promise<void> {
  await scope.evaluate(
    (el, [t, o]) => {
      ;(el.closest('.vditor-reset') as HTMLElement).focus()
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent?.indexOf(t as string) ?? -1
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(n, i + (o as number))
        getSelection()?.removeAllRanges()
        getSelection()?.addRange(range)
        return
      }
      throw new Error(`找不到 ${t}`)
    },
    [text, offset] as const
  )
}

/** 打开 name，在 text 那一段后面回车，新的一段行首打 $$：还是两个普通的 $ */
async function dollarsAfter(name: string, text: string): Promise<void> {
  await open(name)
  await caret(editor(), text)
  await page.keyboard.press('Enter')
  await page.keyboard.type('$$')
  await expect(pendingDollars()).toHaveText('$$')
  await expect(mathBlocks()).toHaveCount(0)
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

/** 编辑区里现在的光标前后各几个字（同一个文字节点里） */
const around = (): Promise<string> =>
  page.evaluate(() => {
    const r = getSelection()?.getRangeAt(0)
    const t = r?.startContainer.textContent ?? ''
    return `${t.slice(0, r?.startOffset)}|${t.slice(r?.startOffset)}`
  })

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

test('行首打 $$ 还是两个普通的 $；接着打字变成公式块，字在里面（$$ / x+y / $$）', async () => {
  await dollarsAfter('type.md', 'aaa')
  await page.keyboard.type('x+y')
  await expect(pendingDollars()).toHaveCount(0)
  await expect(mathBlocks()).toHaveCount(1)
  await expect(mathBlocks().locator('code[data-type="math-block"]')).toHaveText('x+y')
  // 一下子换掉，没有过渡
  expect(await editor().evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
  await saved('type.md', 'aaa\n\n$$\nx+y\n$$\n')
})

test('$$ 后面按回车、空格再打字：一样变成公式块', async () => {
  await dollarsAfter('enter.md', 'aaa')
  await page.keyboard.press('Enter')
  await expect(mathBlocks()).toHaveCount(1)
  await page.keyboard.type('z')
  await saved('enter.md', 'aaa\n\n$$\nz\n$$\n')
  await dollarsAfter('space.md', 'aaa')
  await page.keyboard.press('Space')
  await expect(mathBlocks()).toHaveCount(1)
  await page.keyboard.type('q')
  await saved('space.md', 'aaa\n\n$$\nq\n$$\n')
})

test('$$ 后按 ← 再打字：光标在两个 $ 中间，是行内公式 $x$（字不会打到上一段里）', async () => {
  await dollarsAfter('inline.md', 'aaa')
  await page.keyboard.press('ArrowLeft')
  expect(await around()).toBe('$|$')
  await expect(pendingDollars()).toHaveCount(1)
  await page.keyboard.type('x')
  await expect(mathBlocks()).toHaveCount(0)
  const inline = editor().locator('p').nth(1).locator('[data-type="inline-node"]')
  await expect(inline.locator('code[data-type="math-inline"]')).toHaveText('x')
  await expect(inline.locator('.vditor-ir__preview .katex')).toHaveCount(1)
  await expect(inline.locator('.katex-display')).toHaveCount(0)
  await expect(editor().locator('p').first()).toHaveText('aaa')
  await saved('inline.md', 'aaa\n\n$x$\n')
})

test('还只有 $$ 时光标离开这一段（点上一段）：变成空公式块，光标在点的地方', async () => {
  await dollarsAfter('leave.md', 'aaa')
  await editor().getByText('aaa').click()
  await expect(pendingDollars()).toHaveCount(0)
  await expect(mathBlocks()).toHaveCount(1)
  // 和原来打完 $$ 马上变成的一样：预览画好了
  await expect(mathBlocks().locator('.vditor-ir__preview')).toHaveAttribute('data-render', '1')
  await page.keyboard.press('End')
  await page.keyboard.type('Q')
  await saved('leave.md', 'aaaQ\n\n$$\n\n\n$$\n')
})

test('还只有 $$ 时 ⌘S：存成空公式块（没有落单的 $$ 行），编辑区里也变成公式块，光标在里面', async () => {
  await dollarsAfter('save.md', 'aaa')
  const unsaved = page.getByRole('tab', { name: 'save.md', exact: true }).locator('..').getByRole('img', { name: '未保存' })
  await expect(unsaved).toHaveCount(1)
  await saved('save.md', 'aaa\n\n$$\n\n\n$$\n')
  await expect(pendingDollars()).toHaveCount(0)
  await expect(mathBlocks()).toHaveCount(1)
  // 保存后不算有修改：Vditor 停顿后报告的内容也和存下来的一样，「未保存」不会再冒出来
  await expect(unsaved).toHaveCount(0)
  await page.waitForTimeout(1500)
  await expect(unsaved).toHaveCount(0)
  await page.keyboard.type('y')
  await saved('save.md', 'aaa\n\n$$\ny\n$$\n')
})

test('还只有 $$ 时编辑区失去焦点（点文件树）：变成空公式块', async () => {
  await dollarsAfter('blur.md', 'aaa')
  await page.getByRole('tree').getByText('blur.md', { exact: true }).click()
  await expect(pendingDollars()).toHaveCount(0)
  await expect(mathBlocks()).toHaveCount(1)
  await saved('blur.md', 'aaa\n\n$$\n\n\n$$\n')
})

test('还只有 $$ 时切到别的标签：变成空公式块，切回来保存也是', async () => {
  await open('tab-b.md')
  await dollarsAfter('tab-a.md', 'aaa')
  await page.getByRole('tab', { name: 'tab-b.md', exact: true }).click()
  await expect(editor()).toHaveText('bbb')
  await page.getByRole('tab', { name: 'tab-a.md', exact: true }).click()
  await expect(pendingDollars()).toHaveCount(0)
  await expect(mathBlocks()).toHaveCount(1)
  await saved('tab-a.md', 'aaa\n\n$$\n\n\n$$\n')
})

test('列表项的行首：一样先不变，接着打字变成公式块；按 ← 再打字是行内公式', async () => {
  await dollarsAfter('list.md', 'item')
  await expect(editor().locator('li').nth(1)).toHaveText('$$')
  await page.keyboard.type('q')
  await expect(editor().locator('li [data-type="math-block"].vditor-ir__node')).toHaveCount(1)
  await saved('list.md', '- item\n- $$\n  q\n  $$\n')
  await dollarsAfter('list-inline.md', 'item')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('x')
  await expect(editor().locator('li').nth(1).locator('.vditor-ir__preview .katex')).toHaveCount(1)
  await saved('list-inline.md', '- item\n- $x$\n')
})

test('引用里的行首：一样先不变，接着打字变成公式块；离开时变成空公式块', async () => {
  await dollarsAfter('quote.md', 'quote')
  await page.keyboard.type('q')
  await saved('quote.md', '> quote\n>\n> $$\n> q\n> $$\n')
  await dollarsAfter('quote-leave.md', 'quote')
  await editor().getByText('after').click()
  await expect(pendingDollars()).toHaveCount(0)
  await expect(editor().locator('blockquote [data-type="math-block"].vditor-ir__node')).toHaveCount(1)
  await saved('quote-leave.md', '> quote\n>\n> $$\n>\n>\n> $$\n\nafter\n')
})

test('⇧↵ 换出的下一行行首：一样先不变，接着打字变成公式块（和原来一样分成两段）', async () => {
  await open('break.md')
  await caret(editor(), 'aaa')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('$$')
  await expect(pendingDollars()).toHaveCount(1)
  await expect(pendingDollars().locator('br')).toHaveCount(1)
  await expect(mathBlocks()).toHaveCount(0)
  await page.keyboard.type('q')
  await expect(mathBlocks()).toHaveCount(1)
  await saved('break.md', 'aaa\n\n$$\nq\n$$\n')
})

test('段落中间打的 $$ 照旧是字；粘贴的 $$ 照旧马上变成公式块', async () => {
  await open('middle.md')
  await caret(editor(), 'aaa')
  await page.keyboard.type(' $$')
  await expect(mathBlocks()).toHaveCount(0)
  await expect(pendingDollars()).toHaveCount(0)
  await saved('middle.md', 'aaa $$\n')
  await open('paste.md')
  await caret(editor(), 'aaa')
  await page.keyboard.press('Enter')
  await editor().evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', '$$')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(mathBlocks()).toHaveCount(1)
  await expect(pendingDollars()).toHaveCount(0)
  await page.keyboard.type('p')
  await expect.poll(async () => (await page.keyboard.press('Meta+S'), file('paste.md'))).toMatch(/^aaa\n\n+\$\$\np\n\$\$\n$/)
})

test('输入法：正在输入时的按键不变成公式块，上屏的字在公式块里', async () => {
  await dollarsAfter('ime.md', 'aaa')
  // 输入法正在输入（isComposing、keyCode 229）的按键不管
  await editor().evaluate((el) => {
    const fire = (init: KeyboardEventInit & { keyCode: number }): void => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true, cancelable: true, ...init }))
    }
    fire({ isComposing: true, keyCode: 229 })
    fire({ keyCode: 229 })
  })
  await expect(pendingDollars()).toHaveText('$$')
  await expect(mathBlocks()).toHaveCount(0)
  // 真的输入一个字：拼音 ni 上屏成「你」
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
  await cdp.send('Input.insertText', { text: '你' })
  await expect(mathBlocks()).toHaveCount(1)
  await expect(mathBlocks().locator('code[data-type="math-block"]')).toHaveText('你')
  await saved('ime.md', 'aaa\n\n$$\n你\n$$\n')
})

test('撤销：先撤回到两个普通的 $（还能接着打字变成公式块），再撤掉 $$；重做回来', async () => {
  await open('undo.md')
  // Vditor 打开后要停顿 800ms 才记下打开时的样子；每一步也停一下，各记一步
  await page.waitForTimeout(1000)
  await caret(editor(), 'aaa')
  await page.keyboard.press('Enter')
  await page.keyboard.type('$$')
  await expect(pendingDollars()).toHaveCount(1)
  await page.waitForTimeout(1000)
  await page.keyboard.type('x')
  await expect(mathBlocks()).toHaveCount(1)
  await page.waitForTimeout(1000)
  await page.keyboard.press('Meta+Z')
  await expect(mathBlocks()).toHaveCount(0)
  await expect(pendingDollars()).toHaveText('$$')
  expect(await around()).toBe('$$|')
  await page.keyboard.press('Meta+Z')
  await expect(pendingDollars()).toHaveCount(0)
  await expect(editor()).toHaveText('aaa')
  await page.keyboard.press('Shift+Meta+Z')
  await expect(pendingDollars()).toHaveText('$$')
  await page.keyboard.press('Shift+Meta+Z')
  await expect(mathBlocks()).toHaveCount(1)
  await saved('undo.md', 'aaa\n\n$$\nx\n$$\n')
})

test('打了 $$ 没接着打字就离开、保存：别的块一个字节都不变，段落里本来就有的 $$ 行不动', async () => {
  await dollarsAfter('keep.md', 'last')
  await editor().getByText('last').click()
  await expect(mathBlocks()).toHaveCount(1)
  await saved('keep.md', `${FILES['keep.md']}\n$$\n\n\n$$\n`)
})

test('还只有 $$ 时点「全部替换」（焦点留在编辑区，替换的块多、整篇重画）：后面的段落不被吞进公式块，$$ 变成空公式块', async () => {
  await open('replace-all.md')
  await caret(editor(), 'aaa')
  await page.keyboard.press('Meta+Alt+F')
  const bar = page.getByRole('search', { name: '查找和替换' })
  await bar.getByRole('textbox', { name: '查找' }).fill('foo')
  await bar.getByRole('textbox', { name: '替换为' }).fill('bar')
  await expect(bar.getByRole('status')).toHaveText('1/25')
  await caret(editor(), 'aaa')
  await page.keyboard.press('Enter')
  await page.keyboard.type('$$')
  await expect(pendingDollars()).toHaveText('$$')
  // 点按钮时焦点留在编辑区（FindBar 的 keepFocus），没有失去焦点
  await bar.getByRole('button', { name: '全部替换' }).click()
  await expect(bar.getByRole('status')).toHaveText('已替换 25 处')
  await expect(editor().locator('p', { hasText: /^bar 24$/ })).toHaveCount(1)
  await expect(pendingDollars()).toHaveCount(0)
  await expect(mathBlocks()).toHaveCount(1)
  await expect(mathBlocks().locator('code[data-type="math-block"]')).toHaveText(/^\s*$/)
  await saved('replace-all.md', `aaa\n\n$$\n\n\n$$\n\n${Array.from({ length: 25 }, (_, i) => `bar ${i}`).join('\n\n')}\n`)
  await bar.getByRole('textbox', { name: '查找' }).press('Escape')
  await expect(bar).toHaveCount(0)
})

test('$$ 后面的字没经过正常的按键进来（输入法直接上屏的 “，拖进来的字）：一样变成公式块，存下来没有 $$“ 这样的行', async () => {
  await dollarsAfter('ime-quote.md', 'aaa')
  // 输入法直接上屏标点：keydown 是 229，没有输入法的组合事件；Vditor 看到 “ ‘ 《 不重画
  await editor().evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', keyCode: 229, bubbles: true, cancelable: true })))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.insertText', { text: '“' })
  await expect(mathBlocks()).toHaveCount(1)
  await expect(mathBlocks().locator('code[data-type="math-block"]')).toHaveText('“')
  await editor().getByText('bbb').click()
  await saved('ime-quote.md', 'aaa\n\n$$\n“\n$$\n\nbbb\n')
  // 从别的程序拖进来的纯文字（insertFromDrop，Vditor 也不重画）
  await dollarsAfter('drop.md', 'aaa')
  await editor().evaluate((el) => {
    getSelection()?.getRangeAt(0).insertNode(document.createTextNode('x'))
    el.dispatchEvent(new InputEvent('input', { inputType: 'insertFromDrop', bubbles: true }))
  })
  await expect(mathBlocks()).toHaveCount(1)
  await expect(mathBlocks().locator('code[data-type="math-block"]')).toHaveText('x')
  await editor().getByText('bbb').click()
  await saved('drop.md', 'aaa\n\n$$\nx\n$$\n\nbbb\n')
})

/** 打开 name、在 aaa 后面回车打 $$，切到 tab-b.md 再切回来，焦点回到编辑区（不是点进来的：放回记着的光标）：光标在空公式块里，不在藏起来的 $$ 里 */
async function backFromTab(name: string): Promise<void> {
  await open('tab-b.md')
  await dollarsAfter(name, 'aaa')
  await page.getByRole('tab', { name: 'tab-b.md', exact: true }).click()
  await expect(editor()).toHaveText('bbb')
  await page.getByRole('tab', { name, exact: true }).click()
  await expect(mathBlocks()).toHaveCount(1)
  await editor().focus()
  expect(
    await page.evaluate(() => {
      const at = getSelection()?.getRangeAt(0).startContainer
      return !!(at instanceof Element ? at : at?.parentElement)?.closest('code[data-type="math-block"]')
    })
  ).toBe(true)
}

test('还只有 $$ 时切到别的标签再回来、焦点回到编辑区：光标在空公式块里，回车、退格、⇧↵ 再打字和原来一样', async () => {
  await backFromTab('refocus-enter.md')
  await page.keyboard.press('Enter')
  await page.keyboard.type('k')
  await saved('refocus-enter.md', 'aaa\n\n$$\nk\n$$\n\nccc\n')
  // 退格：空公式块去掉，字打在空了的那一段里（不是上一段的最后）
  await backFromTab('refocus-back.md')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('k')
  await expect(editor().locator('p').first()).toHaveText('aaa')
  await saved('refocus-back.md', 'aaa\n\nk\n\nccc\n')
  await backFromTab('refocus-break.md')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('k')
  await saved('refocus-break.md', 'aaa\n\n$$\nk\n$$\n\nccc\n')
})

test('⇧↵ 换出的 $$ 还没变成公式块时回到上一行改字：还是两个 $，离开这一段后变成空公式块，别处打的字不会跳进公式块', async () => {
  await open('break-up.md')
  await caret(editor(), 'aaa')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('$$')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('b')
  await expect(pendingDollars()).toHaveCount(1)
  await expect(mathBlocks()).toHaveCount(0)
  await editor().getByText('ccc').click()
  await page.keyboard.press('End')
  await page.keyboard.type('ZW')
  await expect(editor().locator('p').last()).toHaveText('cccZW')
  await expect(mathBlocks()).toHaveCount(1)
  expect(await editor().evaluate((el) => el.querySelectorAll('wbr').length)).toBe(0)
  await saved('break-up.md', 'aaba\n\n$$\n\n\n$$\n\ncccZW\n')
})
