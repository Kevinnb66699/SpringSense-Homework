// 公式排版（离线）：行内公式不能画出盖住上下行文字的底色框；很宽的块级公式不能伸出它的框（放不下时框里横向滚动，
// 滚动条一直看得见，滚到最右也留着内边距）；\tag 编号不能叠在公式上；$ 后面紧跟数字也是行内公式（#25，和 Obsidian 一样）。
// 作业说明（只读预览）和编辑器（即时渲染）各查一遍。
import { expect, test, type Locator } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp } from './app'

const MATH = [
  '### 2. 坐标分量与行列式',
  '',
  '已知笛卡尔右手基底满足 $\\hat i\\times\\hat j=\\hat k$ 等循环关系，同底自叉乘为零。设 $\\vec a=(a_x,a_y,a_z),\\vec b=(b_x,b_y,b_z)$。',
  '将 $\\vec a\\times\\vec b$ 按基底展开（写全 9 项），证明：',
  '',
  '$$',
  '\\vec a\\times\\vec b=(a_yb_z-a_zb_y)\\hat i+(a_zb_x-a_xb_z)\\hat j+(a_xb_y-a_yb_x)\\hat k=\\det\\begin{pmatrix}\\hat i&\\hat j&\\hat k\\\\a_x&a_y&a_z\\\\b_x&b_y&b_z\\end{pmatrix}',
  '$$',
  '',
  '带编号的宽公式和短公式：',
  '',
  '$$',
  '\\vec a\\times\\vec b=(a_yb_z-a_zb_y)\\hat i+(a_zb_x-a_xb_z)\\hat j+(a_xb_y-a_yb_x)\\hat k=\\det\\begin{pmatrix}\\hat i&\\hat j&\\hat k\\\\a_x&a_y&a_z\\\\b_x&b_y&b_z\\end{pmatrix} \\tag{2}',
  '$$',
  '',
  '$$',
  'E=mc^2 \\tag{1}',
  '$$',
  '',
  // issue #25：第 3 个公式以数字开头，以前它的 $ 被当成文字，后面的 $ 全配错了对
  '在本题简化模型中，设最大垂直加速度不得超过 $k = 1385\\,\\text{km/h}^2$ （加速度单位为 $\\text{km/h}^2$，约合 $0.107\\text{ m/s}^2$）。如果一架客机的巡航高度为 $h = 11,000\\text{ m} = 11\\text{ km}$，水平巡航速度为 $v = 480\\text{ km/h}$，那么飞行员至少应该在距离机场多远处（即求最小水平距离 $l$，单位：$\\text{km}$）开始下降？',
  ''
].join('\n')
const FORMULAS = 13

/** 公式外面的文字里落单的 $（公式没认出来、配错了对）；编辑器里公式的 $ 标记、块级公式的 $$ 不算 */
async function strayDollars(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const found: string[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode())
      if (n.textContent?.includes('$') && !n.parentElement?.closest('.language-math, .vditor-ir__marker, [data-type="math-block"]')) found.push(n.textContent)
    return found
  })
}

/**
 * 在 scope 里找公式排版问题：
 * - 行内公式（以及它外面到段落为止的每一层）画了底色的，底色框不能和段落里别的文字重叠；
 * - 块级公式的内容不能伸出框外（框是横向滚动的除外）；放不下时滚动条不滚也看得见，滚到两头都离框边有内边距；
 * - \tag 编号滚到哪都不叠在公式上；放得下的带编号公式居中、编号靠右。
 */
async function mathProblems(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const problems: string[] = []
    const painted = (el: Element): boolean => {
      const bg = getComputedStyle(el).backgroundColor
      return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent'
    }
    const overlap = (a: DOMRect, b: DOMRect): boolean => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
    for (const math of Array.from(root.querySelectorAll<HTMLElement>('.language-math'))) {
      if (!math.querySelector('.katex')) continue
      const block = math.querySelector('.katex-display') !== null || getComputedStyle(math).display === 'block'
      if (block) {
        // 框不能伸出正文；公式最右边的部分要落在框里（框能横向滚动时先滚到最右）
        const box = math.getBoundingClientRect()
        if (box.right > root.getBoundingClientRect().right + 1) problems.push('块级公式的框伸出了正文')
        const scrolls = getComputedStyle(math).overflowX !== 'visible'
        const wide = math.scrollWidth > math.clientWidth + 1
        const bases = (): DOMRect[] => Array.from(math.querySelectorAll('.katex-html .base'), (b) => b).filter((b) => !b.closest('.tag')).map((b) => b.getBoundingClientRect())
        const tag = math.querySelector('.katex-html > .tag')
        const tagHits = (): boolean => !!tag && bases().some((b) => overlap(b, tag.getBoundingClientRect()))
        const label = `块级公式「${math.textContent?.slice(0, 10)}」`
        if (wide && math.offsetHeight <= math.clientHeight) problems.push(`${label}放不下，但不滚就看不到滚动条`)
        const left = Math.min(...bases().map((b) => b.left))
        if (left - box.left < 12) problems.push(`${label}开头贴着框的左边（${Math.round(left - box.left)}px）`)
        if (tagHits()) problems.push(`${label}的编号叠在公式上（没滚动时）`)
        if (scrolls) math.scrollLeft = math.scrollWidth
        const right = Math.max(...bases().map((b) => b.right))
        if (right > box.right + 1) problems.push(`${label}伸出框外 ${Math.round(right - box.right)}px（${scrolls ? '滚到最右也看不全' : '框不能横向滚动'}）`)
        else if (wide && box.right - right < 12) problems.push(`${label}滚到最右，结尾贴着框的右边（${Math.round(box.right - right)}px）`)
        if (tagHits()) problems.push(`${label}的编号叠在公式上（滚到最右时）`)
        if (tag && tag.getBoundingClientRect().right > box.right + 1) problems.push(`${label}滚到最右也看不到编号`)
        if (tag && !wide) {
          // 放得下：公式居中（左右内边距各 16px 之间），编号靠右
          const center = (Math.min(...bases().map((b) => b.left)) + right) / 2
          if (Math.abs(center - (box.left + box.right) / 2) > 3) problems.push(`${label}带编号时没有居中（偏 ${Math.round(center - (box.left + box.right) / 2)}px）`)
          if (box.right - 16 - tag.getBoundingClientRect().right > 3) problems.push(`${label}的编号没有靠右`)
        }
        // 上下也不能被框裁掉（矩阵的大括号最高）
        if (bases().some((b) => b.top < box.top - 1 || b.bottom > box.bottom + 1)) problems.push(`${label}上下被框裁掉`)
        math.scrollLeft = 0
        continue
      }
      const para = math.closest('p, li, td, th, h1, h2, h3, h4, h5, h6') ?? root
      // 段落里不属于公式的文字（每一行一块）
      const text: DOMRect[] = []
      const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent?.trim() || n.parentElement?.closest('.language-math, .vditor-ir__marker, .vditor-ir__marker--pre')) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        text.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0))
      }
      for (let el: Element | null = math; el && el !== para; el = el.parentElement) {
        if (!painted(el)) continue
        const r = el.getBoundingClientRect()
        const hit = text.find((t) => overlap(r, t))
        if (hit) problems.push(`行内公式「${math.textContent?.slice(0, 12)}」的底色框（${el.className}）盖住了文字，框 ${Math.round(r.top)}–${Math.round(r.bottom)}，文字 ${Math.round(hit.top)}–${Math.round(hit.bottom)}`)
      }
    }
    return problems
  })
}

test('公式：行内公式的底色不盖住上下行文字，宽的块级公式不伸出框外（作业说明预览和编辑器）', async () => {
  const root = makeTempDir('math-layout-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': `# 叉乘\n\n截止时间：2099 年 1 月 1 日 21:00\n\n${MATH}` })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/answer.md': MATH })
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  try {
    await page.getByText('assignment-01').first().click()

    // 作业说明：只读预览
    const readme = page.locator('.vditor-reset').filter({ visible: true }).first()
    await expect(readme.locator('.katex')).toHaveCount(FORMULAS)
    await page.screenshot({ path: 'test-results/math-readme.png' })
    expect(await mathProblems(readme)).toEqual([])
    expect(await strayDollars(readme)).toEqual([])
    await expect(readme.locator('p').filter({ hasText: '巡航高度' }).locator('.katex')).toHaveCount(7)

    // 编辑器（即时渲染）
    await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
    const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
    await expect(editor.locator('.vditor-ir__preview .katex')).toHaveCount(FORMULAS)
    await page.screenshot({ path: 'test-results/math-editor.png' })
    expect(await mathProblems(editor)).toEqual([])
    expect(await strayDollars(editor)).toEqual([])
    await expect(editor.locator('p').filter({ hasText: '巡航高度' }).locator('.vditor-ir__preview .katex')).toHaveCount(7)
  } finally {
    await app.close()
    removeDir(root)
  }
})
