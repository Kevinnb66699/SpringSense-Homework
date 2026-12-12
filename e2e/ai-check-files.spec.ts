// AI 检查「会发送的内容」可以勾选（离线）：作业根目录的报告先分额度，子文件夹里的代码排在后面、超出上限的说清楚；
// 整个子文件夹取消 / 勾上其中一个 / 再取消，单个文件取消；发出去的请求里没有取消的文件，提示词里说是学生选择不发送；
// 一键订正按同一份勾选发；重启应用后勾选还在（按作业记在设置里）；展开子文件夹有过渡，系统设置了「减少动态效果」时是 0。
// AI 是本机的假接口（http://127.0.0.1 允许用 http），课程是本地裸仓库（直接写进配置，不同步），GitHub API 指向不可达的本地地址
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from './app'

const ID = 'student__2026-TEST'
const KEY = `${ID}/report-01`
const README = '# 期中自主研究报告\n\n截止时间：2099 年 1 月 1 日 21:00\n\n提交 Topic 1–4 的报告和项目总结\n'

interface Seen {
  kind: 'extract' | 'estimate' | 'check' | 'fix' | 'other'
  body: { messages: { content: string }[] }
}

const CHECK_REPLY = {
  verdict: 'needs_work',
  summary: '报告都写了，Topic 3 缺少实验数据。',
  checklist: [{ requirement: '提交 Topic 1–4 的报告', status: 'partly', note: 'Topic 3 缺少实验数据' }],
  suggestions: [{ file: 'Topic 3 偏振片.md', text: '补上实验数据。' }]
}

const card = (page: Page, title: string): Locator => page.locator('article').filter({ has: page.getByRole('button', { name: title, exact: true }) })

test('AI 检查勾选要发送的文件：根目录的报告先发、子文件夹整组勾选、取消的不发、一键订正也按它发、重启后还在、减少动态效果', async () => {
  const seen: Seen[] = []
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
      seen.push({ kind, body })
      const reply = (content: unknown): void => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }))
      }
      if (kind === 'extract')
        return reply({ is_assignment: true, title: '期中自主研究报告', summary: '四篇报告和总结。', requirements: ['提交 Topic 1–4 的报告'], deadline: '2099-01-01T21:00:00+08:00', deadline_text: null })
      if (kind === 'estimate') return reply({ minutes: 600, basis: '四篇报告' })
      if (kind === 'check') return reply(CHECK_REPLY)
      if (kind === 'fix') return reply({ edits: [] })
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`

  const root = makeTempDir('ai-check-files-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'report-01/README.md': README })
  const course = await cloneFixtureCourse(ctx, fixture, ID)
  // 4 篇报告各 1.4 万字 + 1000 字的笔记：额度（6 万字）只剩 3000 字给子文件夹里的代码
  const topics = ['Topic 1 光的偏振.md', 'Topic 2 双折射.md', 'Topic 3 偏振片.md', 'Topic 4 立体显示.md']
  const sized = (mark: string, n: number, fill: string): string => `${mark}\n${fill.repeat(n - mark.length - 1)}`
  writeLocal(course, {
    ...Object.fromEntries(topics.map((t, i) => [`report-01/${t}`, sized(`TOPIC_MARK_${i + 1}`, 14000, '偏')])),
    'report-01/notes.md': sized('NOTES_MARK', 1000, 'n'),
    'report-01/visualizer/index.html': sized('HTML_MARK', 1000, 'h'),
    'report-01/visualizer/src/app.js': sized('APP_MARK', 5000, 'a'),
    'report-01/visualizer/src/util.js': sized('UTIL_MARK', 1000, 'u'),
    'report-01/visualizer/.eslintrc.json': '{"root": true}'
  })
  mkdirSync(join(course.localPath, 'report-01', 'pictures'), { recursive: true })
  writeFileSync(join(course.localPath, 'report-01', 'pictures', 'fig1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
  ctx.config.update((c) => {
    c.deepseek.providers = [{ id: 'local', name: '本地 AI', baseUrl: base, model: 'local-model', apiKeyEnc: ctx.secrets.encrypt('sk-local'), jsonMode: true }]
    c.deepseek.providerId = 'local'
  })
  const saved = (): unknown => JSON.parse(readFileSync(join(ctx.paths.userData, 'config.json'), 'utf8')).aiCheckExclude
  const env = { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }

  /** 进作业、到「AI 检查」，返回「会发送的内容」 */
  const openCheck = async (page: Page): Promise<{ panel: Locator; sending: Locator }> => {
    await card(page, '期中自主研究报告').getByRole('button', { name: '期中自主研究报告', exact: true }).click()
    await page.getByRole('tab', { name: 'AI 检查' }).click()
    const panel = page.getByRole('region', { name: 'AI 检查' })
    const sending = panel.getByRole('group', { name: '会发送的内容' })
    await expect(sending.getByText('README.md')).toBeVisible()
    return { panel, sending }
  }

  let launched: LaunchedApp | null = null
  try {
    launched = await launchApp({ userData: ctx.paths.userData, env })
    let page = launched.page
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    let { panel, sending } = await openCheck(page)
    const box = (name: string): Locator => sending.getByRole('checkbox', { name: `发送 ${name}`, exact: true })
    const folderBox = (): Locator => sending.getByRole('checkbox', { name: '发送 visualizer/ 里的文件' })
    const folder = (): Locator => sending.getByRole('group', { name: 'visualizer/' })
    /** 这个文件的那一行（名字那一格带着完整路径的 title） */
    const row = (name: string): Locator => box(name).locator('xpath=ancestor::div[span[@title]][1]')
    const cutNote = (): Locator => sending.getByText(/^勾选的文件里有 \d+ 个超出了发送上限/)

    // ---- 默认都勾上：根目录的报告都发了，子文件夹里的代码排在后面，超出上限的说清楚 ----
    for (const t of topics) {
      await expect(box(t)).toBeChecked()
      await expect(row(t).getByText(/不发送|只发送前面/)).toHaveCount(0)
    }
    await expect(folderBox()).toBeChecked()
    await expect(folder().getByText('4 个文件，发送 2 个')).toBeVisible()
    await expect(cutNote()).toHaveText('勾选的文件里有 2 个超出了发送上限，没有发送。取消勾选用不着的文件（比如代码细节），就能把额度让给它们。')
    await expect(sending.getByRole('checkbox', { name: '发送 pictures/ 里的文件' })).toBeDisabled()
    await expect(sending.getByText('1 个文件，不是文本，不发送')).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-check-files-default.png' })

    // ---- 展开子文件夹：有过渡；每个文件怎么发 ----
    await expect(box('visualizer/index.html')).toHaveCount(0)
    await folder().getByRole('button', { name: 'visualizer/' }).click()
    await expect(folder().getByRole('button', { name: 'visualizer/' })).toHaveAttribute('aria-expanded', 'true')
    const reveal = (): Promise<string> => box('visualizer/index.html').evaluate((el) => getComputedStyle(el.closest('[data-reveal]')!).transitionDuration)
    expect(await reveal()).not.toMatch(/^0s(, 0s)*$/)
    await expect(row('visualizer/src/app.js').getByText('太长，只发送前面一部分')).toBeVisible()
    await expect(row('visualizer/src/util.js').getByText('超出长度上限，不发送')).toBeVisible()
    await expect(row('visualizer/.eslintrc.json').getByText('超出长度上限，不发送')).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-check-files-expanded.png' })

    // ---- 取消整个子文件夹：里面的都不发，额度不再超出；按作业记在设置里 ----
    await folderBox().uncheck()
    await expect(folder().getByText('4 个文件，不发送')).toBeVisible()
    await expect(box('visualizer/src/app.js')).not.toBeChecked()
    await expect(cutNote()).toHaveCount(0)
    await expect.poll(saved).toEqual({ [KEY]: ['report-01/visualizer/'] })

    // 勾上其中一个：文件夹勾了一部分，其余的逐个记着；再取消它：又记成整个文件夹
    await box('visualizer/src/app.js').check()
    await expect(folderBox()).toBeChecked({ indeterminate: true })
    await expect(row('visualizer/src/app.js').getByText('太长，只发送前面一部分')).toBeVisible()
    await expect
      .poll(saved)
      .toEqual({ [KEY]: ['report-01/visualizer/index.html', 'report-01/visualizer/src/util.js', 'report-01/visualizer/.eslintrc.json'] })
    await box('visualizer/src/app.js').uncheck()
    await expect(folderBox()).not.toBeChecked()
    await expect.poll(saved).toEqual({ [KEY]: ['report-01/visualizer/'] })

    // 收起：放完过渡再拿掉
    await folder().getByRole('button', { name: 'visualizer/' }).click()
    await expect(box('visualizer/index.html')).toHaveCount(0)

    // 根目录的文件也能取消
    await box('notes.md').uncheck()
    await expect.poll(saved).toEqual({ [KEY]: ['report-01/visualizer/', 'report-01/notes.md'] })

    // ---- 检查：取消的不发，提示词里说是学生选择不发送 ----
    await panel.getByRole('button', { name: '同意并开始检查' }).click()
    await expect(panel.getByText('报告都写了，Topic 3 缺少实验数据。')).toBeVisible()
    const check = seen.filter((s) => s.kind === 'check')
    expect(check).toHaveLength(1)
    const user = check[0].body.messages[1].content
    for (let i = 1; i <= 4; i++) expect(user).toContain(`TOPIC_MARK_${i}`)
    for (const mark of ['NOTES_MARK', 'HTML_MARK', 'APP_MARK', 'UTIL_MARK']) expect(user).not.toContain(mark)
    expect(user).toContain('report-01/notes.md（学生选择不发送）')
    expect(user).toContain('report-01/visualizer/src/app.js（学生选择不发送）')
    await expect(box('notes.md')).not.toBeChecked()

    // ---- 一键订正按同一份勾选发 ----
    const fix = panel.getByRole('group', { name: 'AI 一键订正' })
    await fix.getByRole('button', { name: '一键订正' }).click()
    await expect.poll(() => seen.filter((s) => s.kind === 'fix').length).toBe(1)
    const fixUser = seen.filter((s) => s.kind === 'fix')[0].body.messages[1].content
    expect(fixUser).toContain('TOPIC_MARK_1')
    for (const mark of ['NOTES_MARK', 'HTML_MARK', 'APP_MARK']) expect(fixUser).not.toContain(mark)
    await expect(fix.getByRole('button', { name: '重新订正' })).toBeVisible()

    // ---- 重启应用：勾选还在 ----
    await launched.app.close()
    launched = await launchApp({ userData: ctx.paths.userData, env })
    page = launched.page
    ;({ panel, sending } = await openCheck(page))
    await expect(folderBox()).not.toBeChecked()
    await expect(box('notes.md')).not.toBeChecked()
    await expect(box(topics[0])).toBeChecked()
    await expect(folder().getByText('4 个文件，不发送')).toBeVisible()

    // ---- 减少动态效果：展开的过渡是 0 ----
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await folder().getByRole('button', { name: 'visualizer/' }).click()
      await expect(box('visualizer/index.html')).toBeVisible()
      expect(await reveal()).toMatch(/^0s(, 0s)*$/)
      expect(await box('visualizer/index.html').evaluate((el) => getComputedStyle(el.closest('[data-reveal]')!).animationDuration)).toBe('0s')
      await folder().getByRole('button', { name: 'visualizer/' }).click()
      await expect(box('visualizer/index.html')).toHaveCount(0)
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
