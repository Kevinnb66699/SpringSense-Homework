// 编辑器在块的开头按退格、回车，⌘B / ⌘I / ⌘K（离线）：每一项都看保存后的文件（逐字节）。
// 代码块（公式块）原文的最开头按退格：有内容时什么都不做（``` 和语言、代码都不变），空的代码块照旧删掉；
// 标题最开头按回车：标题前面多一个空行，标题不变、光标还在标题的字前面（下一行是 === 的标题也是；它的字最后按回车是后面新的一段）；
// 子列表里空的一项按回车：减少一级缩进，列表还是紧凑的，最外层的照旧退出列表；
// ⌘B / ⌘I 没选中文字、光标在词中间：加在整个词上（连着的汉字算一个词），光标不动，再按一次去掉；在词的边上照旧插一对空记号，
// 没打字就离开、按了回车、退格、Tab、⌥⌘2 等别的键、保存时不存；
// ⌘K 选中了文字：选中地址的占位 https://，打字、粘贴网址就换掉它；选中的是网址时直接当地址；
// 「源码 + 预览」里 ⌘B 的词、⌘K 一样
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const FILES: Record<string, string> = {
  'code.md': 'before\n\n```py\ndef f():\n    return 1\n```\n\nafter\n',
  'code-empty.md': 'before\n\n```py\n```\n\nafter\n',
  'math.md': 'para\n\n$$\nx^2\n$$\n',
  'heading.md': 'para\n\n## Title\n',
  'heading-first.md': '## Title\n\nbody\n',
  'setext.md': 'para\n\nIntro\n=====\n',
  'setext-end.md': 'para\n\nIntro\n=====\n',
  'setext-long.md': 'Long title\n---\n\nbody\n',
  'nested.md': '- a\n  - b\n- c\n',
  'nested-mid.md': '- a\n  - b\n  - c\n',
  'nested-deep.md': '- a\n  - b\n    - c\n',
  'nested-ol.md': '1. a\n   1. b\n2. c\n',
  'nested-task.md': '- [ ] a\n  - [ ] b\n',
  'top.md': '- a\n- b\n',
  'word.md': 'one two three\n',
  'word-cjk.md': '这是重点内容，后面还有\n',
  'word-i.md': 'one two three\n',
  'marks.md': 'one two three\n',
  'marks-leave.md': 'one two three\n',
  'marks-save.md': 'one two three\n',
  'marks-twice.md': 'one two three\n',
  'marks-enter.md': 'one two three\n',
  'marks-backspace.md': 'one two three\n',
  'marks-tab.md': '- a\n- b\n',
  'marks-heading.md': 'one two three\n',
  'toolbar.md': 'one two three\n',
  'link.md': 'one two three\n',
  'link-paste.md': 'alpha beta gamma\n',
  'link-url.md': 'see https://example.com now\n',
  'link-none.md': 'one two three\n',
  'src-bold.md': 'one two three\n',
  'src-link.md': 'one two three\n\nsee https://example.com now\n'
}

const root = makeTempDir('editor-block-keys-')
let launched: LaunchedApp
let page: Page
let course: Course
let errors: string[] = []

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const selected = (): Promise<string> => page.evaluate(() => getSelection()?.toString() ?? '')
/** 编辑区里的字（零宽空格不算） */
const shown = (scope: Locator): Promise<string> => scope.evaluate((el) => (el.textContent ?? '').replaceAll('​', ''))

/** 在文件树里打开 assignment-01/name，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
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

/** 光标放到 el 里最开头 */
async function caretStart(el: Locator): Promise<void> {
  await el.evaluate((node) => {
    ;(node.closest('.vditor-reset') as HTMLElement).focus()
    const r = document.createRange()
    r.setStart(node, 0)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(r)
  })
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

/** 往光标那里粘贴 text（和系统的粘贴一样发 paste 事件，不碰真的剪贴板） */
async function paste(text: string): Promise<void> {
  await page.evaluate((t) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    const node = getSelection()?.anchorNode
    ;(node instanceof Element ? node : node?.parentElement)?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 按键\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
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

test('代码块原文的最开头按退格（⌥⌫、⌘⌫、Ctrl+⌫ 也是）：什么都不做，``` 和语言、代码一个字都不变', async () => {
  await open('code.md')
  const code = editor().locator('.vditor-ir__node[data-type="code-block"] pre.vditor-ir__marker--pre code')
  for (const key of ['Backspace', 'Alt+Backspace', 'Meta+Backspace', 'Control+Backspace']) {
    await caretStart(code)
    await page.keyboard.press(key)
    await expect(editor().locator('.vditor-ir__node[data-type="code-block"]')).toHaveCount(1)
    await expect(editor().locator('[data-type="code-block-info"]')).toHaveText(/py$/)
    expect(await shown(code)).toBe('def f():\n    return 1\n')
  }
  // 光标还在代码的最开头
  await page.keyboard.type('X')
  await saved('code.md', 'before\n\n```py\nXdef f():\n    return 1\n```\n\nafter\n')
})

test('空的代码块最开头按退格：照旧删掉这个块（变成一个空行）', async () => {
  await open('code-empty.md')
  await caretStart(editor().locator('.vditor-ir__node[data-type="code-block"] pre.vditor-ir__marker--pre code'))
  await page.keyboard.press('Backspace')
  await expect(editor().locator('.vditor-ir__node[data-type="code-block"]')).toHaveCount(0)
  await page.keyboard.type('X')
  await saved('code-empty.md', 'before\n\nX\n\nafter\n')
})

test('公式块原文的最开头按退格：公式块不变（$$ 不会被去掉）', async () => {
  await open('math.md')
  const math = editor().locator('.vditor-ir__node[data-type="math-block"] pre.vditor-ir__marker--pre code')
  await caretStart(math)
  await page.keyboard.press('Backspace')
  await expect(editor().locator('.vditor-ir__node[data-type="math-block"]')).toHaveCount(1)
  await page.keyboard.type('Y')
  await saved('math.md', 'para\n\n$$\nYx^2\n$$\n')
})

test('标题最开头按回车：标题前面多一个空行，标题不变、光标还在标题的字前面；空行上打的字是新的一段', async () => {
  await open('heading.md')
  await caret(editor().locator('h2'), 'Title', 0)
  await page.keyboard.press('Enter')
  await expect(editor().locator('h2')).toHaveCount(1)
  await expect(editor().locator(':scope > p')).toHaveCount(2)
  await page.keyboard.type('X')
  // 没打字的空行不存
  await saved('heading.md', 'para\n\n## XTitle\n')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('Y')
  await saved('heading.md', 'para\n\nY\n\n## XTitle\n')
})

test('第一行的标题、光标在「## 」前面按回车：一样，接着打的字在标题里', async () => {
  await open('heading-first.md')
  await caret(editor().locator('h2'), '## ', 0)
  await page.keyboard.press('Enter')
  await expect(editor().locator('h2')).toHaveCount(1)
  await page.keyboard.type('X')
  await saved('heading-first.md', '## XTitle\n\nbody\n')
})

test('下一行是 === 的标题（setext）最开头按回车：一样，标题前面多一个空行，接着打的字在标题的开头', async () => {
  await open('setext.md')
  await caret(editor().locator('h1'), 'Intro', 0)
  await page.keyboard.press('Enter')
  await expect(editor().locator('h1')).toHaveCount(1)
  await expect(editor().locator(':scope > p')).toHaveCount(2)
  await page.keyboard.type('X')
  // 下面的线 Lute 改成和标题一样长
  await saved('setext.md', 'para\n\nXIntro\n======\n')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('Y')
  await saved('setext.md', 'para\n\nY\n\nXIntro\n======\n')
})

test('setext 标题的字最后按回车：后面新的一段，标题不变；标题比下面的线长时，前几个字中间按回车照旧从光标处分开', async () => {
  await open('setext-end.md')
  await caret(editor().locator('h1'), 'Intro', 5)
  await page.keyboard.press('Enter')
  await page.keyboard.type('X')
  await saved('setext-end.md', 'para\n\nIntro\n=====\n\nX\n')
  await open('setext-long.md')
  await caret(editor().locator('h2'), 'Long', 2)
  await page.keyboard.press('Enter')
  await page.keyboard.type('X')
  await saved('setext-long.md', 'Lo\n--\n\nXng title\n---------\n\nbody\n')
})

test('子列表里空的一项按回车：减少一级缩进，成为上一级的一项，列表还是紧凑的', async () => {
  for (const [name, at, expected] of [
    ['nested.md', 'b', '- a\n  - b\n- X\n- c\n'],
    // 后面还有项：它们成为新的这一项的子列表
    ['nested-mid.md', 'b', '- a\n  - b\n- X\n  - c\n'],
    ['nested-deep.md', 'c', '- a\n  - b\n    - c\n  - X\n'],
    ['nested-ol.md', 'b', '1. a\n   1. b\n2. X\n3. c\n'],
    ['nested-task.md', 'b', '- [ ] a\n  - [ ] b\n- [ ] X\n']
  ] as const) {
    await open(name)
    await caret(editor(), at, 1)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('X')
    await saved(name, expected)
  }
})

test('最外层空的一项按回车：照旧退出列表', async () => {
  await open('top.md')
  await caret(editor(), 'b', 1)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('after')
  await saved('top.md', '- a\n- b\n\nafter\n')
})

test('⌘B 光标在词中间：加粗整个词，光标还在原来那个字前面；再按一次去掉', async () => {
  await open('word.md')
  await caret(editor(), 'two', 1)
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('strong')).toHaveText('two')
  await page.keyboard.type('Z')
  await saved('word.md', 'one **tZwo** three\n')
  // Vditor 看光标在加粗里（工具条的「加粗」亮着）再按就是去掉
  await expect.poll(() => editor().evaluate((el) => el.closest('.vditor')?.querySelector('.vditor-toolbar [data-type="bold"]')?.classList.contains('vditor-menu--current'))).toBe(true)
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('strong')).toHaveCount(0)
  await page.keyboard.type('Q')
  await saved('word.md', 'one tZQwo three\n')
})

test('⌘B 在连着的汉字中间：整串汉字算一个词；⌘I 一样加在整个词上', async () => {
  await open('word-cjk.md')
  await caret(editor(), '重点', 1)
  await page.keyboard.press('Meta+B')
  await expect(editor().locator('strong')).toHaveText('这是重点内容')
  await saved('word-cjk.md', '**这是重点内容**，后面还有\n')
  await open('word-i.md')
  await caret(editor(), 'three', 2)
  await page.keyboard.press('Meta+I')
  await expect(editor().locator('em')).toHaveText('three')
  await page.keyboard.type('Z')
  await saved('word-i.md', 'one two *thZree*\n')
})

test('⌘B 在词的边上：照旧插一对空的 **，接着打的字是加粗的', async () => {
  await open('marks.md')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await page.keyboard.type('X')
  await expect(editor().locator('strong')).toHaveText('X')
  await saved('marks.md', 'one two three**X**\n')
})

test('⌘B / ⌘I 插的空记号没打字就离开：去掉，不存「****」「**」', async () => {
  await open('marks-leave.md')
  const p = editor().locator('p')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await expect.poll(() => shown(p)).toBe('one two three****')
  await page.keyboard.press('Home')
  await expect.poll(() => shown(p)).toBe('one two three')
  await caret(editor(), 'two', 3)
  await page.keyboard.press('Meta+I')
  await expect.poll(() => shown(p)).toBe('one two** three')
  await caret(editor(), 'one', 0)
  await expect.poll(() => shown(p)).toBe('one two three')
  await page.keyboard.type('A')
  await saved('marks-leave.md', 'Aone two three\n')
})

test('空记号还在、光标在中间时保存：文件里没有「****」，接着打字照样加粗', async () => {
  await open('marks-save.md')
  await caret(editor(), 'one', 0)
  await page.keyboard.type('A')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await expect.poll(() => shown(editor().locator('p'))).toBe('Aone two three****')
  await saved('marks-save.md', 'Aone two three\n')
  await page.keyboard.type('X')
  await saved('marks-save.md', 'Aone two three**X**\n')
})

test('空记号中间再按一次 ⌘B：去掉', async () => {
  await open('marks-twice.md')
  const p = editor().locator('p')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await expect.poll(() => shown(p)).toBe('one two three****')
  await page.keyboard.press('Meta+B')
  await expect.poll(() => shown(p)).toBe('one two three')
  await page.keyboard.type('X')
  await saved('marks-twice.md', 'one two threeX\n')
})

test('空记号还没打字就按回车：先去掉记号，新的一段里不带「**」', async () => {
  await open('marks-enter.md')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await expect.poll(() => shown(editor().locator('p'))).toBe('one two three****')
  await page.keyboard.press('Enter')
  await page.keyboard.type('X')
  await saved('marks-enter.md', 'one two three\n\nX\n')
})

test('空记号还没打字就按退格：只去掉记号（和没按 ⌘B 一样），前面的字不删', async () => {
  await open('marks-backspace.md')
  const p = editor().locator('p')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await expect.poll(() => shown(p)).toBe('one two three****')
  await page.keyboard.press('Backspace')
  await expect.poll(() => shown(p)).toBe('one two three')
  await page.keyboard.type('X')
  await saved('marks-backspace.md', 'one two threeX\n')
})

test('空记号还没打字就按 Tab（列表里缩进）、⌥⌘2（变成标题）：先去掉记号，重画之后不留「****」', async () => {
  await open('marks-tab.md')
  await caret(editor(), 'b', 1)
  await page.keyboard.press('Meta+B')
  await page.keyboard.press('Tab')
  await saved('marks-tab.md', '- a\n  - b\n')
  await page.keyboard.type('X')
  await saved('marks-tab.md', '- a\n  - bX\n')
  await open('marks-heading.md')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+B')
  await page.keyboard.press('Meta+Alt+Digit2')
  await saved('marks-heading.md', '## one two three\n')
  await page.keyboard.type('X')
  await saved('marks-heading.md', '## one two threeX\n')
})

test('工具条的「加粗」和 ⌘B 一样：光标在词里加整个词，空的 ** 没打字就离开不存', async () => {
  await open('toolbar.md')
  const bold = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).getByRole('button', { name: '加粗' })
  const p = editor().locator('p')
  await caret(editor(), 'one', 2)
  await bold.click()
  await expect(editor().locator('strong')).toHaveText('one')
  await caret(editor(), 'three', 5)
  await bold.click()
  await expect.poll(() => shown(p)).toBe('**one** two three****')
  await caret(editor(), 'two', 0)
  await expect.poll(() => shown(p)).toBe('**one** two three')
  await saved('toolbar.md', '**one** two three\n')
})

test('⌘K 选中了文字：选中地址的占位 https://，打的网址换掉它', async () => {
  await open('link.md')
  await caret(editor(), 'two', 0, 3)
  await page.keyboard.press('Meta+K')
  await expect.poll(selected).toBe('https://')
  await page.keyboard.type('https://example.com')
  await saved('link.md', 'one [two](https://example.com) three\n')
})

test('⌘K 选中了文字后粘贴网址：换掉占位，不会变成 https://https://', async () => {
  await open('link-paste.md')
  await caret(editor(), 'beta', 0, 4)
  await page.keyboard.press('Meta+K')
  await expect.poll(selected).toBe('https://')
  await paste('https://example.com/page')
  await saved('link-paste.md', 'alpha [beta](https://example.com/page) gamma\n')
})

test('⌘K 选中的是网址：直接当地址，选中链接的字（可以接着打字换个说法）', async () => {
  await open('link-url.md')
  await caret(editor(), 'https://example.com', 0, 'https://example.com'.length)
  await page.keyboard.press('Meta+K')
  await expect.poll(selected).toBe('https://example.com')
  await expect(editor().locator('.vditor-ir__marker--link')).toHaveText('https://example.com')
  await page.keyboard.type('site')
  await saved('link-url.md', 'see [site](https://example.com) now\n')
})

test('⌘K 没选中文字：照旧，光标在 [] 里先写链接的字', async () => {
  await open('link-none.md')
  await caret(editor(), 'three', 5)
  await page.keyboard.press('Meta+K')
  await page.keyboard.type('u')
  await saved('link-none.md', 'one two three[u](https://)\n')
})

/** CodeMirror 的 EditorView：测试里从 .cm-content 上取（el.cmTile.root.view） */
interface CmView {
  state: { doc: { toString(): string }; selection: { main: { anchor: number; head: number } } }
  dispatch(spec: unknown): void
  focus(): void
}
type CmContent = Element & { cmTile: { root: { view: CmView } } }
const source = (): Locator => page.locator('.cm-content').filter({ visible: true }).first()
const sourceText = (): Promise<string> => source().evaluate((el) => (el as unknown as CmContent).cmTile.root.view.state.doc.toString())
/** 原文里选中 text 的第 from 到 to 个字（to 不给时是光标） */
async function sourceSelect(text: string, from: number, to = from): Promise<void> {
  await source().evaluate(
    (el, [t, a, b]) => {
      const view = (el as unknown as CmContent).cmTile.root.view
      const i = view.state.doc.toString().indexOf(t as string)
      if (i < 0) throw new Error(`找不到 ${t}`)
      view.dispatch({ selection: { anchor: i + (a as number), head: i + (b as number) } })
      view.focus()
    },
    [text, from, to] as const
  )
}
const sourceSelected = (): Promise<string> =>
  source().evaluate((el) => {
    const view = (el as unknown as CmContent).cmTile.root.view
    const { anchor, head } = view.state.selection.main
    return view.state.doc.toString().slice(Math.min(anchor, head), Math.max(anchor, head))
  })

test('「源码 + 预览」：⌘B 光标在词中间加粗整个词，光标不动，再按一次去掉', async () => {
  await open('src-bold.md')
  const toolbar = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
  await toolbar.getByRole('button', { name: '源码 + 预览', exact: true }).click()
  await expect(source()).toBeVisible()
  await sourceSelect('two', 1)
  await page.keyboard.press('Meta+B')
  await expect.poll(sourceText).toBe('one **two** three\n')
  await page.keyboard.type('Z')
  await expect.poll(sourceText).toBe('one **tZwo** three\n')
  await page.keyboard.press('Meta+B')
  await page.keyboard.type('Q')
  await saved('src-bold.md', 'one tZQwo three\n')
})

test('「源码 + 预览」：⌘K 和即时渲染一样选中地址的占位；选中的是网址时直接当地址', async () => {
  await open('src-link.md')
  await expect(source()).toBeVisible()
  await sourceSelect('two', 0, 3)
  await page.keyboard.press('Meta+K')
  await expect.poll(sourceSelected).toBe('https://')
  await page.keyboard.type('https://example.com')
  await sourceSelect('https://example.com now', 0, 'https://example.com'.length)
  await page.keyboard.press('Meta+K')
  await expect.poll(sourceSelected).toBe('https://example.com')
  await page.keyboard.type('site')
  await saved('src-link.md', 'one [two](https://example.com) three\n\nsee [site](https://example.com) now\n')
})
