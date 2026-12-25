// 预计用时（看板卡片：AI 的预计、自己改、已花的时间，打开着作业、窗口在前台的时间离开时记上，锁屏时不算）+ AI 检查（工作区右栏：第一次确认、结果、打开建议里的文件、取消、报错）。
// 离线：课程是本地裸仓库（直接写进配置，不同步），AI 是本机的假接口（http://127.0.0.1 允许用 http），GitHub API 指向不可达的本地地址。
import { writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp, nav, type LaunchedApp } from './app'

const ID = 'student__2026-TEST'
const ANSWER = '# 答案\n\n1. 由万有引力提供向心力推出 T² ∝ a³\n2. r = 4.2 × 10⁷ m\n'

interface Seen {
  kind: 'extract' | 'estimate' | 'check' | 'other'
  auth: string | undefined
  body: { response_format?: unknown; messages: { content: string }[] }
  aborted: boolean
}

let server: Server
let base = ''
const seen: Seen[] = []
/** AI 检查请求怎么回：ok 正常；hang 一直不回（直到应用取消）；busy 429 */
let checkMode: 'ok' | 'hang' | 'busy' = 'ok'

const CHECK_REPLY = {
  verdict: 'needs_work',
  summary: '两道题都写了，第 2 题缺少推导过程。',
  checklist: [
    { requirement: '推导开普勒第三定律', status: 'met', note: null },
    { requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果，没有过程' },
    // 结果比右栏高：用来检查整栏能滚动
    ...Array.from({ length: 10 }, (_, i) => ({
      requirement: `附加要求 ${i + 1}：写清楚每一步用到的公式、代入的数值和单位，最后用一句话说明结果的物理意义`,
      status: 'missing',
      note: `第 ${i + 1} 条还没有看到对应的内容`
    }))
  ],
  suggestions: [{ file: 'answer.md', text: '第 2 题补上从向心力到轨道半径的推导。' }]
}

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => (raw += c.toString()))
    req.on('end', () => {
      const body = (raw ? JSON.parse(raw) : { messages: [] }) as Seen['body']
      const system = body.messages[0]?.content ?? ''
      const kind: Seen['kind'] = system.includes('作业信息提取') ? 'extract' : system.includes('用时估计') ? 'estimate' : system.includes('作业检查助手') ? 'check' : 'other'
      const entry: Seen = { kind, auth: req.headers.authorization, body, aborted: false }
      seen.push(entry)
      if (req.headers.authorization !== 'Bearer sk-local') return void res.writeHead(401).end('{"error":"bad key"}')
      const dir = /文件夹：(.+)/.exec(body.messages[1]?.content ?? '')?.[1] ?? ''
      const reply = (content: unknown): void => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }))
      }
      if (kind === 'extract')
        return reply({
          is_assignment: true,
          title: dir === 'assignment-01' ? '万有引力' : '电场',
          summary: '推导开普勒第三定律，计算同步卫星轨道半径。',
          requirements: ['提交 answer.md'],
          deadline: '2099-01-01T21:00:00+08:00',
          deadline_text: '截止时间：2099 年 1 月 1 日 21:00'
        })
      if (kind === 'estimate') return reply({ minutes: 120, basis: '2 道推导计算题' })
      if (kind === 'check') {
        if (checkMode === 'busy') return void res.writeHead(429).end('{"error":{"message":"Rate limit reached"}}')
        if (checkMode === 'hang') return void res.on('close', () => (entry.aborted = true))
        return reply(CHECK_REPLY)
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})

test.afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
})

const card = (page: Page, title: string): ReturnType<Page['locator']> => page.locator('article').filter({ has: page.getByRole('button', { name: title, exact: true }) })

async function cardMenu(page: Page, title: string, item: string): Promise<void> {
  await card(page, title).getByRole('button', { name: '更多操作' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

test('预计用时：AI 的预计、自己改、清除，已花的时间（打开着作业、窗口在前台的时间，离开时记上；锁屏时不算）；AI 检查：确认、结果、打开文件、取消、报错', async () => {
  const root = makeTempDir('ai-time-check-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, {
    'assignment-01/README.md': '# 作业 1：万有引力\n\n截止时间：2099 年 1 月 1 日 21:00\n\n1. 推导开普勒第三定律\n2. 计算同步卫星轨道半径\n\n提交 answer.md，图片放 assets/\n',
    'assignment-02/README.md': '# 作业 2：电场\n\n截止时间：2099 年 2 月 1 日 21:00\n'
  })
  const course = await cloneFixtureCourse(ctx, fixture, ID)
  writeLocal(course, { 'assignment-01/answer.md': ANSWER })
  writeFileSync(join(course.localPath, 'assignment-01', 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
  // 当前供应商：本机的假 AI 接口
  ctx.config.update((c) => {
    c.deepseek.providers = [{ id: 'local', name: '本地 AI', baseUrl: base, model: 'local-model', apiKeyEnc: ctx.secrets.encrypt('sk-local'), jsonMode: true }]
    c.deepseek.providerId = 'local'
  })
  // 之前在这份作业里花了 45 分钟（工作区每分钟报一次，见 assignmentTime.ts）
  writeFileSync(join(ctx.paths.userData, 'assignment-time.json'), JSON.stringify({ version: 1, items: { [`${ID}/assignment-01`]: { spentMs: 45 * 60e3 + 20e3 } } }))

  let launched: LaunchedApp | null = null
  try {
    launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
    const { page } = launched

    // ---- 预计用时：提取完之后在后台估计，不挡着看板 ----
    await expect(card(page, '万有引力').getByText('预计约 2 小时 · 已花 45 分钟')).toBeVisible()
    await expect(card(page, '电场').getByText('预计约 2 小时', { exact: true })).toBeVisible()
    await expect(card(page, '万有引力').locator('[title="AI 根据作业要求估计：2 道推导计算题"]')).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-time-dashboard.png' })
    const estimates = seen.filter((s) => s.kind === 'estimate')
    expect(estimates).toHaveLength(2)
    expect(estimates[0].body.response_format).toEqual({ type: 'json_object' })

    await cardMenu(page, '万有引力', '修改预计用时')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('约 2 小时（2 道推导计算题）')).toBeVisible()
    await dialog.getByLabel('预计用时（小时）').fill('3.5')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(card(page, '万有引力').getByText('预计 3.5 小时（你的估计） · 已花 45 分钟')).toBeVisible()
    await cardMenu(page, '万有引力', '清除我的预计用时')
    await expect(card(page, '万有引力').getByText('预计约 2 小时 · 已花 45 分钟')).toBeVisible()

    // ---- AI 检查：从提交面板一键开始；第一次要先确认会发送什么 ----
    await card(page, '万有引力').getByRole('button', { name: '万有引力', exact: true }).click()
    await page.getByRole('button', { name: 'AI 检查', exact: true }).click()
    await expect(page.getByRole('tab', { name: 'AI 检查' })).toHaveAttribute('aria-selected', 'true')
    const panel = page.getByRole('region', { name: 'AI 检查' })
    const sending = panel.getByRole('group', { name: '会发送的内容' })
    await expect(sending.getByText(`会发送给 本地 AI（${new URL(base).host}）`)).toBeVisible()
    await expect(sending.getByText('answer.md', { exact: true })).toBeVisible()
    await expect(sending.getByText('不是文本，不发送')).toBeVisible()
    await expect(sending.getByText('作业要求')).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-check-consent.png' })
    expect(seen.filter((s) => s.kind === 'check')).toHaveLength(0)
    await panel.getByRole('button', { name: '同意并开始检查' }).click()

    await expect(panel.getByText('大部分完成了，还有地方要改')).toBeVisible()
    await expect(panel.getByText('两道题都写了，第 2 题缺少推导过程。')).toBeVisible()
    const checklist = panel.getByRole('group', { name: '逐条对照作业要求' })
    await expect(checklist.getByText('已满足')).toBeVisible()
    await expect(checklist.getByText('部分满足')).toBeVisible()
    await expect(checklist.getByText('只有结果，没有过程')).toBeVisible()
    await page.screenshot({ path: 'test-results/ai-check-result.png' })
    // 结果比右栏高时整栏可以滚动；分组不会被压扁、把内容裁掉（滚到底能看到最后一条修改建议）
    const scroller = panel.locator(':scope > div').first()
    const size = await scroller.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }))
    expect(size.scroll).toBeGreaterThan(size.client)
    expect(await checklist.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
    await expect(panel.getByText('第 2 题补上从向心力到轨道半径的推导。')).toBeInViewport()
    await expect(checklist.getByText('第 10 条还没有看到对应的内容')).toBeVisible()
    await scroller.evaluate((el) => el.scrollTo({ top: 0 }))
    const check = seen.filter((s) => s.kind === 'check')
    expect(check).toHaveLength(1)
    expect(check[0].auth).toBe('Bearer sk-local')
    expect(check[0].body.response_format).toEqual({ type: 'json_object' })
    expect(check[0].body.messages[1].content).toContain('r = 4.2 × 10⁷ m')
    expect(check[0].body.messages[1].content).toContain('2. 计算同步卫星轨道半径')
    expect(check[0].body.messages[1].content).toContain('assignment-01/pic.png（不是文本文件）')
    expect(check[0].body.messages[1].content).not.toContain('PNG')

    // 建议里的文件可以直接打开
    await panel.getByRole('button', { name: 'answer.md' }).click()
    await expect(page.getByRole('tab', { name: 'answer.md' })).toHaveAttribute('aria-selected', 'true')

    // ---- 取消：同意过，不再询问 ----
    checkMode = 'hang'
    await panel.getByRole('button', { name: '重新检查' }).click()
    await expect(panel.getByText('AI 正在对照作业要求检查…')).toBeVisible()
    // 等请求真的发出去了再取消（还在读文件时取消就不会发请求）
    await expect.poll(() => seen.filter((s) => s.kind === 'check').length).toBe(2)
    await panel.getByRole('button', { name: '取消检查' }).click()
    await expect(panel.getByRole('button', { name: '重新检查' })).toBeVisible()
    await expect.poll(() => seen.filter((s) => s.kind === 'check').at(-1)?.aborted).toBe(true)
    await expect(panel.getByText('检查没有完成')).toHaveCount(0)

    // ---- 报错：请求过于频繁 ----
    checkMode = 'busy'
    await panel.getByRole('button', { name: '重新检查' }).click()
    await expect(panel.getByText('检查没有完成')).toBeVisible()
    await expect(panel.getByText('本地 AI 请求过于频繁（也可能是额度用完了），请稍后再试')).toBeVisible()
    await panel.getByRole('button', { name: '查看详情' }).click()
    const detail = page.getByRole('dialog')
    await expect(detail.getByRole('heading', { name: 'AI 检查没有完成' })).toBeVisible()
    await detail.getByRole('button', { name: /技术详情/ }).click()
    await expect(detail.getByText(/Rate limit reached/).first()).toBeVisible()
    await expect(detail.getByText(/sk-local/)).toHaveCount(0)
    await detail.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(detail).toHaveCount(0)

    // ---- 从提交面板一键检查：同意过就直接开始 ----
    checkMode = 'ok'
    await page.getByRole('tab', { name: /^提交/ }).click()
    await page.screenshot({ path: 'test-results/ai-check-submit-panel.png' })
    await page.getByRole('button', { name: 'AI 检查', exact: true }).click()
    await expect.poll(() => seen.filter((s) => s.kind === 'check').length).toBe(4)
    await expect(panel.getByText('大部分完成了，还有地方要改')).toBeVisible()
    await expect(panel.getByText('检查没有完成')).toHaveCount(0)
    await expect(panel.getByRole('button', { name: '重新检查' })).toBeEnabled()
    expect(seen.every((s) => s.auth === 'Bearer sk-local')).toBe(true)

    // ---- 实际用时：打开着作业、窗口在前台的时间（不用操作），离开作业时报上来，看板上的「已花」跟着变 ----
    // 测试里窗口是隐藏的：假装它在前台；时钟拨快，不用真等几分钟
    await page.evaluate(() => {
      const realNow = Date.now.bind(Date)
      const w = window as unknown as { __skew: number }
      w.__skew = 0
      Date.now = () => realNow() + w.__skew
      document.hasFocus = () => true
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    })
    /** 过了 ms 毫秒之后，在窗口上发生一次 type 事件 */
    const after = (ms: number, type: string): Promise<void> =>
      page.evaluate(([skew, t]) => {
        ;(window as unknown as { __skew: number }).__skew += skew
        window.dispatchEvent(new Event(t))
      }, [ms, type] as const)
    await after(0, 'focus')
    // 一次拨 50 秒（隔得超过 1 分钟算电脑睡眠过）
    for (let i = 0; i < 4; i++) await after(50e3, 'focus')
    // 锁屏：那段不算，解了锁接着算
    const power = (type: string): Promise<boolean> => launched!.app.evaluate(({ powerMonitor }, t) => powerMonitor.emit(t), type)
    await power('lock-screen')
    await page.waitForTimeout(200)
    for (let i = 0; i < 6; i++) await after(50e3, 'focus')
    await power('unlock-screen')
    await page.waitForTimeout(200)
    // 点进 PDF 预览时窗口收到 blur，但焦点还在窗口里：不算离开
    await after(50e3, 'blur')
    await nav(page, '作业看板').click()
    // 之前的 45 分 20 秒 + 刚才的 4 分 10 秒
    await expect(card(page, '万有引力').getByText('预计约 2 小时 · 已花 49 分钟')).toBeVisible()
  } finally {
    await launched?.app.close()
    removeDir(root)
  }
})
