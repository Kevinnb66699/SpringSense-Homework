// AI 一键订正（工作区右栏「AI 检查」里，离线）：第一次要同意（和 AI 检查共用）；只列出要改的地方（原文所在的整行），按文件分组，AI 给的不对的去掉并说有几处；
// 改了「订正后」再应用 → 存下来的字节一个不差；跳过的不改文件；\r\n 的文件照样是 \r\n；应用前文件在磁盘上改过 → 「内容已经变了，没法应用」；
// 开着 Markdown 编辑器、又有没保存的修改时改到编辑器里（磁盘不动），⌘Z 只撤回这处订正、刚打的字还在，存好了「还没保存」的提醒就收起；重新订正时附上 AI 检查的结果；
// 开着代码编辑器时一样改到编辑器里，⌘Z 撤回（和文件一样了，提醒收起）；取消；
// 处理过的收起来（有过渡），后来才出现的块有出现的动画（切走再回来之后也是），系统设置了「减少动态效果」时过渡、动画都是 0；
// 开着「即时渲染」编辑器时同一张（没对齐的）表格里接连两处订正都用得上，存下来的和订正后的一字不差。
// AI 是本机的假接口（http://127.0.0.1 允许用 http），课程是本地裸仓库（直接写进配置，不同步），GitHub API 指向不可达的本地地址
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

const ID = 'student__2026-TEST'
const README = '# 作业 1：万有引力\n\n截止时间：2099 年 1 月 1 日 21:00\n\n1. 推导开普勒第三定律\n2. 计算同步卫星轨道半径\n\n提交 answer.md\n'
const ANSWER = '# 答案\n\n1. 由万有引力提供向心力推出 T² ∝ a³\n2. r = 4.2 × 10⁷ m\n'
const NOTES = 'line one\r\nline two\r\n'
const DRAFT = '# 草稿\n\n第一段内容。\n\n第二段内容。\n'
const CALC = 'x = 1\nprint(x)\n'

interface Seen {
  kind: 'extract' | 'estimate' | 'check' | 'fix' | 'other'
  body: { response_format?: unknown; messages: { content: string }[] }
  aborted: boolean
}

const FIX_REPLY = {
  edits: [
    { file: 'answer.md', find: '2. r = 4.2 × 10⁷ m', replace: '2. r ≈ 4.2 × 10⁷ m', reason: '这是近似值' },
    { file: 'answer.md', find: 'T² ∝ a³', replace: 'T² ∝ r³', reason: '用题目里的符号' },
    { file: 'notes.txt', find: 'line two\n', replace: 'line 2\nline three\n', reason: '补上第三行' },
    { file: 'open.md', find: '第一段内容。', replace: '第一段内容（订正）。', reason: '标出订正' },
    { file: 'calc.py', find: 'x = 1', replace: 'x = 2', reason: '初值应该是 2' },
    // 下面这些本地校验时去掉：文件没发送、原文找不到、原文不止一处、笔记本不能订正
    { file: 'missing.md', find: 'a', replace: 'b', reason: '' },
    { file: 'answer.md', find: '不存在的一句', replace: 'x', reason: '' },
    { file: 'answer.md', find: '. ', replace: '、', reason: '' },
    { file: 'lab.ipynb', find: 'print(1)', replace: 'print(2)', reason: '' }
  ]
}
const CHECK_REPLY = {
  verdict: 'needs_work',
  summary: '第 2 题缺少推导过程。',
  checklist: [{ requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果，没有过程' }],
  suggestions: [{ file: 'answer.md', text: '第 2 题补上推导。' }]
}

const card = (page: Page, title: string): Locator => page.locator('article').filter({ has: page.getByRole('button', { name: title, exact: true }) })

test('AI 一键订正：只列出改动，改了再应用、跳过、\\r\\n、内容变了、改到开着的编辑器里再 ⌘Z、附上检查结果、取消、减少动态效果', async () => {
  const seen: Seen[] = []
  /** 订正请求怎么回：ok 正常；hang 一直不回（直到应用取消） */
  let fixMode: 'ok' | 'hang' = 'ok'
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => (raw += c.toString()))
    req.on('end', () => {
      const body = (raw ? JSON.parse(raw) : { messages: [] }) as Seen['body']
      const system = body.messages[0]?.content ?? ''
      const kind: Seen['kind'] = system.includes('作业信息提取')
        ? 'extract'
        : system.includes('用时估计')
          ? 'estimate'
          : system.includes('作业检查助手')
            ? 'check'
            : system.includes('作业订正助手')
              ? 'fix'
              : 'other'
      const entry: Seen = { kind, body, aborted: false }
      seen.push(entry)
      if (req.headers.authorization !== 'Bearer sk-local') return void res.writeHead(401).end('{"error":"bad key"}')
      const reply = (content: unknown): void => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }))
      }
      if (kind === 'extract')
        return reply({ is_assignment: true, title: '万有引力', summary: '推导和计算。', requirements: ['提交 answer.md'], deadline: '2099-01-01T21:00:00+08:00', deadline_text: null })
      if (kind === 'estimate') return reply({ minutes: 60, basis: '两道题' })
      if (kind === 'check') return reply(CHECK_REPLY)
      if (kind === 'fix') {
        if (fixMode === 'hang') return void res.on('close', () => (entry.aborted = true))
        return reply(FIX_REPLY)
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`

  const root = makeTempDir('ai-fix-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': README })
  const course = await cloneFixtureCourse(ctx, fixture, ID)
  const lab = JSON.stringify({ cells: [{ cell_type: 'code', source: ['print(1)'], outputs: [] }] })
  writeLocal(course, { 'assignment-01/answer.md': ANSWER, 'assignment-01/open.md': DRAFT, 'assignment-01/calc.py': CALC, 'assignment-01/lab.ipynb': lab })
  const inRepo = (name: string): string => join(course.localPath, 'assignment-01', name)
  writeFileSync(inRepo('notes.txt'), NOTES)
  const file = (name: string): string => readFileSync(inRepo(name), 'utf8')
  ctx.config.update((c) => {
    c.deepseek.providers = [{ id: 'local', name: '本地 AI', baseUrl: base, model: 'local-model', apiKeyEnc: ctx.secrets.encrypt('sk-local'), jsonMode: true }]
    c.deepseek.providerId = 'local'
  })

  let launched: LaunchedApp | null = null
  try {
    launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
    const { page } = launched
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    const editor = (): Locator => page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
    /** 状态栏的「未保存（⌘S 保存）」 */
    const unsaved = (): Locator => page.getByRole('button', { name: /^未保存/ })
    /** 编辑区里的字（去掉 Vditor 的零宽空格），段落之间一个换行 */
    const editorText = (): Promise<string> => editor().evaluate((el) => (el as HTMLElement).innerText.replace(/​/g, '').replace(/\n+/g, '\n').trim())
    /** 光标放到编辑区里含 s 的字后面 */
    const caretAfter = (s: string): Promise<void> =>
      editor().evaluate((el, t) => {
        ;(el as HTMLElement).focus()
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
        throw new Error(`编辑区里没有「${t}」`)
      }, s)

    // ---- 进作业，先在编辑器里打开 open.md，再到「AI 检查」 ----
    await card(page, '万有引力').getByRole('button', { name: '万有引力', exact: true }).click()
    await page.getByRole('tree').getByText('open.md', { exact: true }).click()
    await expect(page.getByRole('tab', { name: 'open.md', exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(editor()).toContainText('第二段内容。')
    await page.getByRole('tab', { name: 'AI 检查' }).click()
    const panel = page.getByRole('region', { name: 'AI 检查' })
    const fix = panel.getByRole('group', { name: 'AI 一键订正' })
    const change = (n: number): Locator => fix.getByRole('group', { name: `第 ${n} 处订正` })
    await expect(fix.getByText('AI 不会直接改你的文件')).toBeVisible()
    await expect(fix.getByText(`会把下面列出的作业要求和文件内容发送给 本地 AI（${new URL(base).host}）`)).toBeVisible()
    expect(seen.filter((s) => s.kind === 'fix')).toHaveLength(0)

    // ---- 第一次：同意并一键订正 ----
    await fix.getByRole('button', { name: '同意并一键订正' }).click()
    await expect(fix.getByText('AI 列出了 5 处订正。')).toBeVisible()
    await expect(fix.getByText('另外有 4 处没有用上，已经去掉了（原文在文件里找不到或不止一处、和别的订正重叠、没有改动、不是能订正的文件，或者超过了 30 处）。')).toBeVisible()
    await expect(fix.getByText('还剩 5 处')).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-fix-list.png' })
    const sent = seen.filter((s) => s.kind === 'fix')
    expect(sent).toHaveLength(1)
    expect(sent[0].body.response_format).toEqual({ type: 'json_object' })
    const user = sent[0].body.messages[1].content
    expect(user).toContain(`=== 文件：assignment-01/answer.md ===\n<<<\n${ANSWER}\n>>>`)
    expect(user).toContain('2. 计算同步卫星轨道半径')
    expect(user).toContain('只读的文件（只作参考，不要订正）：assignment-01/lab.ipynb（Jupyter 笔记本）')
    expect(user).not.toContain('上一次 AI 检查的结果')
    // 同意是和 AI 检查共用的：检查那边也不再问
    await expect(panel.getByRole('button', { name: '开始检查' })).toBeEnabled()

    // 只列出要改的地方（按文件、在文件里的先后），不是整个文件
    await expect(fix.getByRole('group', { name: /^第 \d 处订正$/ })).toHaveCount(5)
    await expect(change(1)).toContainText('用题目里的符号')
    await expect(change(2)).toContainText('这是近似值')
    await expect(change(3)).toContainText('初值应该是 2')
    await expect(change(4)).toContainText('补上第三行')
    await expect(change(5)).toContainText('标出订正')
    await expect(change(2).getByLabel('原来')).toHaveText('2. r = 4.2 × 10⁷ m')
    await expect(change(2).getByLabel('订正后')).toHaveValue('2. r ≈ 4.2 × 10⁷ m')
    // 改的是一行里的一小段：原来、订正后都带上这一行里前后的字（输入框里只有要改的那一段）
    await expect(change(1).getByLabel('原来')).toHaveText('1. 由万有引力提供向心力推出 T² ∝ a³')
    await expect(change(1).getByLabel('订正后')).toHaveValue('T² ∝ r³')
    await expect(change(1).getByLabel('订正后').locator('..')).toContainText('1. 由万有引力提供向心力推出 ')
    await expect(fix).not.toContainText('print(x)')
    await expect(fix).not.toContainText('# 答案')
    // 每处订正的外框有过渡（处理过的收起来）
    const durations = (n: number): Promise<string> => change(n).evaluate((el) => getComputedStyle(el.closest('[data-reveal]')!).transitionDuration)
    expect(await durations(1)).not.toMatch(/^0s(, 0s)*$/)
    /** 这个块出现时放的动画（外框上的） */
    const appearing = (l: Locator): Promise<string> => l.evaluate((el) => getComputedStyle(el.closest('[data-reveal]')!).animationName)

    // ---- 跳过：文件不动，这一处收起来 ----
    await change(1).getByRole('button', { name: '跳过' }).click()
    await expect(fix.getByRole('group', { name: /^第 \d 处订正$/ })).toHaveCount(4)
    await expect(change(1)).toHaveCount(0)
    expect(file('answer.md')).toBe(ANSWER)

    // ---- 改了「订正后」再应用（文件没开着：直接改文件）：存下来的字节一个不差 ----
    const mine = '2. r = ∛(GMT²/4π²) ≈ 4.22 × 10⁷ m'
    await change(2).getByLabel('订正后').fill(mine)
    await change(2).getByRole('button', { name: '应用' }).click()
    await expect(change(2)).toHaveCount(0)
    expect(file('answer.md')).toBe(ANSWER.replace('2. r = 4.2 × 10⁷ m', mine))
    await expect(fix.getByText('还剩 3 处')).toBeVisible()

    // ---- 应用之前文件在磁盘上改过了：原文找不到，不改。先切走再回来（这一节重新画出来时已经有结果了）：后来才出现的提示照样有出现的动画 ----
    await page.getByRole('tab', { name: '历史' }).click()
    await page.getByRole('tab', { name: 'AI 检查' }).click()
    await expect(change(3)).toBeVisible()
    writeFileSync(inRepo('calc.py'), 'x = 3\nprint(x)\n')
    await change(3).getByRole('button', { name: '应用' }).click()
    await expect(change(3).getByText('内容已经变了，没法应用')).toBeVisible()
    expect(await appearing(change(3).getByText('内容已经变了，没法应用'))).toMatch(/revealIn/)
    expect(file('calc.py')).toBe('x = 3\nprint(x)\n')
    await change(3).getByRole('button', { name: '跳过' }).click()
    await expect(change(3)).toHaveCount(0)

    // ---- \r\n 的文件：换上去的几行也是 \r\n ----
    await change(4).getByRole('button', { name: '应用' }).click()
    await expect(change(4)).toHaveCount(0)
    expect(file('notes.txt')).toBe('line one\r\nline 2\r\nline three\r\n')

    // ---- 开着 Markdown 编辑器、又打了字没保存：改到编辑器里，磁盘不动；⌘Z 只撤回这处订正 ----
    await page.getByRole('tab', { name: 'open.md', exact: true }).click()
    await caretAfter('第二段内容。')
    await page.keyboard.type('补', { delay: 30 })
    await expect(unsaved()).toBeVisible()
    await change(5).getByRole('button', { name: '应用' }).click()
    await expect(change(5)).toHaveCount(0)
    await expect.poll(editorText).toMatch(/第一段内容（订正）。\n第二段内容。补$/)
    expect(file('open.md')).toBe(DRAFT)
    await expect(unsaved()).toBeVisible()
    await expect(fix.getByText('都处理完了', { exact: true })).toBeVisible()
    await expect(fix.getByText('这些订正都处理完了：应用了 3 处，跳过了 2 处。')).toBeVisible()
    await expect(fix.getByText(/订正改到了打开着的文件里，文件还没保存/)).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-fix-done.png' })
    await caretAfter('第二段内容。补')
    await page.keyboard.press('Meta+Z')
    await expect.poll(editorText).toMatch(/草稿\n第一段内容。\n第二段内容。补$/)
    // 撤回了订正、刚打的字还没保存：还提醒；存好了就收起
    await expect(fix.getByText(/文件还没保存/)).toBeVisible()
    await page.keyboard.press('Meta+S')
    await expect.poll(() => file('open.md')).toBe('# 草稿\n\n第一段内容。\n\n第二段内容。补\n')
    await expect(unsaved()).toHaveCount(0)
    await expect(fix.getByText(/文件还没保存/)).toHaveCount(0)

    // ---- 先 AI 检查（不用再同意），重新订正时附上检查的结果；已经改掉了的原文找不到了，去掉 ----
    await panel.getByRole('button', { name: '开始检查' }).click()
    await expect(panel.getByText('大部分完成了，还有地方要改')).toBeVisible()
    writeFileSync(inRepo('calc.py'), CALC)
    await fix.getByRole('button', { name: '重新订正' }).click()
    await expect(fix.getByText('AI 列出了 3 处订正（参考了上一次 AI 检查的结果）。')).toBeVisible()
    await expect(fix.getByText('另外有 6 处没有用上，已经去掉了（原文在文件里找不到或不止一处、和别的订正重叠、没有改动、不是能订正的文件，或者超过了 30 处）。')).toBeVisible()
    const second = seen.filter((s) => s.kind === 'fix')
    expect(second).toHaveLength(2)
    expect(second[1].body.messages[1].content).toContain('上一次 AI 检查的结果（请优先订正这里指出的问题）：')
    expect(second[1].body.messages[1].content).toContain('    - 部分满足：计算同步卫星轨道半径（只有结果，没有过程）')
    expect(second[1].body.messages[1].content).toContain(mine)
    await expect(change(1)).toContainText('用题目里的符号')
    await expect(change(2)).toContainText('初值应该是 2')
    await expect(change(3)).toContainText('标出订正')

    // ---- 开着代码编辑器（CodeMirror）：改到编辑器里，磁盘不动；⌘Z 撤回后又和磁盘上的一样，不再是未保存 ----
    await page.getByRole('tree').getByText('calc.py', { exact: true }).click()
    await expect(page.getByRole('tab', { name: 'calc.py', exact: true })).toHaveAttribute('aria-selected', 'true')
    const code = page.locator('.cm-content').filter({ visible: true }).first()
    await expect(code).toContainText('print(x)')
    await change(2).getByRole('button', { name: '应用' }).click()
    await expect(change(2)).toHaveCount(0)
    await expect(code).toContainText('x = 2')
    await expect(unsaved()).toBeVisible()
    await expect(fix.getByText(/文件还没保存/)).toBeVisible()
    expect(file('calc.py')).toBe(CALC)
    await code.click()
    await page.keyboard.press('Meta+Z')
    await expect(code).toContainText('x = 1')
    await expect(unsaved()).toHaveCount(0)
    await expect(fix.getByText(/文件还没保存/)).toHaveCount(0)

    // ---- 取消：请求被中止，回到原来的结果，不报错 ----
    fixMode = 'hang'
    await fix.getByRole('button', { name: '重新订正' }).click()
    await expect(fix.getByText(/AI 正在写订正/)).toBeVisible()
    expect(await appearing(fix.getByText(/AI 正在写订正/))).toMatch(/revealIn/)
    await expect(panel.getByRole('button', { name: '重新检查' })).toBeDisabled()
    // 提交面板里的「AI 检查」也不会在订正进行中开始检查
    await page.getByRole('tab', { name: /^提交/ }).click()
    await page.getByRole('button', { name: 'AI 检查', exact: true }).click()
    await expect(fix.getByText(/AI 正在写订正/)).toBeVisible()
    await expect(panel.getByText(/AI 正在对照作业要求检查/)).toHaveCount(0)
    await expect.poll(() => seen.filter((s) => s.kind === 'fix').length).toBe(3)
    await fix.getByRole('button', { name: '取消订正' }).click()
    await expect(fix.getByRole('button', { name: '重新订正' })).toBeVisible()
    await expect.poll(() => seen.filter((s) => s.kind === 'fix').at(-1)?.aborted).toBe(true)
    await expect(fix.getByText('订正没有完成')).toHaveCount(0)
    await expect(change(1)).toBeVisible()
    // 标题里的「还剩 N 处」订正进行中不显示，回来时淡入
    expect(await fix.getByText('还剩 2 处').evaluate((el) => getComputedStyle(el).animationName)).toMatch(/fadeIn/)
    expect(seen.filter((s) => s.kind === 'check')).toHaveLength(1)

    // ---- 减少动态效果：过渡是 0，跳过之后直接没了 ----
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await expect.poll(() => durations(1)).toMatch(/^0s(, 0s)*$/)
      expect(await appearing(change(1))).toMatch(/revealIn/)
      expect(await change(1).evaluate((el) => getComputedStyle(el.closest('[data-reveal]')!).animationDuration)).toBe('0s')
      expect(await fix.getByText('还剩 2 处').evaluate((el) => `${getComputedStyle(el).transitionDuration} ${getComputedStyle(el).animationDuration}`)).toBe('0s 0s')
      await change(1).getByRole('button', { name: '跳过' }).click()
      await expect(fix.getByRole('group', { name: /^第 \d 处订正$/ })).toHaveCount(1)
      expect(file('answer.md')).toBe(ANSWER.replace('2. r = 4.2 × 10⁷ m', mine))
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
  } finally {
    await launched?.app.close()
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
    removeDir(root)
  }
})

test('开着「即时渲染」编辑器时，同一张表格里接连应用两处订正：都用得上，存下来的和订正后的一字不差（表格不重新对齐）；之后改别处表格也不动', async () => {
  // 老师模板那样没对齐的表格（Lute 转出来会补空格对齐）
  const TABLE = '# 答案\n\n| 题号 | 答案 |\n|---|---|\n| 1 | 3 |\n| 2 | 5 |\n\n备注：见课本。\n'
  const FIXED = TABLE.replace('| 1 | 3 |', '| 1 | 4 |').replace('| 2 | 5 |', '| 2 | 6 |')
  const reply = (system: string): unknown =>
    system.includes('作业信息提取')
      ? { is_assignment: true, title: '万有引力', summary: '推导和计算。', requirements: ['提交 table.md'], deadline: '2099-01-01T21:00:00+08:00', deadline_text: null }
      : system.includes('用时估计')
        ? { minutes: 60, basis: '两道题' }
        : system.includes('作业订正助手')
          ? {
              edits: [
                { file: 'table.md', find: '| 1 | 3 |', replace: '| 1 | 4 |', reason: '第 1 题算错了' },
                { file: 'table.md', find: '| 2 | 5 |', replace: '| 2 | 6 |', reason: '第 2 题算错了' }
              ]
            }
          : null
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => (raw += c.toString()))
    req.on('end', () => {
      const body = (raw ? JSON.parse(raw) : { messages: [] }) as Seen['body']
      const content = reply(body.messages[0]?.content ?? '')
      if (!content) return void res.writeHead(404).end()
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  const root = makeTempDir('ai-fix-table-')
  const ctx = testContext(root)
  const course = await cloneFixtureCourse(ctx, await createCourseFixture(root, { 'assignment-01/README.md': README }), ID)
  writeLocal(course, { 'assignment-01/table.md': TABLE })
  const file = (): string => readFileSync(join(course.localPath, 'assignment-01', 'table.md'), 'utf8')
  ctx.config.update((c) => {
    c.deepseek.providers = [{ id: 'local', name: '本地 AI', baseUrl: base, model: 'local-model', apiKeyEnc: ctx.secrets.encrypt('sk-local'), jsonMode: true }]
    c.deepseek.providerId = 'local'
  })
  let launched: LaunchedApp | null = null
  try {
    launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
    const { page } = launched
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await card(page, '万有引力').getByRole('button', { name: '万有引力', exact: true }).click()
    await page.getByRole('tree').getByText('table.md', { exact: true }).click()
    const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
    await expect(editor).toContainText('备注：见课本。')
    await page.getByRole('tab', { name: 'AI 检查' }).click()
    const fix = page.getByRole('region', { name: 'AI 检查' }).getByRole('group', { name: 'AI 一键订正' })
    await fix.getByRole('button', { name: '同意并一键订正' }).click()
    await expect(fix.getByText(/^AI 列出了 2 处订正。/)).toBeVisible()
    for (const n of [1, 2]) {
      await fix.getByRole('group', { name: `第 ${n} 处订正` }).getByRole('button', { name: '应用' }).click()
      await expect(fix.getByRole('group', { name: `第 ${n} 处订正` })).toHaveCount(0)
    }
    await expect(fix.getByText('这些订正都处理完了：应用了 2 处，跳过了 0 处。')).toBeVisible()
    await expect(editor).toContainText('6')
    // 改在编辑器里（磁盘不动）；⌘S 存下来的就是订正后的
    expect(file()).toBe(TABLE)
    await editor.getByText('备注：见课本。').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Meta+S')
    await expect.poll(file).toBe(FIXED)
    // 接着在别的段落里打字再存：只有那一段变了
    await page.keyboard.type('补', { delay: 30 })
    await page.keyboard.press('Meta+S')
    await expect.poll(file).toBe(FIXED.replace('备注：见课本。', '备注：见课本。补'))
  } finally {
    await launched?.app.close()
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
    removeDir(root)
  }
})
