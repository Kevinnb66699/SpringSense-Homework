// 表格排版（离线）：每一行的文字和背景要看得清（深色主题下偶数行原来是白底浅字）；单元格里的行内代码（--model、distilgpt2）、公式不能被拆开，
// 短的中文标签（资源、第一题）不能被挤成一个字一行；表格不能伸出正文被裁掉（放不下时在表格里横向滚动，滚动条不滚也看得见，滚到最右看得全）；
// 对齐行（:---: / ---:）要生效；一个词的链接不被拆开；列多但都很短的表格（成绩表）放得下就不滚动。作业说明（只读预览）和编辑器（即时渲染）、
// 浅色和深色各查一遍。编辑器里：在横向滚过的宽表格里打字，表格不跳回最左边；保存的文件里没有界面加的标记。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp } from './app'

const TABLE = [
  '## 训练参数',
  '',
  '```',
  'python sft-example.py train --model <output-model-folder> [options]',
  '```',
  '',
  '| Flag | Default | Description |',
  '| --- | --- | --- |',
  '| `--model` | *(required)* | Name of the folder to create for the fine-tuned model. |',
  '| `--base` | `distilgpt2` | Base model to fine-tune. A relative path is resolved inside `assignment-3/` (e.g. to continue training from a previously saved model folder). |',
  '| `--dataset` | `toy_sft.jsonl` | Training JSONL file. Each record is `{"text": "..."}` using `### User:` / `### Assistant:` or `### Instruction:` / `### Response:` turn markers. |',
  '| `--size` | all records | Use only the first N records of the dataset. |',
  '| `--overwrite` | off | Allow training into a model folder that already exists. |',
  '| `--assistant-only` | off | Only compute loss on the Assistant/Response turn tokens, instead of the whole sequence. |',
  '',
  '| 资源 | 地址 | 说明 |',
  '| --- | --- | --- |',
  '| 模型 | https://huggingface.co/distilbert/distilgpt2 | 作业里用到的基础模型，第一次运行时会自动下载到本地缓存目录，大约三百兆。 |',
  '| 数据 | https://huggingface.co/datasets/tatsulab/alpaca | 指令微调用的数据集，只需要前一千条记录。 |',
  '',
  '| 题号 | 分值 | 公式 | 要求 |',
  '| :---: | ---: | --- | --- |',
  '| 第一题 | 20 分 | $f(x)=\\sin x$ | 推导出导数，并说明每一步用到的求导法则，最后画出函数和导数在同一坐标系里的图像。 |',
  '',
  '| A | B | C | D | E | F | G | H |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| `assignment-3/data/toy_sft_with_a_long_name.jsonl` | `assignment-3/models/distilgpt2-sft-run-01` | `--learning-rate` | `--warmup-steps` | `--gradient-accumulation` | `--max-length` | `--eval-every` | 最后一列的备注 |',
  '',
  '| Q1 | Q2 | Q3 | Q4 | Q5 | Q6 | Q7 | Q8 | Q9 | Q10 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  '| 8 | 9 | 10 | 7 | 9 | 8 | 10 | 9 | 8 | 9 |',
  '',
  '| 资料 | 说明 |',
  '| --- | --- |',
  '| [Documentation](https://example.com/docs) | 官方文档，里面有每个参数的详细说明，以及从零开始训练和继续训练的完整例子，建议先通读一遍再开始写作业。 |',
  ''
].join('\n')
const CELLS = 18 + 6 + 4 + 8 + 10 + 2

/** 在 scope 里找表格的问题：文字和它实际背景的对比度不够、单元格里的行内代码被拆开、表格伸出正文被裁掉（或滚到最右也看不全） */
async function tableProblems(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const problems: string[] = []
    type RGBA = [number, number, number, number]
    const parse = (c: string): RGBA => {
      const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]
      return [m[0], m[1], m[2], m[3] ?? 1]
    }
    // 元素实际看到的背景：从它往外，把半透明的背景一层层叠上去
    const background = (el: Element | null): [number, number, number] => {
      const layers: RGBA[] = []
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor)
        if (c[3] > 0) layers.push(c)
        if (c[3] >= 1) break
      }
      let out: [number, number, number] = [255, 255, 255]
      for (const [r, g, b, a] of layers.reverse()) out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)]
      return out
    }
    const lum = ([r, g, b]: number[]): number => {
      const f = (v: number): number => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const contrast = (a: number[], b: number[]): number => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
      return (x + 0.05) / (y + 0.05)
    }
    const rootRight = root.getBoundingClientRect().right
    for (const table of Array.from(root.querySelectorAll<HTMLElement>('table'))) {
      // 表格（或它的滚动框）不能伸出正文
      const box = table.getBoundingClientRect()
      if (box.right > rootRight + 1) problems.push(`表格伸出正文 ${Math.round(box.right - rootRight)}px`)
      const scrolls = getComputedStyle(table).overflowX !== 'visible'
      if (table.scrollWidth > table.clientWidth + 1 && table.offsetHeight <= table.clientHeight) problems.push('表格放不下，但不滚就看不到滚动条')
      if (scrolls) table.scrollLeft = table.scrollWidth
      for (const cell of Array.from(table.querySelectorAll<HTMLElement>('th, td'))) {
        const label = `「${cell.textContent?.trim().slice(0, 16)}」`
        const r = cell.getBoundingClientRect()
        if (r.right > box.right + 1) problems.push(`单元格${label}在表格外面 ${Math.round(r.right - box.right)}px（${scrolls ? '滚到最右也看不全' : '表格不能横向滚动'}）`)
        const ratio = contrast(parse(getComputedStyle(cell).color), background(cell))
        if (ratio < 4.5) problems.push(`单元格${label}的文字看不清（对比度 ${ratio.toFixed(1)}）`)
        for (const code of Array.from(cell.querySelectorAll('code, .katex'))) {
          const lines = new Set(Array.from(code.getClientRects(), (x) => Math.round(x.top)))
          if (lines.size > 1) problems.push(`单元格里的${code.matches('code') ? '代码' : '公式'}「${code.textContent?.slice(0, 20)}」被拆成了 ${lines.size} 行`)
        }
        // 长一点的单元格不能被挤得太窄（表格放不下要横向滚动时，能换行的列会被挤成一个字一行）
        const text = cell.textContent?.trim() ?? ''
        const style = getComputedStyle(cell)
        const inner = cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        if ([...text].length > 7 && inner < 5 * parseFloat(style.fontSize)) problems.push(`单元格${label}被挤到 ${Math.round(inner)}px 宽`)
        // 短的单元格（4 个字以内）只占一行
        if (text && [...text].length <= 4 && !cell.querySelector('code, .katex')) {
          const range = document.createRange()
          range.selectNodeContents(cell)
          const lines = new Set(Array.from(range.getClientRects()).filter((x) => x.width > 0).map((x) => Math.round(x.top)))
          if (lines.size > 1) problems.push(`短单元格${label}被拆成了 ${lines.size} 行`)
        }
        // 一个词的链接（文字不是网址）不被拆开
        for (const a of Array.from(cell.querySelectorAll('a'))) {
          const words = a.textContent?.trim() ?? ''
          const lines = new Set(Array.from(a.getClientRects(), (x) => Math.round(x.top)))
          if (!/\s|^(https?:\/\/|www\.)/.test(words) && lines.size > 1) problems.push(`单元格里的链接「${words}」被拆成了 ${lines.size} 行`)
        }
        // 对齐行
        const align = cell.getAttribute('align')
        if (align && getComputedStyle(cell).textAlign !== align) problems.push(`单元格${label}应该${align === 'center' ? '居中' : '靠右'}，实际是 ${getComputedStyle(cell).textAlign}`)
      }
      table.scrollLeft = 0
    }
    return problems
  })
}

async function checkBothThemes(page: Page, scope: () => Locator, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await expect(page.locator(`html[data-theme="${scheme}"]`)).toHaveCount(1)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `test-results/table-${name}-${scheme}.png` })
    expect.soft(await tableProblems(scope()), `${name} · ${scheme}`).toEqual([])
    // 有网址的表格：网址可以断开，说明那一列不会被挤成几个字一行（至少 10 个字宽）
    const resources = scope().locator('table').filter({ hasText: '资源' })
    const desc = await resources.locator('td').last().evaluate((td) => td.clientWidth / parseFloat(getComputedStyle(td).fontSize))
    expect.soft(desc, `${name} · ${scheme} 网址旁边的说明列宽（字）`).toBeGreaterThan(10)
    // 成绩表：十列都很短，放得下就不该滚动
    const grades = scope().locator('table').filter({ hasText: 'Q10' })
    expect.soft(await grades.evaluate((t) => t.scrollWidth - t.clientWidth), `${name} · ${scheme} 成绩表不该滚动`).toBeLessThanOrEqual(1)
    for (const i of [1, 2, 3]) await scope().locator('table').nth(i).screenshot({ path: `test-results/table-${name}-${scheme}-${i}.png` })
  }
}

test('表格：深色下每一行都看得清，单元格里的代码不被拆开，宽表格不伸出正文（作业说明预览和编辑器）', async () => {
  const root = makeTempDir('table-layout-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': `# 微调\n\n截止时间：2099 年 1 月 1 日 21:00\n\n${TABLE}` })
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, { 'assignment-01/answer.md': TABLE })
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  try {
    await page.getByText('assignment-01').first().click()
    const readme = (): Locator => page.locator('.vditor-reset').filter({ visible: true }).first()
    await expect(readme().locator('table td')).toHaveCount(CELLS)
    await checkBothThemes(page, readme, 'readme')

    await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
    const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
    await expect(editor().locator('table td')).toHaveCount(CELLS)
    await checkBothThemes(page, editor, 'editor')

    // 在横向滚过的宽表格里打字：表格不跳回最左边；能换行的最后一列不会被挤成一个字一行；保存的文件里只有打的字，没有界面加的标记（data-short 等）
    const wide = editor().locator('table').nth(3)
    await wide.evaluate((t) => t.scrollTo({ left: t.scrollWidth, behavior: 'instant' }))
    const before = await wide.evaluate((t) => t.scrollLeft)
    expect(before).toBeGreaterThan(100)
    const note = wide.getByText('最后一列的备注')
    await note.click()
    // 光标放到这一格的最后
    await note.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
    })
    await page.keyboard.type('OK')
    await page.waitForTimeout(300)
    // 打字前滚到了最右边：表格被重新渲染后还在最右边（新打的字看得见）
    expect(await wide.evaluate((t) => t.scrollWidth - t.clientWidth - t.scrollLeft)).toBeLessThanOrEqual(1)
    await page.keyboard.press('Meta+S')
    const file = join(course.localPath, 'assignment-01', 'answer.md')
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('最后一列的备注OK')
    expect(readFileSync(file, 'utf8')).not.toMatch(/data-|short|bare/)
  } finally {
    await app.close()
    removeDir(root)
  }
})
