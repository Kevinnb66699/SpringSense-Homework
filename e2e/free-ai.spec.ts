// 免费 AI：没填 Key 的同学打开应用，作业照样由 AI 识别（经过服务器上的转发）。
// 离线：本机起真正的转发服务（server/ai-relay/relay.mjs），DeepSeek 换成假的；应用用 SPRINGSENSE_AI_RELAY_URL 指向它。
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'
import type { createRelay } from '../server/ai-relay/relay.mjs'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

interface Upstream {
  auth: string
  body: { model: string; messages: { role: string; content: string }[] }
}

const upstream: Upstream[] = []
let server: Server
let relay: ReturnType<typeof createRelay>
let base = ''

test.beforeAll(async () => {
  // .mjs 要动态 import（Playwright 把测试文件转成 CommonJS）
  const { createRelay } = await import('../server/ai-relay/relay.mjs')
  relay = createRelay({
    apiKey: 'sk-server-only',
    log: () => {},
    // 假的 DeepSeek：识别作业时标题里带上文件夹名；同一段 JSON 里也有预计用时
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Upstream['body']
      upstream.push({ auth: new Headers(init.headers).get('authorization') ?? '', body })
      const dir = /文件夹：(\S+)/.exec(body.messages.at(-1)?.content ?? '')?.[1] ?? '?'
      const content = { is_assignment: true, title: `AI：${dir}`, summary: 'AI 写的摘要', requirements: [], deadline: '2099-01-01 21:00', deadline_text: '2099 年 1 月 1 日 21:00', minutes: 90, basis: '两道题' }
      return Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(content), reasoning_content: '……' } }], usage: { total_tokens: 500 } })
    }) as typeof fetch
  })
  server = createServer((req, res) => void relay.handle(req, res))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ai/v1`
})

test.afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
})

test('没填 Key：作业由免费 AI 识别；设置里显示「免费 AI」、不用填 Key、能测试；次数用完了说清楚', async () => {
  const root = makeTempDir('free-ai-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root)
  await cloneFixtureCourse(ctx, fixture)
  const { app, page } = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_AI_RELAY_URL: base } })
  try {
    // 看板：两份作业的标题、截止时间都来自 AI
    await expect(page.getByRole('button', { name: 'AI：assignment-01', exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('button', { name: 'AI：assignment-02', exact: true })).toBeVisible()
    await expect(page.getByText('配置 DeepSeek 后会自动提取标题和摘要')).toHaveCount(0)
    // 转发服务换上了服务器的 Key、固定模型；应用带的是这台电脑的编号
    expect(upstream.length).toBeGreaterThanOrEqual(2)
    for (const u of upstream) {
      expect(u.auth).toBe('Bearer sk-server-only')
      expect(u.body.model).toBe('deepseek-flash')
    }
    expect(relay.stats().devices).toBe(1)

    await nav(page, '设置').click()
    const s = page.getByRole('region', { name: /识别作业信息/ })
    await expect(s.getByText('免费', { exact: true })).toBeVisible()
    await expect(s.getByText(/当前使用：免费 AI · deepseek-flash（不用 Key/)).toBeVisible()
    await expect(s.getByLabel('API Key', { exact: true })).toHaveCount(0)
    await expect(s.getByRole('button', { name: '保存配置' })).toHaveCount(0)
    await expect(s.getByText(/不用填 Key：通过 SpringSense 的服务器使用 DeepSeek/)).toBeVisible()
    await s.getByRole('button', { name: '测试连接' }).click()
    await expect(s.getByText('连接成功（deepseek-flash）')).toBeVisible()
    await page.screenshot({ path: 'test-results/free-ai-settings.png' })

    // 这台电脑今天的次数用完了（测试里把上限调到已经用掉的次数）
    await expect.poll(() => relay.stats().active).toBe(0)
    relay.limits.deviceDaily = relay.stats().requests
    await s.getByRole('button', { name: '测试连接' }).click()
    await expect(s.getByText(`这台电脑今天的免费 AI 次数（${relay.limits.deviceDaily} 次）用完了，明天再试；也可以在设置里填自己的 DeepSeek Key`, { exact: true })).toBeVisible()

    // 选 DeepSeek 官方：可以填自己的 Key
    await s.getByRole('combobox', { name: '编辑供应商' }).click()
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'DeepSeek 官方' }).click()
    await expect(s.getByLabel('API Key', { exact: true })).toBeVisible()
    await expect(s.getByRole('button', { name: '设为当前供应商' })).toBeDisabled()
  } finally {
    await app.close()
    removeDir(root)
  }
})
