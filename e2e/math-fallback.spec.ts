// KaTeX 渲染不了的公式换成 MathJax 的结果（#37，离线）：KaTeX 照常先渲染全部公式；渲染不了的（multline、eqnarray、\unicode……）
// 等 Vditor 自带的 MathJax 3.1.2 加载好后换成它的 SVG（淡入），KaTeX 渲染好的不动（\R、\bm 是 KaTeX 才有的）；两边都渲染不了的留着 KaTeX 的报错（只当文字）。
// 作业说明（只读预览）和编辑器（即时渲染）各查一遍：大小和 KaTeX 一样、没有 CSP 报错、没有 tabindex；编辑公式时重画、不闪，没改的公式不再渲染，
// 保存的 Markdown、撤销不受影响；MathJax 还在加载时改了公式，只换上改过的；淡入只放一次（切回标签不重放），减少动态效果时时长是 0；
// 表格的框线、分隔线照常画；\unicode 带 [] 的不支持（不串到别的公式）；还原读到哪时等公式换上；
// 老师的评语也换上（MathJax 结果里会请求外部地址的属性去掉）；同学的同一个文件只用 KaTeX（报错的公式显示 KaTeX 的红字），不加载 MathJax。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

/** KaTeX 渲染得了的（\R、\bm MathJax 3.1.2 没有；\mbox 靠兼容宏） */
const KATEX = ['\\frac{a}{b}+x^2', '\\R^n', '\\bm{v}', '3\\mbox{ m/s}', '\\int_0^1 f(x)\\,dx = F(1)-F(0)']
/** 比框宽、带编号的：在框里横向滚动 */
const WIDE = `\\begin{multline}${Array.from({ length: 25 }, (_, i) => `a_{${i + 1}}`).join('+')}\\\\=b\\tag{2}\\end{multline}`
/** KaTeX 渲染不了、MathJax 渲染得了的 */
const MULTLINE = '\\begin{multline}a+b+c\\\\+d+e\\end{multline}'
const MATHJAX = [
  '\\bbox{\\frac{a}{b}+x^2}',
  '\\unicode{x263A}',
  MULTLINE,
  '\\begin{eqnarray}x&=&y+1\\label{e1}\\\\z&=&2\\end{eqnarray}',
  // 同一个 \label 再用一次：每个公式前 texReset，不报「Label multiply defined」
  '\\begin{eqnarray}u&=&v\\label{e1}\\end{eqnarray}',
  // \require 忽略（cancel 本来就有）
  '\\require{cancel}\\begin{multline}\\cancel{x}+y\\end{multline}',
  '\\newcommand{\\half}{\\frac12}\\begin{multline}\\half\\end{multline}',
  WIDE
]
/** 两边都渲染不了的：上一个公式里定义的 \half 不留到这个公式；\href 不给用；报错里的 <b> 只是文字 */
const NEITHER = ['\\begin{multline}\\half+1\\end{multline}', '\\begin{multline}<b>x</b>\\href{https://example.com}{y}\\end{multline}']

const MATH = [
  '# 公式',
  '',
  `KaTeX：$${KATEX[0]}$、$${KATEX[1]}$、$${KATEX[2]}$、$${KATEX[3]}$；MathJax：$${MATHJAX[0]}$ 和 $${MATHJAX[1]}$。`,
  '',
  ...[KATEX[4], ...MATHJAX.slice(2), ...NEITHER].flatMap((tex) => ['$$', tex, '$$', '']),
  '最后一段。',
  ''
].join('\n')

const TEACHER_URL = 'https://github.com/e2e-teacher/2026-CLASS.git'
const TOKEN = 'ghp_e2e_math_fallback_token'

interface MathState {
  /** katex：KaTeX 渲染的；mathjax：换成了 MathJax 的 SVG；error：Vditor 标的 KaTeX 报错；katex-error：KaTeX 自己画的红字报错（同学的内容） */
  kind: string
  /** MathJax 的：读屏用的 MathML 副本的字；别的：显示的字 */
  text: string
  /** 公式元素里的元素个数（报错只当文字时是 0） */
  elements: number
  animationName: string
  display: string
  tabindex: number
}

/** scope 里每个公式（按原文）现在是什么样子 */
function mathStates(scope: Locator, selector: string): Promise<Record<string, MathState>> {
  return scope.evaluate((root, sel) => {
    const out: Record<string, MathState> = {}
    for (const m of Array.from(root.querySelectorAll<HTMLElement>(sel))) {
      const box = m.querySelector<HTMLElement>(':scope > [class*="_mathjax_"]')
      const kind = m.classList.contains('vditor-reset--error')
        ? 'error'
        : box?.querySelector(':scope > mjx-container > svg')
          ? 'mathjax'
          : // throwOnError: false 时 KaTeX 把整个公式画成红字，或者只把不认识的命令画成红字（errorColor #cc0000）
            m.querySelector('.katex-error, .katex [style*="cc0000"]')
            ? 'katex-error'
            : m.querySelector('.katex')
              ? 'katex'
              : 'other'
      const style = box ? getComputedStyle(box) : null
      out[m.getAttribute('data-math') ?? ''] = {
        kind,
        text: kind === 'mathjax' ? (m.querySelector('mjx-assistive-mml')?.textContent ?? '') : (m.textContent ?? ''),
        elements: m.childElementCount,
        animationName: style?.animationName ?? '',
        display: getComputedStyle(m).display,
        tabindex: m.querySelectorAll('[tabindex]').length
      }
    }
    return out
  }, selector)
}

/** 每个公式应该是什么：KaTeX 的、换成 MathJax 的、留着报错的 */
function expectKinds(states: Record<string, MathState>, kinds: { katex: string[]; mathjax: string[]; error: string[] }): void {
  const want: Record<string, string> = {}
  for (const [kind, list] of Object.entries(kinds)) for (const tex of list) want[tex] = kind
  expect(Object.fromEntries(Object.entries(states).map(([tex, s]) => [tex, s.kind]))).toEqual(want)
}

/** 公式的位置、大小（块级 MathJax 的放在框里、居中；行内的 MathJax 和 KaTeX 一样高） */
function geometry(scope: Locator, selector: string): Promise<string[]> {
  return scope.evaluate((root, sel) => {
    const problems: string[] = []
    const els = Array.from(root.querySelectorAll<HTMLElement>(sel))
    const of = (tex: string): HTMLElement | undefined => els.find((m) => m.getAttribute('data-math') === tex)
    const katex = of('\\frac{a}{b}+x^2')?.querySelector('.katex-html')?.getBoundingClientRect()
    const mathjax = of('\\bbox{\\frac{a}{b}+x^2}')?.querySelector('svg')?.getBoundingClientRect()
    if (!katex || !mathjax) problems.push('找不到用来比大小的两个公式')
    else if (Math.abs(katex.height - mathjax.height) > 1.5) problems.push(`同一个公式 KaTeX 高 ${katex.height}px，MathJax 高 ${mathjax.height}px`)
    for (const m of els) {
      const svg = m.querySelector(':scope > [class*="_mathjax_"] svg')
      if (!svg || m.tagName !== 'DIV') continue
      const box = m.getBoundingClientRect()
      const s = svg.getBoundingClientRect()
      const label = m.getAttribute('data-math')?.slice(0, 30)
      if (box.right > root.getBoundingClientRect().right + 1) problems.push(`${label}：框伸出了正文`)
      if (s.top < box.top || s.bottom > box.bottom) problems.push(`${label}：上下被框裁掉`)
      if (m.scrollWidth <= m.clientWidth + 1) {
        if (s.left < box.left + 12 || s.right > box.right - 12) problems.push(`${label}：SVG 伸出框外或贴着边（${s.left - box.left}, ${box.right - s.right}）`)
        if (Math.abs((s.left + s.right) / 2 - (box.left + box.right) / 2) > 3) problems.push(`${label}：没有居中`)
        continue
      }
      // 比框宽：框里横向滚动，滚到两头都离框边有内边距（编号跟着滚到最右）
      if (m.offsetHeight <= m.clientHeight) problems.push(`${label}：放不下，但看不到滚动条`)
      if (s.left < box.left + 12) problems.push(`${label}：开头贴着框的左边`)
      m.scrollLeft = m.scrollWidth
      const end = svg.getBoundingClientRect()
      if (end.right > box.right - 12) problems.push(`${label}：滚到最右，结尾伸出框外或贴着边（${box.right - end.right}）`)
      m.scrollLeft = 0
    }
    return problems
  }, selector)
}

async function setupCourse(prefix: string, readme = MATH, answer = MATH): Promise<{ root: string; ctx: ReturnType<typeof testContext>; dir: string }> {
  const root = makeTempDir(prefix)
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': `截止时间：2099 年 1 月 1 日 21:00\n\n${readme}` })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/answer.md': answer })
  return { root, ctx, dir: join(course.localPath, 'assignment-01') }
}

/** 从现在起每次淡入（mathjaxIn）开始时记一条「在哪（ir：编辑器，preview：只读预览） 时长 公式原文」 */
function recordFades(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as { __fades: string[] }
    w.__fades = []
    document.addEventListener(
      'animationstart',
      (e) => {
        if (!e.animationName.includes('mathjaxIn') || !(e.target instanceof Element)) return
        const where = e.target.closest('.vditor-ir') ? 'ir' : 'preview'
        w.__fades.push(`${where} ${getComputedStyle(e.target).animationDuration} ${e.target.closest('.language-math')?.getAttribute('data-math')}`)
      },
      true
    )
  })
}
const fades = (page: Page): Promise<string[]> => page.evaluate(() => [...(window as unknown as { __fades: string[] }).__fades].sort())
const fadesOf = (where: 'ir' | 'preview', duration: string, list: string[]): string[] => list.map((tex) => `${where} ${duration} ${tex}`).sort()
/** 页面里还在放（或等着放）的淡入 */
const runningFades = (page: Page): Promise<number> => page.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName?.includes('mathjaxIn')).length)
/** 已经换成 MathJax 的公式里，还带着淡入的 */
const stillFading = async (scope: Locator, selector: string): Promise<string[]> =>
  Object.entries(await mathStates(scope, selector))
    .filter(([, s]) => s.kind === 'mathjax' && s.animationName !== 'none')
    .map(([tex]) => tex)

/** MathJax 的脚本先不放进页面，等 releaseMathJax */
function holdMathJax(page: Page): Promise<void> {
  return page.evaluate(() => {
    const append = Node.prototype.appendChild
    const held: (() => void)[] = []
    Node.prototype.appendChild = function <T extends Node>(this: Node, node: T): T {
      if (node instanceof HTMLScriptElement && node.src.includes('tex-svg-full')) {
        held.push(() => append.call(this, node))
        return node
      }
      return append.call(this, node) as T
    }
    ;(window as unknown as { __releaseMathJax(): number }).__releaseMathJax = () => {
      Node.prototype.appendChild = append
      held.forEach((f) => f())
      return held.length
    }
  })
}
/** 把等着的 MathJax 脚本放进页面，返回放了几个 */
const releaseMathJax = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __releaseMathJax(): number }).__releaseMathJax())

/** 等两帧 */
const frames = (page: Page): Promise<unknown> => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

const ENV = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
const editorOf = (page: Page): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
const PREVIEW = '.language-math'
const IR_PREVIEW = '.vditor-ir__preview > .language-math'

/** 打开 assignment-01 里的 name，等编辑器出来 */
async function openFile(page: Page, name: string): Promise<void> {
  await page.getByRole('tree').getByText(name, { exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(editorOf(page)).toBeVisible()
}

/** 光标放到编辑器里 multline 公式源码的 +d+e 后面（点一下公式展开它的源码） */
async function caretInMultline(page: Page): Promise<void> {
  const block = editorOf(page).locator('div.vditor-ir__node[data-type="math-block"]').filter({ has: page.locator('code', { hasText: '+d+e' }) })
  await block.locator('.vditor-ir__preview').click()
  await expect(block).toHaveClass(/vditor-ir__node--expand/)
  await block.locator('pre.vditor-ir__marker--pre code').evaluate((code) => {
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf('+d+e') ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + 4)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      return
    }
    throw new Error('找不到 +d+e')
  })
}

test('作业说明和编辑器：KaTeX 的不动，KaTeX 渲染不了的换成 MathJax（淡入）；编辑时重画、不闪，保存的内容和撤销不受影响', async () => {
  const { root, ctx, dir } = await setupCourse('math-fallback-')
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: ENV })
  const csp: string[] = []
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text())
  })
  try {
    // 从第一个 KaTeX 报错出现到第一个 MathJax 的结果出现用了多久
    await page.evaluate(() => {
      const t: { error?: number; mathjax?: number } = {}
      ;(window as unknown as { __mathTimes: typeof t }).__mathTimes = t
      new MutationObserver(() => {
        t.error ??= document.querySelector('.vditor-reset--error') ? performance.now() : undefined
        t.mathjax ??= document.querySelector('mjx-container') ? performance.now() : undefined
      }).observe(document.body, { childList: true, subtree: true })
    })
    await recordFades(page)
    await page.getByText('assignment-01').first().click()

    // 作业说明（只读预览）
    const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
    await expect(readme.locator('mjx-container')).toHaveCount(MATHJAX.length)
    const times = await page.evaluate(() => (window as unknown as { __mathTimes: { error: number; mathjax: number } }).__mathTimes)
    console.log(`[math-fallback] 第一个 KaTeX 报错 → 第一个 MathJax 结果：${Math.round(times.mathjax - times.error)}ms`)
    expect(times.mathjax).toBeGreaterThan(times.error)
    // 等 MathJax 加载完才换上：淡入一次（--ss-motion），放完就去掉
    await expect.poll(() => stillFading(readme, PREVIEW)).toEqual([])
    expect(await fades(page)).toEqual(fadesOf('preview', '0.2s', MATHJAX))
    const states = await mathStates(readme, PREVIEW)
    expectKinds(states, { katex: KATEX, mathjax: MATHJAX, error: NEITHER })
    // 没有 tabindex（没有 MathJax 的右键菜单）；行内的还是行内
    for (const tex of MATHJAX) expect(states[tex], tex).toMatchObject({ tabindex: 0 })
    expect(states[MATHJAX[1]].display).toBe('inline')
    expect(states[MATHJAX[1]].text).toBe('☺')
    expect(states[MULTLINE].text).toContain('+d+e')
    // 两边都渲染不了：KaTeX 的报错，只当文字（报错里带着的 <b> 不是元素）
    expect(states[NEITHER[0]].text).toContain('KaTeX parse error')
    expect(states[NEITHER[1]]).toMatchObject({ elements: 0, text: expect.stringContaining('<b>x</b>') })
    // KaTeX 渲染的公式里没有 MathJax 的东西
    for (const tex of KATEX) expect(states[tex].text).not.toContain('KaTeX parse error')
    await page.screenshot({ path: 'test-results/math-fallback-readme.png' })
    expect(await geometry(readme, PREVIEW)).toEqual([])
    expect(await readme.evaluate((el, tex) => Array.from(el.querySelectorAll<HTMLElement>('.language-math')).some((m) => m.getAttribute('data-math') === tex && m.scrollWidth > m.clientWidth + 1), WIDE)).toBe(true)

    // 编辑器（即时渲染）：MathJax 已经加载了，直接换上，不淡入
    await openFile(page, 'answer.md')
    const editor = editorOf(page)
    await expect(editor.locator('.vditor-ir__preview mjx-container')).toHaveCount(MATHJAX.length)
    const before = await mathStates(editor, IR_PREVIEW)
    expectKinds(before, { katex: KATEX, mathjax: MATHJAX, error: NEITHER })
    for (const tex of MATHJAX) expect(before[tex], tex).toMatchObject({ animationName: 'none', tabindex: 0 })
    expect(await geometry(editor, IR_PREVIEW)).toEqual([])
    await page.screenshot({ path: 'test-results/math-fallback-editor.png' })

    // 之后：数 MathJax 渲染了几次；每一帧都看有没有显示着报错的（两边都渲染不了的除外）
    await page.evaluate((neither) => {
      const w = window as unknown as { MathJax: { tex2svg(...a: unknown[]): unknown }; __mathCalls: number; __errorFrames: string[] }
      w.__mathCalls = 0
      w.__errorFrames = []
      const tex2svg = w.MathJax.tex2svg
      w.MathJax.tex2svg = function (...a: unknown[]) {
        w.__mathCalls++
        return tex2svg.apply(this, a)
      }
      const frame = (): void => {
        for (const m of Array.from(document.querySelectorAll('.vditor-ir__preview > .language-math.vditor-reset--error[data-math]'))) {
          const tex = m.getAttribute('data-math') ?? ''
          if (!neither.includes(tex) && !w.__errorFrames.includes(tex)) w.__errorFrames.push(tex)
        }
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }, NEITHER)
    const counters = (): Promise<{ calls: number; errors: string[] }> =>
      page.evaluate(() => {
        const w = window as unknown as { __mathCalls: number; __errorFrames: string[] }
        return { calls: w.__mathCalls, errors: w.__errorFrames }
      })

    // 在有 MathJax 公式的那一段打字：Vditor 把这一段整个换成新的、KaTeX 重新报错；没改的公式用缓存的，不再渲染，也不闪
    await editor.locator('p').filter({ hasText: 'KaTeX：' }).evaluate((p) => {
      ;(p.closest('.vditor-reset') as HTMLElement).focus()
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
      const n = walker.nextNode()!
      const range = document.createRange()
      range.setStart(n, 0)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
    })
    await page.waitForTimeout(1000)
    await page.keyboard.type('公式')
    await expect(editor.locator('p').filter({ hasText: '公式KaTeX：' }).locator('.vditor-ir__preview mjx-container')).toHaveCount(2)
    // 停一会儿：这一步单独记一步撤销（Vditor 停顿 800ms 才记）
    await page.waitForTimeout(1000)
    expect(await counters()).toEqual({ calls: 0, errors: [] })

    // 改 MathJax 的公式：马上重画成新的（每个字渲染一次）；光标还在公式里，接着打字
    await caretInMultline(page)
    await page.keyboard.type('+f')
    await page.keyboard.type('g')
    const edited = MULTLINE.replace('+d+e', '+d+e+fg')
    await expect.poll(async () => (await mathStates(editor, IR_PREVIEW))[edited]?.text ?? '').toContain('+d+e+fg')
    const after = await mathStates(editor, IR_PREVIEW)
    expect(after[edited]).toMatchObject({ kind: 'mathjax', animationName: 'none' })
    expect(after[MULTLINE]).toBeUndefined()
    expect(await counters()).toEqual({ calls: 3, errors: [] })

    // 保存：文件里只有打的字（预览里的 SVG 不进 Markdown）
    const expected = MATH.replace('KaTeX：', '公式KaTeX：').replace(MULTLINE, edited)
    await page.keyboard.press('Meta+S')
    await expect.poll(() => readFileSync(join(dir, 'answer.md'), 'utf8')).toBe(expected)

    // 撤销：回到改之前的公式，还是 MathJax 的（缓存的，不再渲染）；撤销记录里没有 MathJax 的 SVG
    await page.waitForTimeout(1000)
    await page.keyboard.press('Meta+Z')
    await expect.poll(async () => (await mathStates(editor, IR_PREVIEW))[MULTLINE]?.kind).toBe('mathjax')
    // （两边都渲染不了的：Vditor 撤销时把带着报错 class 的公式当成代码块，只显示原文，和以前一样）
    const undone = await mathStates(editor, IR_PREVIEW)
    for (const tex of KATEX) expect(undone[tex]?.kind, tex).toBe('katex')
    for (const tex of MATHJAX) expect(undone[tex]?.kind, tex).toBe('mathjax')
    expect(undone[edited]).toBeUndefined()
    await page.keyboard.press('Meta+S')
    await expect.poll(() => readFileSync(join(dir, 'answer.md'), 'utf8')).toBe(MATH.replace('KaTeX：', '公式KaTeX：'))
    expect(await counters()).toEqual({ calls: 3, errors: [] })

    // 切回作业说明（编辑器里的直接换上，不淡入）：淡入过的不再重放
    await page.getByRole('tab', { name: 'README.md', exact: true }).click()
    await expect(page.getByRole('tab', { name: 'README.md', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(readme.locator('mjx-container')).toHaveCount(MATHJAX.length)
    await frames(page)
    expect(await runningFades(page)).toBe(0)
    expect(await fades(page)).toEqual(fadesOf('preview', '0.2s', MATHJAX))

    expect(csp).toEqual([])
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('MathJax 还在加载时改了公式：只换上改过的；减少动态效果时淡入的时长是 0', async () => {
  const { root, ctx } = await setupCourse('math-fallback-slow-')
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: ENV })
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await holdMathJax(page)
    await recordFades(page)
    await page.getByText('assignment-01').first().click()
    const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
    // KaTeX 先渲染：渲染不了的先显示报错
    await expect(readme.locator('.vditor-reset--error')).toHaveCount(MATHJAX.length + NEITHER.length)
    await expect(readme.locator('.katex')).toHaveCount(KATEX.length)
    expect((await mathStates(readme, PREVIEW))[NEITHER[1]]).toMatchObject({ kind: 'error', elements: 0, text: expect.stringContaining('<b>x</b>') })

    await openFile(page, 'answer.md')
    const editor = editorOf(page)
    await expect(editor.locator('.vditor-ir__preview > .vditor-reset--error')).toHaveCount(MATHJAX.length + NEITHER.length)
    await caretInMultline(page)
    await page.keyboard.type('+f')
    const edited = MULTLINE.replace('+d+e', '+d+e+f')
    await expect.poll(async () => (await mathStates(editor, IR_PREVIEW))[edited]?.kind).toBe('error')
    await expect(editor.locator('mjx-container')).toHaveCount(0)

    expect(await releaseMathJax(page)).toBe(1)
    await expect(editor.locator('.vditor-ir__preview mjx-container')).toHaveCount(MATHJAX.length)
    const swapped = [...MATHJAX.filter((t) => t !== MULTLINE), edited]
    // 等加载才换上的淡入，减少动态效果时时长是 0（放完就去掉）
    await expect.poll(() => stillFading(editor, IR_PREVIEW)).toEqual([])
    expect(await fades(page)).toEqual(fadesOf('ir', '0s', swapped))
    const states = await mathStates(editor, IR_PREVIEW)
    expectKinds(states, { katex: KATEX, mathjax: swapped, error: NEITHER })
    expect(states[edited].text).toContain('+d+e+f')
    // 每个公式只有一份 MathJax 的结果
    expect(await editor.locator('.vditor-ir__preview > .language-math').evaluateAll((list) => list.filter((m) => m.querySelectorAll('mjx-container').length > 1).length)).toBe(0)

    // 作业说明里的也换上了（藏着时换上的，切过来才淡入，时长也是 0）
    await page.getByRole('tab', { name: 'README.md', exact: true }).click()
    await expect(readme.locator('mjx-container')).toHaveCount(MATHJAX.length)
    await expect.poll(() => stillFading(readme, PREVIEW)).toEqual([])
    expect(await fades(page)).toEqual([...fadesOf('ir', '0s', swapped), ...fadesOf('preview', '0s', MATHJAX)].sort())
  } finally {
    await app.close()
    removeDir(root)
  }
})

/** 带框线、分隔线的表格（还用了 KaTeX 没有的 \bbox、\unicode：整个换成 MathJax 的） */
const TABLES = [
  '\\begin{array}{|c|}\\hline \\frac{a}{b}\\\\\\hline\\end{array}\\bbox{q}',
  '\\begin{array}{c|c} a&b\\\\ \\hline c&\\bbox{d}\\end{array}',
  '\\begin{array}{c:c} a&b\\\\ \\hdashline c&\\unicode{x263A}\\end{array}'
]
/** \unicode 带 [] 的（字体、高深）MathJax 按字符记下、串到之后的公式里：不支持（\let 换了名字的也一样），前后不带 [] 的照常 */
const UNICODE_OK = ['\\unicode{x2665}+2', '\\unicode{x2665}+1', '\\unicode{x2666}+1']
const UNICODE_BAD = ['\\unicode[Courier New]{x2665}', '\\let\\u\\unicode\\u[0.8,0.2][Courier New]{x2666}']
const TABLES_MD = ['# 表格', '', ...[...TABLES, UNICODE_OK[0], UNICODE_BAD[0], UNICODE_OK[1], UNICODE_BAD[1], UNICODE_OK[2]].flatMap((tex) => ['$$', tex, '$$', ''])].join('\n')

test('表格的框线、分隔线照常画（框不是实心的）；\\unicode 带 [] 的不支持，不串到别的公式', async () => {
  const { root, ctx } = await setupCourse('math-fallback-tables-', TABLES_MD)
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: ENV })
  try {
    await page.getByText('assignment-01').first().click()
    const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
    await expect(readme.locator('mjx-container')).toHaveCount(TABLES.length + UNICODE_OK.length)
    expectKinds(await mathStates(readme, PREVIEW), { katex: [], mathjax: [...TABLES, ...UNICODE_OK], error: UNICODE_BAD })
    const lines = await readme.evaluate((el) =>
      Array.from(el.querySelectorAll('g[data-mml-node="mtable"] > rect[data-frame], g[data-mml-node="mtable"] > line[data-line]'), (l) => {
        const s = getComputedStyle(l)
        return `${l.tagName}.${l.getAttribute('class')} fill=${s.fill} stroke-width=${s.strokeWidth} dash=${s.strokeDasharray}`
      })
    )
    expect(lines).toEqual([
      'rect.mjx-solid fill=none stroke-width=70px dash=none',
      'line.mjx-solid fill=none stroke-width=70px dash=none',
      'line.mjx-solid fill=none stroke-width=70px dash=none',
      'line.mjx-dashed fill=none stroke-width=70px dash=140px',
      'line.mjx-dashed fill=none stroke-width=70px dash=140px'
    ])
    // 不带 [] 的 \unicode 都是默认的字体（前面带 [] 的公式没把字体留给它们）
    const variants = await readme.evaluate(
      (el, list) =>
        list.map((tex) => {
          const m = Array.from(el.querySelectorAll('.language-math')).find((x) => x.getAttribute('data-math') === tex)
          return Array.from(m?.querySelectorAll('g[data-mml-node="mtext"] [data-variant]') ?? [], (v) => v.getAttribute('data-variant')).join(',')
        }),
      UNICODE_OK
    )
    expect(variants).toEqual(UNICODE_OK.map(() => 'normal'))
    await page.screenshot({ path: 'test-results/math-fallback-tables.png' })
  } finally {
    await app.close()
    removeDir(root)
  }
})

/** 写进 MathJax 结果里、放进页面就会去请求外部地址的（KaTeX 渲染不了，MathJax 渲染得了） */
const LOADS = [
  '\\bbox[cursor:url(http://127.0.0.1:9/c.png)]{\\begin{multline}x\\end{multline}}',
  '\\begin{multline}\\mmlToken{mi}[style="background-image:url(http://127.0.0.1:9/m.png)"]{m}\\mmlToken{mi}[href="https://example.com"]{h}\\end{multline}',
  '\\color{url(http://127.0.0.1:9/f.svg#a)}{\\begin{multline}y\\end{multline}}'
]
const TEACHER = { GIT_AUTHOR_NAME: 'M RY', GIT_AUTHOR_EMAIL: 'mry@school.example', GIT_COMMITTER_NAME: 'M RY', GIT_COMMITTER_EMAIL: 'mry@school.example' }

test('老师的评语：KaTeX 渲染不了的也换成 MathJax 的结果，结果里会请求外部地址的属性去掉；报错只当文字', async () => {
  const root = makeTempDir('math-fallback-feedback-')
  const ctx = testContext(root)
  const fx = await createCourseFixture(root, { 'assignment-01/README.md': '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  // 学生交了作业，老师往作业库推了评语（打开应用之前：卡片上是「评语」）
  await fx.remoteStudentCommit({ 'assignment-01/answer.md': '答案\n' }, '提交作业 1')
  const work = join(root, 'remote', 'grader')
  await git(root, ['clone', fx.originBare, work])
  writeFileSync(join(work, 'assignment-01', 'feedback.md'), [MATH, ...LOADS.flatMap((tex) => ['$$', tex, '$$', ''])].join('\n'))
  await git(work, ['add', '-A'])
  await git(work, ['commit', '-m', 'feedback'], TEACHER)
  await git(work, ['push', 'origin', 'HEAD:main'])
  const course = await cloneFixtureCourse(ctx, fx)
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: ENV })
  const csp: string[] = []
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text())
  })
  try {
    await nav(page, '作业看板').click()
    await page.getByRole('radio', { name: /^历史作业/ }).click()
    const file = join(ctx.paths.userData, 'feedback.json')
    await expect.poll(() => existsSync(file) && !!JSON.parse(readFileSync(file, 'utf8')).courses?.[course.id]).toBe(true)
    await page.locator('article').filter({ hasText: 'assignment-01' }).getByRole('button', { name: '评语：作业 1', exact: true }).click()
    const md = page.getByRole('dialog', { name: /^老师的评语 · / }).locator('.vditor-reset')
    await expect(md.locator('mjx-container')).toHaveCount(MATHJAX.length + LOADS.length)
    const states = await mathStates(md, PREVIEW)
    expectKinds(states, { katex: KATEX, mathjax: [...MATHJAX, ...LOADS], error: NEITHER })
    expect(states[NEITHER[1]]).toMatchObject({ elements: 0, text: expect.stringContaining('<b>x</b>') })
    expect(states[MULTLINE].text).toContain('+d+e')
    expect(
      await md.evaluate((el) =>
        Array.from(el.querySelectorAll('mjx-container, mjx-container *')).flatMap((e) =>
          Array.from(e.attributes)
            .filter((a) => /url|image-set|\\/i.test(a.value) || /href$/i.test(a.name))
            .map((a) => `${e.tagName} ${a.name}=${a.value}`)
        )
      )
    ).toEqual([])
    // 鼠标停在 \bbox[cursor:url(…)] 的公式上（MATHJAX 的都在它前面）：也不去取光标图片
    await md.locator('mjx-container').nth(MATHJAX.length).hover()
    await page.waitForTimeout(300)
    expect(csp).toEqual([])
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('还原读到哪：上面的公式还在等 MathJax（KaTeX 渲染不了）时一直跟着，换上（变高）之后还在原来那一段', async () => {
  const para = (i: number): string => `第 ${i} 段：这是一段用来把编辑器撑满的文字。`
  const doc = (tex: string): string => ['# 读到哪', '', ...[1, 2, 3, 4].flatMap(() => ['$$', tex, '$$', '']), ...Array.from({ length: 80 }, (_, i) => [para(i + 1), '']).flat()].join('\n')
  const { root, ctx, dir } = await setupCourse('math-fallback-position-', '# 作业 1\n', doc('\\begin{aligned}x&=1\\\\y&=2\\end{aligned}'))
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: ENV })
  try {
    await page.getByText('assignment-01').first().click()
    await openFile(page, 'answer.md')
    const editor = editorOf(page)
    await expect(editor.locator('.katex')).toHaveCount(4)
    /** 第 60 段离编辑区顶上多远（差不到 2px 的算 80） */
    const offset = (): Promise<number> =>
      editor.evaluate((el) => {
        const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.includes('第 60 段'))
        if (!p) throw new Error('找不到第 60 段')
        const y = p.getBoundingClientRect().top - el.getBoundingClientRect().top
        return Math.abs(y - 80) < 2 ? 80 : Math.round(y)
      })
    // 像用户转滚轮那样把第 60 段滚到顶上往下 80px，关了标签
    await editor.evaluate((el) => {
      const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.includes('第 60 段'))!
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top - 80
    })
    await frames(page)
    expect(await offset()).toBe(80)
    await page.getByRole('button', { name: '关闭 answer.md' }).click()
    await expect(page.getByRole('tab', { name: 'answer.md', exact: true })).toHaveCount(0)

    // 在别处把公式改成 KaTeX 渲染不了的（块数不变）；MathJax 还没加载好时打开：KaTeX 的报错只有一行，MathJax 的有四行高
    writeFileSync(join(dir, 'answer.md'), doc('\\begin{eqnarray}x&=&1\\\\y&=&2\\\\z&=&3\\\\w&=&4\\end{eqnarray}'))
    await holdMathJax(page)
    await openFile(page, 'answer.md')
    await expect(editor.locator('.vditor-ir__preview > .vditor-reset--error')).toHaveCount(4)
    await expect.poll(offset).toBe(80)
    // 比还原时等内容稳定的 10 帧久得多
    await page.waitForTimeout(600)
    expect(await releaseMathJax(page)).toBe(1)
    await expect(editor.locator('.vditor-ir__preview mjx-container')).toHaveCount(4)
    await expect.poll(offset).toBe(80)
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('同学的同一个文件：只用 KaTeX，渲染不了的显示 KaTeX 的红字，不加载 MathJax', async () => {
  // GitHub API 的桩：一位同学 alice，她改了 assignment-01/answer.md
  const stub: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stub')
    const send = (status: number, body: unknown): void => {
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
    }
    const p = url.pathname
    if (p === '/repos/e2e-teacher/2026-CLASS/forks')
      return send(200, url.searchParams.get('page') === '1' ? [{ name: '2026-CLASS', owner: { login: 'alice' }, default_branch: 'main', pushed_at: '2026-10-01T00:00:00Z' }] : [])
    if (p === '/repos/e2e-teacher/2026-CLASS/compare/main...alice:2026-CLASS:main') return send(200, { ahead_by: 1, files: [{ filename: 'assignment-01/answer.md' }] })
    if (p === '/repos/alice/2026-CLASS/contents/assignment-01')
      return send(200, [{ type: 'file', name: 'answer.md', path: 'assignment-01/answer.md', size: Buffer.byteLength(MATH), sha: 'answer' }])
    if (p === '/repos/alice/2026-CLASS/contents/assignment-01/answer.md' && req.headers.accept === 'application/vnd.github.raw+json') {
      res.statusCode = 200
      return res.end(MATH)
    }
    send(404, { message: 'Not Found' })
  })
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r))
  const { root, ctx } = await setupCourse('math-fallback-classmates-')
  ctx.config.update((c) => {
    c.github = { tokenEnc: ctx.secrets.encrypt(TOKEN), tokenSource: 'manual', login: 'student', scopes: ['repo'] }
    c.courses = c.courses.map((course) => ({ ...course, upstreamUrl: TEACHER_URL }))
  })
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { ...ENV, SPRINGSENSE_GITHUB_API_BASE: `http://127.0.0.1:${(stub.address() as AddressInfo).port}` } })
  try {
    await nav(page, '作业看板').click()
    await page.locator('article').filter({ has: page.getByText('assignment-01', { exact: true }) }).getByRole('button', { name: '同学已提交 1/1' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'alice', exact: true }).click()
    const md = dialog.locator('.vditor-reset')
    await expect(md.getByRole('heading', { name: '公式' })).toBeVisible()
    await expect(md.locator('.katex').first()).toBeVisible()
    await expect
      .poll(async () => Object.fromEntries(Object.entries(await mathStates(md, PREVIEW)).map(([tex, s]) => [tex, s.kind])))
      .toEqual(Object.fromEntries([...KATEX.map((t) => [t, 'katex']), ...[...MATHJAX, ...NEITHER].map((t) => [t, 'katex-error'])]))
    // 过一会儿也不会换成 MathJax：页面里根本没有加载它
    await page.waitForTimeout(500)
    await expect(md.locator('mjx-container')).toHaveCount(0)
    expect(await page.evaluate(() => ({ mathjax: 'MathJax' in window, script: !!document.querySelector('script[src*="mathjax"]') }))).toEqual({ mathjax: false, script: false })
  } finally {
    await app.close()
    stub.close()
    removeDir(root)
  }
})
