// Markdown 编辑器的查找、替换（离线，useFindReplace / vditorFind.ts）：⌘F 打开查找栏、选中的字预填，计数「n/m」，↵ / ⇧↵ 到头了接着另一头，
// 高亮用 CSS.highlights、Esc 关闭后去掉、焦点回到编辑区选中当前匹配；藏起来的 **、#、链接地址不算，跨过加粗的字算，公式源码里的匹配展开公式；
// 正则写错了不出错，$1 分组替换；替换、全部替换之后 ⌘Z 一步撤回（查找栏里、编辑区里都行），保存的文件对，别处的硬换行一个字节都不变；
// 输入法正在输入时的回车不跳；切到别的标签去掉高亮；代码编辑器的查找面板是中文的。截图：只有查找、连替换，浅色、深色。
// 刚从文件树、标签打开文件时 ⌘F 也管；全部替换很多处时整篇重画一次（不卡）；替换后接着找替换成的字后面那一处；反斜杠转义换掉后不留 \；
// 查找栏盖住第一行时当前匹配滚到它下面，窄窗口里两个输入框一样宽。
// 动画：查找栏滑进来 / 淡出（关上后放完才拿掉，焦点马上回到编辑区），替换那一行展开 / 收起（收起时替换框不能聚焦），换到另一处时平滑地滚过去、当前匹配闪一下，
// 代码编辑器的查找面板滑下来 / 收回去；系统设置了「减少动态效果」时都直接变、过渡时长为 0。
// 平滑地滚着时 Esc、往回换一处、切走再切回来，最后都停在看得见的地方；宽表格横着滚完再闪；打开、关上到一半又反过来时（代码编辑器的查找面板）接着现在的样子动；
// 查找栏还在打开时 ⌥⌘F 替换那一行照样展开；重新载入时接上的查找栏不重放打开的动画；「已替换 n 处」每次全部替换都淡入、切回标签不重放
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const FIND_MD = [
  '# 标题 apple',
  '',
  '普通**粗体**文字 apple Apple',
  '',
  '[链接](https://apple.example.com) 和 `apple()`',
  '',
  '- 列表 apple',
  '',
  '| 列 | 值 |',
  '| - | - |',
  '| apple | 1 |',
  '',
  '```js',
  'let apple = 1',
  '```',
  '',
  '$$',
  'apple^2',
  '$$',
  ''
].join('\n')

/** 600 段（每 10 段一个公式块）、1140 处 apple，开头一个硬换行 */
const BIG_MD = 'x  \ny\n\n' + Array.from({ length: 600 }, (_, i) => (i % 10 === 9 ? `$$\napple^${i}\n$$\n` : `第 ${i} 段 apple 文字 apple\n`)).join('\n')

const FILES = {
  'find.md': FIND_MD,
  'all.md': FIND_MD,
  'regex.md': '第 3-5 题，第 7-9 题\n\nf(x) 和 fx\n\nx  \ny\n',
  'big.md': BIG_MD,
  'next.md': 'x apple y apple\n\nz apple\n\n2\\*3 = 6\n',
  'top.md': '# 第一题 banana\n\n正文\n',
  'replace.md': 'apple one\n\nhard  \nbreak line\n\n**apple** two\n\napple three\n',
  'ime.md': 'ime apple apple\n',
  // 全部替换 + 只重写改了的块（markdownBlocks）：替换到的几段都写进去，别的块（对不齐的表格、指向中文文件名的链接、硬换行）一个字节不变
  'blocks.md': '# 题目\n\napple 第一段\n\n|列|值|\n|-|-|\n|a|1|\n\n见 [链式法则](链式法则.md)\n\n第二段 apple\n\n硬换行  \n下一行\n\n- 列表 apple\n',
  // ⇧↵ 换行后的一整行全部替换成空的：几段（列表项也是）各一块重画；25 段（多于 20 块）整篇重画一次
  'emptied.md': 'Ans:  \nfoo\n\nAns:  \nfoo\n\n- item  \n  foo\n- other\n\nend para\n',
  'emptied-many.md': Array.from({ length: 25 }, (_, i) => `Ans ${i}:  \nfoo\n`).join('\n'),
  // 比编辑区宽的表格：第一列和最后一列各一处 zebra
  'wide.md':
    '开头\n\n| A | B | C | D | E | F | G | H |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n' +
    '| zebra | `assignment-3/models/distilgpt2-sft-run-01` | `--learning-rate-schedule` | `--warmup-steps-of-model` | `--gradient-accumulation` | `--max-length-of-input` | `--eval-every-n-steps` | zebra |\n',
  'reload.md': 'reload apple\n',
  'notice.md': 'apple apple apple\n',
  'main.py': 'x = 1\nprint(x)\n'
}

const root = makeTempDir('find-replace-')
let launched: LaunchedApp
let page: Page
let course: Course
const errors: string[] = []

const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const file = (name: string): string => readFileSync(join(course.localPath, 'assignment-01', name), 'utf8')
const bar = (): Locator => page.getByRole('search', { name: '查找和替换' })
const findInput = (): Locator => bar().getByRole('textbox', { name: '查找' })
const replaceInput = (): Locator => bar().getByRole('textbox', { name: '替换为' })
const status = (): Locator => bar().getByRole('status')
const focused = (l: Locator): Promise<boolean> => l.evaluate((el) => document.activeElement === el)
/** 高亮里有几处（没有这个高亮是 -1） */
const highlights = (name = 'ss-md-find'): Promise<number> => page.evaluate((n) => CSS.highlights.get(n)?.size ?? -1, name)
/** 当前匹配的高亮：字、开头和结尾所在的文本节点 */
const currentHighlight = (): Promise<{ text: string; start: string; end: string } | null> =>
  page.evaluate(() => {
    const [r] = [...(CSS.highlights.get('ss-md-find-current') ?? [])] as Range[]
    return r ? { text: r.toString(), start: r.startContainer.textContent ?? '', end: r.endContainer.textContent ?? '' } : null
  })

/** 标签上的「未保存」圆点 */
const dirtyDot = (name: string): Locator => page.getByRole('tab', { name, exact: true }).locator('..').getByRole('img', { name: '未保存' })

/** 在文件树里打开 assignment-01/name */
async function openTab(name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
}

/** 打开 md，等编辑器渲染好 */
async function open(name: string): Promise<void> {
  await openTab(name)
  await expect(editor()).toBeVisible()
}

/**
 * 光标放到 scope 里含 text 的文字第 offset 个字前；length：再往后选中这么多字。
 * 字可能分在几个相邻的文本节点里（Vditor 记撤销时在光标处插入又删掉一个标记，会把文本节点分开）
 */
async function caret(scope: Locator, text: string, offset: number, length = 0): Promise<void> {
  await scope.evaluate(
    (el, [t, o, len]) => {
      ;(el.closest('.vditor-reset') as HTMLElement).focus()
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
      const i = nodes.map((n) => n.data).join('').indexOf(t as string)
      if (i < 0) throw new Error(`找不到 ${t}`)
      /** 连起来的字里第 at 个字 → 文本节点和位置 */
      const point = (at: number): [Text, number] => {
        for (const n of nodes) {
          if (at <= n.data.length) return [n, at]
          at -= n.data.length
        }
        throw new Error(`超出 ${t}`)
      }
      const range = document.createRange()
      range.setStart(...point(i + (o as number)))
      range.setEnd(...point(i + (o as number) + (len as number)))
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
    },
    [text, offset, length] as const
  )
}

/** ⌘S 保存，等文件内容变成 expected */
async function saved(name: string, expected: string): Promise<void> {
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file(name)).toBe(expected)
}

/** 查找栏开着时设查找的字（替换掉原来的），等计数变成 expected */
async function search(query: string, expected: string | RegExp): Promise<void> {
  await findInput().fill(query)
  await expect(status()).toHaveText(expected)
}

interface AnimateCall {
  /** 动画目标的 class */
  cls: string
  /** 关键帧里的属性 */
  keys: string[]
  /** 目标点不点得到 */
  inert: boolean
}

/** 开始记下页面里 Element.animate 的调用（当前匹配闪一下、代码编辑器的查找面板用它；放得很快，事后查记录不怕错过） */
async function recordAnimate(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __ssAnimate?: AnimateCall[]; __ssAnimateOrig?: Element['animate'] }
    w.__ssAnimate = []
    if (w.__ssAnimateOrig) return
    const orig = (w.__ssAnimateOrig = Element.prototype.animate)
    Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null, opts?: number | KeyframeAnimationOptions) {
      const keys = Array.isArray(frames) ? [...new Set(frames.flatMap((f) => Object.keys(f)))].filter((k) => k !== 'offset' && k !== 'easing').sort() : []
      w.__ssAnimate!.push({ cls: this.className.toString(), keys, inert: (this as HTMLElement).inert })
      return orig.call(this, frames, opts)
    }
  })
}
const animateCalls = (): Promise<AnimateCall[]> => page.evaluate(() => (window as unknown as { __ssAnimate: AnimateCall[] }).__ssAnimate)
async function stopRecordAnimate(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __ssAnimateOrig?: Element['animate'] }
    if (w.__ssAnimateOrig) Element.prototype.animate = w.__ssAnimateOrig
    delete w.__ssAnimateOrig
  })
}

/** 编辑区看得见的地方（上面躲开查找栏）里有没有当前匹配的高亮 / 选区 */
const inView = (what: 'current' | 'selection'): Promise<boolean> =>
  page.evaluate((w) => {
    const ed = [...document.querySelectorAll<HTMLElement>('.vditor-ir .vditor-reset')].find((e) => e.checkVisibility())!
    const sel = getSelection()
    const r = w === 'current' ? ([...(CSS.highlights.get('ss-md-find-current') ?? [])] as Range[])[0] : sel?.rangeCount ? sel.getRangeAt(0) : null
    if (!r) return false
    const b = r.getBoundingClientRect()
    const box = ed.getBoundingClientRect()
    const bar = [...document.querySelectorAll('[role="search"]')].find((e) => e.checkVisibility())
    return b.top >= (bar ? bar.getBoundingClientRect().bottom : box.top) && b.bottom <= box.bottom
  }, what)
/** 编辑区停下来了（隔 300ms scrollTop 没变） */
const settled = (): Promise<boolean> =>
  editor().evaluate(async (el) => {
    const at = el.scrollTop
    await new Promise((r) => setTimeout(r, 300))
    return el.scrollTop === at
  })
/** 页面里发的按键 */
interface Key {
  key: string
  code: string
  shiftKey?: boolean
  metaKey?: boolean
  altKey?: boolean
}
/** 在页面里接连按 keys（中间隔一帧：前一个开始的平滑滚动这时刚开始滚） */
const pressQuick = (...keys: Key[]): Promise<void> =>
  page.evaluate(async (ks) => {
    for (const [i, k] of ks.entries()) {
      if (i) await new Promise((r) => requestAnimationFrame(r))
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...k }))
    }
  }, keys)
const SHIFT_ENTER: Key = { key: 'Enter', code: 'Enter', shiftKey: true }

/** 正则开关（查找栏里的 .* 按钮） */
async function setRegex(on: boolean): Promise<void> {
  const btn = bar().getByRole('button', { name: '正则表达式' })
  if ((await btn.getAttribute('aria-pressed')) !== String(on)) await btn.click()
  await expect(btn).toHaveAttribute('aria-pressed', String(on))
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 查找\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`assignment-01/${name}`, text])))
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  page.on('pageerror', (e) => errors.push(e.message))
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test('⌘F：选中的字预填、计数 n/m；↵ / ⇧↵ 到头了接着另一头；所有匹配和当前匹配用 CSS.highlights 高亮；Esc 去掉高亮，焦点回到编辑区选中当前匹配', async () => {
  await open('find.md')
  // 选中段落里的 apple（前面还有标题里的一处）
  await caret(editor().locator('p').filter({ hasText: '普通' }), 'apple', 0, 5)
  await page.keyboard.press('Meta+F')
  await expect(bar()).toBeVisible()
  await expect(replaceInput()).toHaveCount(0)
  await expect(findInput()).toHaveValue('apple')
  expect(await focused(findInput())).toBe(true)
  expect(await findInput().evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 5])
  // 标题、段落两处（不区分大小写）、行内代码、列表、表格、代码块、公式源码；链接地址里的不算
  await expect(status()).toHaveText('2/8')
  expect(await highlights()).toBe(8)
  expect(await highlights('ss-md-find-current')).toBe(1)
  // 当前匹配是选中的那一处（段落里的，不是标题里的）
  expect(await currentHighlight()).toEqual({ text: 'apple', start: expect.stringContaining('apple Apple'), end: expect.stringContaining('apple Apple') })
  const seen: string[] = []
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Enter')
    seen.push((await status().textContent()) ?? '')
  }
  expect(seen).toEqual(['3/8', '4/8', '5/8', '6/8', '7/8', '8/8', '1/8'])
  await page.keyboard.press('Shift+Enter')
  await expect(status()).toHaveText('8/8')
  // 最后一处在公式块的源码里：平时藏着，当前匹配在这里时展开
  await expect(editor().locator('div.vditor-ir__node[data-type="math-block"]')).toHaveClass(/vditor-ir__node--expand/)
  expect((await currentHighlight())?.text).toBe('apple')
  await bar().getByRole('button', { name: '下一个（↵）' }).click()
  await expect(status()).toHaveText('1/8')
  await expect(editor().locator('div.vditor-ir__node[data-type="math-block"]')).not.toHaveClass(/vditor-ir__node--expand/)
  // 点按钮不把焦点从查找框拿走
  expect(await focused(findInput())).toBe(true)
  await page.keyboard.press('Enter')
  await expect(status()).toHaveText('2/8')
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  expect(await highlights()).toBe(-1)
  expect(await highlights('ss-md-find-current')).toBe(-1)
  expect(await editor().evaluate((el) => document.activeElement === el)).toBe(true)
  expect(
    await page.evaluate(() => {
      const sel = getSelection()!
      return [sel.toString(), sel.anchorNode?.parentElement?.closest('p')?.textContent?.startsWith('普通')]
    })
  ).toEqual(['apple', true])
  // 编辑器里的字没有被改动
  await expect(dirtyDot('find.md')).toHaveCount(0)
})

test('不找藏起来的标记（**、#、链接地址、代码块的 ```），找得到跨过加粗的字；没有的显示「无结果」；⌘F 在查找栏里再按一次选中查找框里的字', async () => {
  await open('find.md')
  await caret(editor().locator('p').filter({ hasText: '普通' }), '普通', 0)
  await page.keyboard.press('Meta+F')
  await expect(bar()).toBeVisible()
  for (const hidden of ['**', '#', 'example.com', '```', '$$']) await search(hidden, '无结果')
  expect(await highlights()).toBe(0)
  // 「通粗」：「普通」和加粗的「粗体」是两个文本节点，中间是藏起来的 **（高亮的 Range 跨过它）
  await search('通粗', '1/1')
  expect(await currentHighlight()).toEqual({ text: '通**粗', start: expect.stringContaining('通'), end: expect.stringContaining('粗') })
  await search('体文字', '1/1')
  await page.keyboard.press('Meta+F')
  expect(await findInput().evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 3])
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  // 选中的当前匹配跨过加粗的结尾：加粗展开，选区里的 ** 看得见（接着打字时不会不知不觉删掉它）
  await expect(editor().locator('p').filter({ hasText: '普通' }).locator('[data-type="strong"]')).toHaveClass(/vditor-ir__node--expand/)
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('体**文字')
})

test('正则：写错了显示「正则表达式有误」、不出错；$1 分组全部替换，保存的文件对，别处的硬换行不变', async () => {
  await open('regex.md')
  await caret(editor().locator('p').first(), '第 3', 0)
  await page.keyboard.press('Meta+Alt+F')
  await expect(replaceInput()).toBeVisible()
  await setRegex(true)
  await search('(', '正则表达式有误')
  await expect(findInput()).toHaveAttribute('aria-invalid', 'true')
  await expect(bar().getByRole('button', { name: '全部替换' })).toBeDisabled()
  await search('(\\d+)-(\\d+)', '1/2')
  await expect(findInput()).toHaveAttribute('aria-invalid', 'false')
  await replaceInput().fill('$2–$1')
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 2 处')
  await expect(editor().locator('p').first()).toHaveText('第 5–3 题，第 9–7 题')
  await saved('regex.md', '第 5–3 题，第 9–7 题\n\nf(x) 和 fx\n\nx  \ny\n')
  // 正则模式下 Esc 选中当前匹配、再按 ⌘F：选中的字转义后预填（按字面找，不变成分组）
  await search('f\\((x)\\)', '1/1')
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  await page.keyboard.press('Meta+F')
  await expect(findInput()).toHaveValue('f\\(x\\)')
  await expect(status()).toHaveText('1/1')
  await setRegex(false)
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

test('替换当前这处后跳到下一处，查找栏里 ⌘Z 撤销；全部替换一次 ⌘Z 全部撤回、⇧⌘Z 重做；关掉查找栏后在编辑区里 ⌘Z 也一步撤回；保存的文件对，别处的硬换行一个字节都不变', async () => {
  // 打开后马上替换（Vditor 还没记下打开时的样子）也撤销得回去
  await open('replace.md')
  const paras = editor().locator('p')
  await caret(paras.first(), 'apple one', 0)
  await page.keyboard.press('Meta+Alt+F')
  await expect(replaceInput()).toBeVisible()
  // 查找框里已经有上一次找的字（所有 Markdown 编辑器共用）：焦点直接进替换框
  await expect(findInput()).not.toHaveValue('')
  expect(await focused(replaceInput())).toBe(true)
  await search('apple', '1/3')
  await replaceInput().fill('pear')
  await bar().getByRole('button', { name: '替换', exact: true }).click()
  await expect(paras.first()).toHaveText('pear one')
  await expect(status()).toHaveText('1/2')
  // 下一处是加粗里的 apple
  expect(await currentHighlight()).toEqual({ text: 'apple', start: 'apple', end: 'apple' })
  expect(await focused(replaceInput())).toBe(true)
  // 马上标成未保存
  await expect(dirtyDot('replace.md')).toBeVisible()
  await page.keyboard.press('Meta+Z')
  await expect(paras.first()).toHaveText('apple one')
  await expect(status()).toHaveText(/\/3$/)
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 3 处')
  await expect(paras).toHaveText(['pear one', 'hardbreak line', '**pear** two', 'pear three'])
  // 加粗还是加粗
  await expect(paras.nth(2).locator('strong')).toHaveText('pear')
  await page.keyboard.press('Meta+Z')
  await expect(paras).toHaveText(['apple one', 'hardbreak line', '**apple** two', 'apple three'])
  await expect(status()).toHaveText(/\/3$/)
  await page.keyboard.press('Shift+Meta+Z')
  await expect(paras).toHaveText(['pear one', 'hardbreak line', '**pear** two', 'pear three'])
  await saved('replace.md', 'pear one\n\nhard  \nbreak line\n\n**pear** two\n\npear three\n')
  // 再换回来，Esc 回到编辑区，在编辑区里 ⌘Z。打字找的时候从上一次替换的那一处（第一段）往后找：当前是第二处，⇧↵ 回到第一处
  await search('pear', '2/3')
  await findInput().press('Shift+Enter')
  await expect(status()).toHaveText('1/3')
  await replaceInput().fill('apple')
  // 替换框里 ↵ = 替换当前这处
  await replaceInput().press('Enter')
  await expect(paras.first()).toHaveText('apple one')
  await expect(status()).toHaveText('1/2')
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  expect(await editor().evaluate((el) => document.activeElement === el)).toBe(true)
  await page.keyboard.press('Meta+Z')
  await expect(paras.first()).toHaveText('pear one')
  await saved('replace.md', 'pear one\n\nhard  \nbreak line\n\n**pear** two\n\npear three\n')
  expect(errors).toEqual([])
})

test('输入法正在输入时（isComposing、keyCode 229）在查找框里按回车不跳', async () => {
  await open('ime.md')
  await caret(editor().locator('p').first(), 'ime', 0)
  await page.keyboard.press('Meta+F')
  await search('apple', '1/2')
  const prevented = await findInput().evaluate((el) => {
    const fire = (init: KeyboardEventInit & { keyCode: number }): boolean => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ...init })
      el.dispatchEvent(e)
      return e.defaultPrevented
    }
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    const r = [fire({ isComposing: true, keyCode: 229 }), fire({ keyCode: 229 })]
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
    return r
  })
  expect(prevented).toEqual([false, false])
  await page.waitForTimeout(200)
  await expect(status()).toHaveText('1/2')
  await page.keyboard.press('Enter')
  await expect(status()).toHaveText('2/2')
  await page.keyboard.press('Escape')
})

test('切到别的标签时去掉高亮，切回来再画上；在编辑区里按 Esc 也关掉查找栏', async () => {
  await open('find.md')
  await caret(editor().locator('p').filter({ hasText: '普通' }), '普通', 0)
  await page.keyboard.press('Meta+F')
  await search('apple', '2/8')
  expect(await highlights()).toBe(8)
  await page.getByRole('tab', { name: 'ime.md', exact: true }).click()
  await expect.poll(() => highlights()).toBe(-1)
  await page.getByRole('tab', { name: 'find.md', exact: true }).click()
  await expect(bar()).toBeVisible()
  await expect.poll(() => highlights()).toBe(8)
  await caret(editor().locator('p').filter({ hasText: '普通' }), '普通', 0)
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  expect(await highlights()).toBe(-1)
})

test('全部替换：标题、加粗旁边、行内代码、列表、表格、代码块、公式源码里的都换了，标记、链接地址（藏着的）不变', async () => {
  await open('all.md')
  await caret(editor().locator('p').filter({ hasText: '普通' }), '普通', 0)
  await page.keyboard.press('Meta+Alt+F')
  await search('apple', '2/8')
  await replaceInput().fill('pear')
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 8 处')
  // 公式重新渲染了
  await expect(editor().locator('.vditor-ir__preview .katex')).toContainText('pear')
  await page.keyboard.press('Meta+S')
  await expect.poll(() => file('all.md')).not.toContain('Apple')
  const md = file('all.md')
  for (const part of [
    '# 标题 pear\n',
    '普通**粗体**文字 pear pear\n',
    '[链接](https://apple.example.com) 和 `pear()`\n',
    '- 列表 pear\n',
    '| pear ',
    '```js\nlet pear = 1\n```\n',
    '$$\npear^2\n$$\n'
  ])
    expect(md).toContain(part)
  expect(md.match(/apple/gi)).toEqual(['apple'])
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

test('全部替换很多处（要重画的块多时整篇重画一次）：不卡；公式重新渲染，保存的文件对，开头的硬换行不变；一次 ⌘Z 全部撤回', async () => {
  await open('big.md')
  await caret(editor().locator('p').first(), 'x', 0)
  await page.keyboard.press('Meta+Alt+F')
  await search('apple', '1/1140')
  await replaceInput().fill('pear')
  const started = Date.now()
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 1140 处')
  // 一块一块重画时要 3.6 秒（每块都排版整篇），整篇重画一次 0.3 秒
  expect(Date.now() - started).toBeLessThan(2500)
  await expect(editor().locator('.vditor-ir__preview .katex').first()).toContainText('pear')
  await saved('big.md', BIG_MD.replace(/apple/g, 'pear'))
  await page.keyboard.press('Meta+Z')
  await expect(status()).toHaveText(/\/1140$/)
  await expect(editor().locator('p').filter({ hasText: 'pear' })).toHaveCount(0)
  await saved('big.md', BIG_MD)
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

test('替换后接着找替换成的字后面那一处（替换成的字重画后变了样也一样）；反斜杠转义的字换掉后不留下反斜杠', async () => {
  await open('next.md')
  await caret(editor().locator('p').first(), 'x', 0)
  await page.keyboard.press('Meta+Alt+F')
  await search('apple', '1/3')
  // 替换成加粗：重画后看得见的字是「x b y apple」，比替换前算的短
  await replaceInput().fill('**b**')
  await replaceInput().press('Enter')
  await expect(editor().locator('p').first().locator('strong')).toHaveText('b')
  await expect(status()).toHaveText('1/2')
  // 下一处是同一段里的第二个 apple（不是跳过它到下一段）
  expect(await currentHighlight()).toEqual({ text: 'apple', start: expect.stringContaining('y apple'), end: expect.stringContaining('y apple') })
  // 2\*3：藏着的 \ 转义的 *
  await search('*', '1/1')
  await replaceInput().fill('×')
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 1 处')
  await saved('next.md', 'x **b** y apple\n\nz apple\n\n2×3 = 6\n')
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

test('刚从文件树、标签打开文件（焦点在文件树、标签上）时按 ⌘F：Markdown 编辑器打开查找栏，代码编辑器打开查找面板', async () => {
  await open('ime.md')
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="tree"]'))).toBe(true)
  await page.keyboard.press('Meta+F')
  await expect(bar()).toBeVisible()
  expect(await focused(findInput())).toBe(true)
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  await page.getByRole('tab', { name: 'ime.md', exact: true }).click()
  await page.keyboard.press('Meta+Alt+F')
  await expect(replaceInput()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  await openTab('main.py')
  await page.keyboard.press('Meta+F')
  const panel = page.locator('.cm-search').filter({ visible: true })
  await expect(panel).toBeVisible()
  expect(await focused(panel.locator('input[name="search"]'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('全部替换后保存：替换到的几段都写进文件，没替换的块（对不齐的表格、中文链接、硬换行）一个字节不变', async () => {
  await open('blocks.md')
  await caret(editor(), '第一段', 0)
  await page.keyboard.press('Meta+Alt+F')
  await search('apple', /^\d\/3$/)
  await replaceInput().fill('pear')
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 3 处')
  await page.keyboard.press('Escape')
  await saved('blocks.md', '# 题目\n\npear 第一段\n\n|列|值|\n|-|-|\n|a|1|\n\n见 [链式法则](链式法则.md)\n\n第二段 pear\n\n硬换行  \n下一行\n\n- 列表 pear\n')
})

test('全部替换掉 ⇧↵ 换行后一整行的字：替换到的几段、列表项不多出一个空行（没有 <br>，和存下来的一样），整篇重画时也是；⌘Z 撤回来硬换行还在', async () => {
  await open('emptied.md')
  await caret(editor().locator('p').last(), 'end para', 0)
  await page.keyboard.press('Meta+Alt+F')
  await search('foo', /^\d\/3$/)
  await replaceInput().fill('')
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 3 处')
  // keepEmptyLine 放回的占位 <br>（光标在空的新一行上时才要）去掉了：光标不在这几行上
  await expect(editor().locator('p, li')).toHaveText(['Ans:', 'Ans:', 'item', 'other', 'end para'])
  await expect(editor().locator('p br, li br')).toHaveCount(0)
  // ⌘Z 一步撤回，硬换行还在；⇧⌘Z 重做又没有空行
  await page.keyboard.press('Meta+Z')
  await expect(editor().locator('p, li')).toHaveText(['Ans:foo', 'Ans:foo', 'itemfoo', 'other', 'end para'])
  await expect(editor().locator('p br, li br')).toHaveCount(3)
  await page.keyboard.press('Shift+Meta+Z')
  await expect(editor().locator('p, li')).toHaveText(['Ans:', 'Ans:', 'item', 'other', 'end para'])
  await expect(editor().locator('p br, li br')).toHaveCount(0)
  // 关掉查找栏、在别处打字后也没有
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  await caret(editor().locator('p').last(), 'end para', 3)
  await page.keyboard.type('Q')
  await expect(editor().locator('p').last()).toHaveText('endQ para')
  await expect(editor().locator('p br, li br')).toHaveCount(0)
  await saved('emptied.md', 'Ans:\n\nAns:\n\n- item\n- other\n\nendQ para\n')

  await open('emptied-many.md')
  await caret(editor().locator('p').last(), 'Ans 24', 0)
  await page.keyboard.press('Meta+Alt+F')
  await search('foo', /^\d+\/25$/)
  await replaceInput().fill('')
  await bar().getByRole('button', { name: '全部替换' }).click()
  await expect(status()).toHaveText('已替换 25 处')
  await expect(editor().locator('p')).toHaveText(Array.from({ length: 25 }, (_, i) => `Ans ${i}:`))
  await expect(editor().locator('p br')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await saved('emptied-many.md', Array.from({ length: 25 }, (_, i) => `Ans ${i}:\n`).join('\n'))
  expect(errors).toEqual([])
})

test('窄窗口：查找栏盖住第一行时当前匹配滚到查找栏下面；查找框、替换框一样宽', async () => {
  const before = await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 820))
  try {
    await open('top.md')
    await caret(editor().locator('h1'), '第一题', 0)
    await page.keyboard.press('Meta+Alt+F')
    await search('banana', '1/1')
    const measure = async (): Promise<{ box: { x: number; y: number; width: number; height: number }; hit: { left: number; right: number; top: number } }> => {
      const box = (await bar().boundingBox())!
      const hit = await page.evaluate(() => {
        const [r] = [...(CSS.highlights.get('ss-md-find-current') ?? [])] as Range[]
        const b = r.getBoundingClientRect()
        return { left: b.left, right: b.right, top: b.top }
      })
      return { box, hit }
    }
    // 查找栏滑进来、当前匹配平滑地滚过去：放完再量
    await expect.poll(() => bar().evaluate((el) => el.getAnimations().length)).toBe(0)
    await expect.poll(async () => ((m) => m.hit.top >= m.box.y + m.box.height)(await measure())).toBe(true)
    const { box, hit } = await measure()
    // 查找栏横着盖住了第一行（窄窗口里它和编辑区差不多宽），当前匹配在它下面
    expect(hit.left < box.x + box.width && hit.right > box.x).toBe(true)
    expect(hit.top).toBeGreaterThanOrEqual(box.y + box.height)
    const width = (l: Locator): Promise<number> => l.evaluate((el) => el.parentElement!.getBoundingClientRect().width)
    expect(await width(findInput())).toBeLessThan(236)
    expect(await width(replaceInput())).toBe(await width(findInput()))
    await page.keyboard.press('Escape')
    await expect(bar()).toHaveCount(0)
  } finally {
    await launched.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), before)
  }
})

test('代码编辑器：⌘F 打开中文的查找面板，选中的字预填；⌥⌘F 焦点进替换框', async () => {
  await openTab('main.py')
  const content = page.locator('.cm-content').filter({ visible: true }).first()
  await expect(content).toContainText('print(x)')
  // 选中第二行的 print
  await content.getByText('print(x)').click()
  await page.keyboard.press('Home')
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Meta+F')
  const panel = page.locator('.cm-search').filter({ visible: true })
  await expect(panel).toBeVisible()
  const searchField = panel.locator('input[name="search"]')
  await expect(searchField).toHaveAttribute('placeholder', '查找')
  await expect(searchField).toHaveAttribute('aria-label', '查找')
  await expect(searchField).toHaveValue('print')
  expect(await focused(searchField)).toBe(true)
  await expect(panel.locator('button[name="next"]')).toHaveText('下一个')
  await expect(panel.locator('button[name="prev"]')).toHaveText('上一个')
  await expect(panel.locator('button[name="select"]')).toHaveText('全部')
  await expect(panel.locator('button[name="replace"]')).toHaveText('替换')
  await expect(panel.locator('button[name="replaceAll"]')).toHaveText('全部替换')
  await expect(panel.locator('button[name="close"]')).toHaveAttribute('aria-label', '关闭')
  await expect(panel).toContainText('区分大小写')
  await expect(panel).toContainText('正则')
  await expect(panel).toContainText('全字匹配')
  await expect(panel.locator('input[name="replace"]')).toHaveAttribute('placeholder', '替换为')
  await page.keyboard.press('Meta+Alt+F')
  expect(await focused(panel.locator('input[name="replace"]'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('动画：查找栏滑进来、关上时淡出（放完才拿掉，焦点马上回到编辑区）；替换那一行展开 / 收起（收起时替换框不能聚焦），箭头转动；最后的样子对', async () => {
  await open('find.md')
  await caret(editor().locator('p').filter({ hasText: '普通' }), 'apple', 0, 5)
  // 下面在页面里发按键、点按钮，React 画完后（下一轮）马上看：动画这时还在放。moving：元素自己正在过渡的属性
  // ⌘F：查找栏在做透明度、位置的过渡，焦点已经在查找框里
  const opening = await page.evaluate(async () => {
    const moving = (el: Element | null): string[] => (el?.getAnimations() ?? []).map((a) => (a as CSSTransition).transitionProperty).sort()
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
    return { bar: moving(document.querySelector('[role="search"]')), focus: document.activeElement?.getAttribute('aria-label') }
  })
  expect(opening).toEqual({ bar: ['opacity', 'transform'], focus: '查找' })
  await expect(status()).toHaveText('2/8')
  // 放完：不透明、在原位
  await expect.poll(() => bar().evaluate((el) => el.getAnimations().length)).toBe(0)
  expect(await bar().evaluate((el) => [getComputedStyle(el).opacity, getComputedStyle(el).transform])).toEqual(['1', 'none'])

  // ⌥⌘F：替换那一行高度、透明度在过渡，箭头在转；焦点直接进替换框（不等动画）
  const expanding = await page.evaluate(async () => {
    const moving = (el: Element | null): string[] => (el?.getAnimations() ?? []).map((a) => (a as CSSTransition).transitionProperty).sort()
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, altKey: true, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
    const input = document.querySelector<HTMLInputElement>('[role="search"] input[aria-label="替换为"]')!
    const row = input.parentElement!.parentElement!
    return { row: moving(row), chevron: moving(document.querySelector('[role="search"] button[aria-label="切换替换"] svg')), inert: row.inert, focused: document.activeElement === input }
  })
  expect(expanding).toEqual({ row: ['height', 'opacity'], chevron: ['transform'], inert: false, focused: true })
  // 放完：替换那一行整个看得见（输入框 26 + 间距 4），箭头朝下
  const replaceRow = (): Locator => replaceInput().locator('../..')
  await expect.poll(() => replaceRow().evaluate((el) => el.getAnimations().length)).toBe(0)
  expect(await replaceRow().evaluate((el) => [Math.round(el.getBoundingClientRect().height), getComputedStyle(el).opacity])).toEqual([30, '1'])
  const chevron = bar().getByRole('button', { name: '切换替换' }).locator('svg')
  await expect.poll(() => chevron.evaluate((el) => el.getAnimations().length)).toBe(0)
  expect(await chevron.evaluate((el) => getComputedStyle(el).transform)).not.toBe('none')

  // 点箭头收起：替换那一行还在收起（点不到、替换框不能聚焦），焦点回到查找框；放完拿掉
  const collapsing = await page.evaluate(async () => {
    const moving = (el: Element | null): string[] => (el?.getAnimations() ?? []).map((a) => (a as CSSTransition).transitionProperty).sort()
    const input = document.querySelector<HTMLInputElement>('[role="search"] input[aria-label="替换为"]')!
    document.querySelector<HTMLElement>('[role="search"] button[aria-label="切换替换"]')!.click()
    await new Promise((r) => setTimeout(r, 0))
    const row = input.parentElement!.parentElement!
    input.focus()
    return { attached: input.isConnected, inert: row.inert, row: moving(row), focus: document.activeElement?.getAttribute('aria-label') }
  })
  expect(collapsing).toEqual({ attached: true, inert: true, row: ['height', 'opacity'], focus: '查找' })
  await expect(page.locator('[role="search"] input[aria-label="替换为"]')).toHaveCount(0)
  await expect.poll(() => chevron.evaluate((el) => getComputedStyle(el).transform)).toBe('none')

  // Esc：焦点马上回到编辑区（选中当前匹配）、高亮马上去掉；查找栏还在淡出（点不到），放完拿掉
  const closing = await page.evaluate(async () => {
    const moving = (el: Element | null): string[] => (el?.getAnimations() ?? []).map((a) => (a as CSSTransition).transitionProperty).sort()
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
    const bar = document.querySelector<HTMLElement>('[role="search"]')
    return {
      attached: !!bar,
      inert: bar?.inert,
      bar: moving(bar),
      editor: !!document.activeElement?.classList.contains('vditor-reset'),
      selected: getSelection()?.toString(),
      highlights: CSS.highlights.has('ss-md-find')
    }
  })
  expect(closing).toEqual({ attached: true, inert: true, bar: ['opacity', 'transform'], editor: true, selected: 'apple', highlights: false })
  await expect(page.locator('[role="search"]')).toHaveCount(0)
  await expect(dirtyDot('find.md')).toHaveCount(0)
})

test('动画：换到另一处时编辑区平滑地滚过去，当前匹配闪一下（要滚的等滚完再闪）；最后当前匹配在查找栏下面看得见的地方', async () => {
  await open('big.md')
  await caret(editor().locator('p').first(), 'x', 0)
  await page.keyboard.press('Meta+F')
  await search('apple', '1/1140')
  await recordAnimate()
  try {
    const pulses = async (): Promise<AnimateCall[]> => (await animateCalls()).filter((c) => c.keys.includes('--ss-find-pulse'))
    // 下一处就在旁边：闪一下（编辑区的 --ss-find-pulse 从 1 落回 0）
    await page.keyboard.press('Enter')
    await expect(status()).toHaveText('2/1140')
    await expect.poll(async () => (await pulses()).length).toBe(1)
    expect((await pulses())[0].cls).toContain('vditor-reset')
    await page.keyboard.press('Shift+Enter')
    await expect(status()).toHaveText('1/1140')
    await expect.poll(async () => (await pulses()).length).toBe(2)
    // 最后一处在很远的地方：平滑地滚（发按键的那一刻还没动），滚完闪一下
    const jump = await page.evaluate(() => {
      const ed = [...document.querySelectorAll<HTMLElement>('.vditor-ir .vditor-reset')].find((e) => e.checkVisibility())!
      const before = ed.scrollTop
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
      return { moved: ed.scrollTop !== before }
    })
    expect(jump).toEqual({ moved: false })
    await expect(status()).toHaveText('1140/1140')
    await expect
      .poll(() =>
        page.evaluate(() => {
          const ed = [...document.querySelectorAll<HTMLElement>('.vditor-ir .vditor-reset')].find((e) => e.checkVisibility())!
          const [r] = [...(CSS.highlights.get('ss-md-find-current') ?? [])] as Range[]
          const b = r.getBoundingClientRect()
          const bar = document.querySelector('[role="search"]')!.getBoundingClientRect()
          return b.top >= bar.bottom && b.bottom <= ed.getBoundingClientRect().bottom
        })
      )
      .toBe(true)
    await expect.poll(async () => (await pulses()).length).toBe(3)
  } finally {
    await stopRecordAnimate()
  }
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
})

test('动画：平滑地滚着时 Esc、马上往回换一处、切到别的标签再切回来：最后选中的那处、当前匹配都在看得见的地方', async () => {
  await open('big.md')
  /** 回到最上面、打开查找栏，当前是第一处 */
  const fromTop = async (): Promise<void> => {
    await editor().evaluate((el) => (el.scrollTop = 0))
    await caret(editor().locator('p').first(), 'x', 0)
    await page.keyboard.press('Meta+F')
    await setRegex(false)
    await search('apple', '1/1140')
    await expect.poll(settled).toBe(true)
  }
  // ⇧↵ 到最后一处（很远，平滑地滚过去），下一帧就 Esc：查找栏收起来时接着滚到选中的那处，不停在半路
  await fromTop()
  await pressQuick(SHIFT_ENTER, { key: 'Escape', code: 'Escape' })
  await expect(bar()).toHaveCount(0)
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('apple')
  await expect.poll(() => inView('selection')).toBe(true)
  // 只有一处、在最下面：打完字马上 Esc（先按打的字找、滚过去）
  await fromTop()
  await findInput().fill('apple^599')
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('apple^599')
  await expect.poll(() => inView('selection')).toBe(true)
  // ⇧↵ 到最后一处，下一帧又 ↵ 回到第一处（这时还看得见）：停在这里，不接着滚到最下面
  await fromTop()
  await pressQuick(SHIFT_ENTER, { key: 'Enter', code: 'Enter' })
  await expect(status()).toHaveText('1/1140')
  await expect.poll(settled).toBe(true)
  expect(await inView('current')).toBe(true)
  // ⇧↵ 到最后一处，马上切到别的标签（滚动停在半路）：切回来接着滚过去
  await pressQuick(SHIFT_ENTER)
  await page.getByRole('tab', { name: 'README.md', exact: true }).click()
  await page.getByRole('tab', { name: 'big.md', exact: true }).click()
  await expect(status()).toHaveText('1140/1140')
  await expect.poll(() => inView('current')).toBe(true)
  await expect.poll(settled).toBe(true)
  // 没有卡在「正在滚」：换到旁边那处（看得见，不用滚）马上闪
  await findInput().focus()
  await recordAnimate()
  try {
    const pulsed = await page.evaluate(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
      return (window as unknown as { __ssAnimate: AnimateCall[] }).__ssAnimate.filter((c) => c.keys.includes('--ss-find-pulse')).length
    })
    expect(pulsed).toBe(1)
    await expect(status()).toHaveText('1139/1140')
  } finally {
    await stopRecordAnimate()
  }
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
})

test('动画：当前匹配在宽表格里看不见的地方：表格横着平滑地滚过去，滚完再闪', async () => {
  await open('wide.md')
  await caret(editor().locator('p').first(), '开头', 0)
  await page.keyboard.press('Meta+F')
  await search('zebra', '1/2')
  await expect.poll(settled).toBe(true)
  const top = await editor().evaluate((el) => el.scrollTop)
  await recordAnimate()
  try {
    const pulses = async (): Promise<number> => (await animateCalls()).filter((c) => c.keys.includes('--ss-find-pulse')).length
    // 最后一列那处：竖着看得见、横着在表格外面。表格开始滚、还没闪
    const now = await page.evaluate(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
      return (window as unknown as { __ssAnimate: AnimateCall[] }).__ssAnimate.length
    })
    expect(now).toBe(0)
    await expect(status()).toHaveText('2/2')
    await expect.poll(pulses).toBe(1)
    // 闪的时候已经滚到了：当前匹配在表格看得见的地方；编辑区没有竖着滚
    const at = await page.evaluate(() => {
      const [r] = [...(CSS.highlights.get('ss-md-find-current') ?? [])] as Range[]
      const b = r.getBoundingClientRect()
      const t = (r.startContainer.parentElement!.closest('table') as HTMLElement).getBoundingClientRect()
      return b.left >= t.left && b.right <= t.right
    })
    expect(at).toBe(true)
    expect(await editor().evaluate((el) => el.scrollTop)).toBe(top)
  } finally {
    await stopRecordAnimate()
  }
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
})

test('动画：查找栏还在打开时按 ⌥⌘F，替换那一行照样展开；关着时 ⌥⌘F，替换那一行跟着查找栏一起出来', async () => {
  await open('find.md')
  await caret(editor().locator('p').filter({ hasText: '普通' }), 'apple', 0, 5)
  /** 在页面里按一下 init，React 画完后（下一轮）：查找栏、替换那一行正在过渡的属性，替换那一行多高 */
  const pressAndLook = (init: Key): Promise<{ bar: string[]; row: string[]; height: number }> =>
    page.evaluate(async (k) => {
      const moving = (el: Element | null | undefined): string[] => (el?.getAnimations() ?? []).map((a) => (a as CSSTransition).transitionProperty).sort()
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...k }))
      await new Promise((r) => setTimeout(r, 0))
      const row = document.querySelector('[role="search"] input[aria-label="替换为"]')?.parentElement?.parentElement
      // 布局的高度（查找栏打开时还有一点缩放）
      return { bar: moving(document.querySelector('[role="search"]')), row: moving(row), height: row?.offsetHeight ?? 0 }
    }, init)
  expect((await pressAndLook({ key: 'f', code: 'KeyF', metaKey: true })).bar).toEqual(['opacity', 'transform'])
  expect(await pressAndLook({ key: 'f', code: 'KeyF', metaKey: true, altKey: true })).toMatchObject({ bar: ['opacity', 'transform'], row: ['height', 'opacity'] })
  await expect.poll(() => bar().evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
  // 收起替换、关上，再在编辑区里 ⌥⌘F：查找栏滑进来，替换那一行已经是整个的高度（不自己展开）
  await bar().getByRole('button', { name: '切换替换' }).click()
  await expect(replaceInput()).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  expect(await pressAndLook({ key: 'f', code: 'KeyF', metaKey: true, altKey: true })).toEqual({ bar: ['opacity', 'transform'], row: [], height: 30 })
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
})

test('动画：文件从磁盘重新载入（编辑器重建）时开着的查找栏直接接上，不重放打开的动画', async () => {
  await open('reload.md')
  await caret(editor().locator('p').first(), 'reload', 0)
  await page.keyboard.press('Meta+F')
  await search('apple', '1/1')
  await expect.poll(() => bar().evaluate((el) => el.getAnimations().length)).toBe(0)
  writeLocal(course, { 'assignment-01/reload.md': 'reload apple apple\n' })
  // 窗口重新获得焦点时从磁盘重新载入：之后每一帧看新的编辑器里的查找栏，一直是不透明的
  const opacities = await page.evaluate(async () => {
    const visible = (): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('[role="search"]')].find((e) => e.checkVisibility())
    const old = visible()
    const seen: string[] = []
    window.dispatchEvent(new Event('focus'))
    const start = performance.now()
    while (seen.length < 15 && performance.now() - start < 10_000) {
      await new Promise((r) => requestAnimationFrame(r))
      const b = visible()
      if (b && b !== old) seen.push(getComputedStyle(b).opacity)
    }
    return seen
  })
  expect(opacities).toEqual(Array(15).fill('1'))
  await expect(status()).toHaveText(/\/2$/)
  await expect(findInput()).toHaveValue('apple')
  await findInput().press('Escape')
  await expect(bar()).toHaveCount(0)
})

test('动画：「已替换 n 处」每次全部替换都淡入（处数一样也是），切到别的标签再切回来不重放', async () => {
  await open('notice.md')
  await caret(editor().locator('p').first(), 'apple', 0)
  await page.keyboard.press('Meta+Alt+F')
  await setRegex(false)
  const aa = bar().getByRole('button', { name: '区分大小写' })
  if ((await aa.getAttribute('aria-pressed')) === 'true') await aa.click()
  await search('apple', '1/3')
  await replaceInput().fill('Apple')
  /** 状态那里正在放的动画 */
  const statusAnims = (): Promise<number> => status().evaluate((el) => [el, ...el.querySelectorAll('*')].flatMap((e) => e.getAnimations()).length)
  await recordAnimate()
  try {
    const fades = async (): Promise<number> => (await animateCalls()).filter((c) => c.keys.join() === 'opacity').length
    await bar().getByRole('button', { name: '全部替换' }).click()
    await expect(status()).toHaveText('已替换 3 处')
    expect(await fades()).toBe(1)
    await expect.poll(statusAnims).toBe(0)
    await page.getByRole('tab', { name: 'README.md', exact: true }).click()
    await page.getByRole('tab', { name: 'notice.md', exact: true }).click()
    await expect(status()).toHaveText('已替换 3 处')
    expect(await statusAnims()).toBe(0)
    // 再全部替换一次（不区分大小写，Apple 还是 3 处）：再淡入一次
    await bar().getByRole('button', { name: '全部替换' }).click()
    await expect.poll(fades).toBe(2)
    await expect(status()).toHaveText('已替换 3 处')
  } finally {
    await stopRecordAnimate()
  }
  await saved('notice.md', 'Apple Apple Apple\n')
  await findInput().press('Escape')
  await expect(bar()).toHaveCount(0)
})

test('动画：代码编辑器的查找面板打开时从上面滑下来，关上时收回去（放完才拿掉，收回去时点不到）', async () => {
  await openTab('main.py')
  const content = page.locator('.cm-content').filter({ visible: true }).first()
  await content.getByText('print(x)').click()
  const panel = page.locator('.cm-search').filter({ visible: true })
  await recordAnimate()
  try {
    await page.keyboard.press('Meta+F')
    await expect(panel).toBeVisible()
    expect(await focused(panel.locator('input[name="search"]'))).toBe(true)
    // 面板所在的那一条高度长出来，面板滑下来、淡入
    expect(await animateCalls()).toEqual([
      { cls: 'cm-search cm-panel', keys: ['opacity', 'transform'], inert: false },
      { cls: 'cm-panels cm-panels-top', keys: ['height', 'overflow'], inert: false }
    ])
    await expect.poll(() => panel.evaluate((el) => el.parentElement!.getAnimations({ subtree: true }).length)).toBe(0)
    // Esc：CodeMirror 拿掉了面板，放回去收回的那一份点不到，放完拿掉；焦点回到编辑器
    await page.keyboard.press('Escape')
    expect((await animateCalls()).slice(2)).toEqual([
      { cls: 'cm-search cm-panel', keys: ['opacity', 'transform'], inert: false },
      { cls: 'cm-panels cm-panels-top', keys: ['height', 'overflow'], inert: true }
    ])
    expect(await content.evaluate((el) => document.activeElement === el)).toBe(true)
    await expect(page.locator('.cm-search')).toHaveCount(0)
    // 还在收回时又打开：收回的那一份马上拿掉，只剩新开的
    await page.keyboard.press('Meta+F')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+F')
    expect(await page.locator('.cm-search').count()).toBe(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.cm-search')).toHaveCount(0)
  } finally {
    await stopRecordAnimate()
  }
})

test('动画：代码编辑器的查找面板还在打开时关上、还在收回时又打开：从现在的样子接着动，不跳', async () => {
  await openTab('main.py')
  const content = page.locator('.cm-content').filter({ visible: true }).first()
  await content.getByText('print(x)').click()
  // 动画停在一半（暂停、跳到时长的一半）再按下一个键，马上量（新的动画还没开始走，量到的是它的第一帧）
  const r = await page.evaluate(() => {
    const view = [...document.querySelectorAll<HTMLElement>('.cm-editor')].find((e) => e.checkVisibility())!
    /** 编辑器上面那一条（查找面板在里面；收回时是放回去的那一份）现在多高 */
    const strip = (): number => [...view.querySelectorAll<HTMLElement>(':scope > .cm-panels-top')].reduce((s, e) => s + e.getBoundingClientRect().height, 0)
    const key = (init: KeyboardEventInit): boolean => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
    const halfway = (): void =>
      view.getAnimations({ subtree: true }).forEach((a) => {
        if (a instanceof CSSTransition || a instanceof CSSAnimation) return
        a.pause()
        a.currentTime = Number(a.effect!.getTiming().duration) / 2
      })
    key({ key: 'f', code: 'KeyF', metaKey: true })
    halfway()
    const opening = strip()
    key({ key: 'Escape', code: 'Escape' })
    const closing = strip()
    halfway()
    const closingHalf = strip()
    view.querySelector<HTMLElement>('.cm-content')!.focus()
    key({ key: 'f', code: 'KeyF', metaKey: true })
    return { opening, closing, closingHalf, reopening: strip() }
  })
  // 打开到一半时关上：从打开到的高度往回收，不先跳到整个打开；收回到一半时又打开：从收回到的高度接着打开，不先跳到收着
  expect(Math.abs(r.closing - r.opening)).toBeLessThan(0.5)
  expect(r.closingHalf).toBeLessThan(r.closing - 1)
  expect(Math.abs(r.reopening - r.closingHalf)).toBeLessThan(0.5)
  const panel = page.locator('.cm-search').filter({ visible: true })
  await expect(page.locator('.cm-search')).toHaveCount(1)
  await expect.poll(() => panel.evaluate((el) => el.parentElement!.getAnimations({ subtree: true }).length)).toBe(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-search')).toHaveCount(0)
})

test('系统设置了「减少动态效果」：查找栏、替换那一行、代码编辑器的查找面板直接出现 / 消失，过渡时长都是 0；换到另一处直接到、不闪', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await open('find.md')
    await caret(editor().locator('p').filter({ hasText: '普通' }), 'apple', 0, 5)
    const md = await page.evaluate(async () => {
      const key = (init: KeyboardEventInit): boolean => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
      const tick = (): Promise<unknown> => new Promise((r) => setTimeout(r, 0))
      const zero = (el: Element): boolean => {
        const s = getComputedStyle(el)
        return [s.transitionDuration, s.animationDuration].every((v) => v.split(', ').every((d) => d === '0s'))
      }
      key({ key: 'f', code: 'KeyF', metaKey: true, altKey: true })
      await tick()
      const bar = document.querySelector<HTMLElement>('[role="search"]')!
      const opened = { anims: bar.getAnimations({ subtree: true }).length, zero: [bar, ...bar.querySelectorAll('*')].every(zero), row: !!bar.querySelector('input[aria-label="替换为"]') }
      document.querySelector<HTMLElement>('[role="search"] button[aria-label="切换替换"]')!.click()
      await tick()
      const collapsed = !bar.querySelector('input[aria-label="替换为"]')
      key({ key: 'Escape', code: 'Escape' })
      await tick()
      return { opened, collapsed, closed: !document.querySelector('[role="search"]') }
    })
    expect(md).toEqual({ opened: { anims: 0, zero: true, row: true }, collapsed: true, closed: true })

    // 换到很远的那一处：直接滚到（发按键的那一刻就到了），不闪
    await open('big.md')
    await caret(editor().locator('p').first(), 'x', 0)
    await page.keyboard.press('Meta+F')
    await search('apple', '1/1140')
    await recordAnimate()
    try {
      const jump = await page.evaluate(() => {
        const ed = [...document.querySelectorAll<HTMLElement>('.vditor-ir .vditor-reset')].find((e) => e.checkVisibility())!
        const before = ed.scrollTop
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
        return { moved: ed.scrollTop !== before }
      })
      expect(jump).toEqual({ moved: true })
      await expect(status()).toHaveText('1140/1140')
      await page.keyboard.press('Escape')
      await expect(bar()).toHaveCount(0)

      // 代码编辑器的查找面板：没有动画，Esc 后马上拿掉
      await openTab('main.py')
      const content = page.locator('.cm-content').filter({ visible: true }).first()
      await content.getByText('print(x)').click()
      await page.keyboard.press('Meta+F')
      await expect(page.locator('.cm-search').filter({ visible: true })).toBeVisible()
      await page.keyboard.press('Escape')
      expect(await page.locator('.cm-search').count()).toBe(0)
      expect(await animateCalls()).toEqual([])
    } finally {
      await stopRecordAnimate()
    }
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
})

test('截图：查找栏（只有查找、连替换），浅色、深色', async ({}, info) => {
  await open('find.md')
  await caret(editor().locator('p').filter({ hasText: '普通' }), 'apple', 0, 5)
  const shoot = async (name: string): Promise<void> => {
    // 打开、展开的动画放完再截
    await expect.poll(() => bar().evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
    const box = (await bar().boundingBox())!
    await page.screenshot({ path: info.outputPath(`${name}.png`), clip: { x: box.x - 420, y: box.y - 60, width: box.width + 440, height: 300 } })
  }
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
    await caret(editor().locator('p').filter({ hasText: '普通' }), 'apple', 0, 5)
    await page.keyboard.press('Meta+F')
    await expect(status()).toHaveText('2/8')
    await shoot(`find-bar-${scheme}`)
    await page.keyboard.press('Meta+Alt+F')
    await replaceInput().fill('pear')
    await shoot(`find-replace-bar-${scheme}`)
    // 收起时焦点在替换框里：回到查找框，Esc 照样关掉
    await bar().getByRole('button', { name: '切换替换' }).click()
    await expect(replaceInput()).toHaveCount(0)
    expect(await focused(findInput())).toBe(true)
    await page.keyboard.press('Escape')
    await expect(bar()).toHaveCount(0)
  }
  // 代码编辑器的查找面板：输入框、按钮用编辑器的配色（深色下不是白底浅字）
  await openTab('main.py')
  const content = page.locator('.cm-content').filter({ visible: true }).first()
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
    await content.getByText('print(x)').click()
    await page.keyboard.press('Meta+Alt+F')
    const panel = page.locator('.cm-search').filter({ visible: true })
    await panel.locator('input[name="search"]').fill('x')
    const look = await panel.evaluate((el) => {
      const editorBg = getComputedStyle(el.closest('.cm-editor')!).backgroundColor
      const field = getComputedStyle(el.querySelector('input[name="search"]')!)
      const button = getComputedStyle(el.querySelector('button[name="next"]')!)
      return { editorBg, fieldBg: field.backgroundColor, fieldColor: field.color, buttonImage: button.backgroundImage, buttonBg: button.backgroundColor }
    })
    expect(look.fieldBg).toBe(look.editorBg)
    expect(look.buttonBg).toBe(look.editorBg)
    expect(look.buttonImage).toBe('none')
    expect(look.fieldColor).not.toBe(look.fieldBg)
    await expect.poll(() => panel.evaluate((el) => el.parentElement!.getAnimations({ subtree: true }).length)).toBe(0)
    const box = (await panel.boundingBox())!
    await page.screenshot({ path: info.outputPath(`code-search-${scheme}.png`), clip: { x: box.x, y: box.y, width: box.width, height: box.height + 60 } })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  }
  await page.emulateMedia({ colorScheme: 'light' })
})
