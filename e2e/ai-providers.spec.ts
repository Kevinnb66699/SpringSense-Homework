// 自定义 AI 供应商（兼容 OpenAI 接口）：添加、拉取模型、测试、JSON 模式、切换、删除。
// 离线：本机起一个假的 AI 接口（http://127.0.0.1 允许用 http），不访问 DeepSeek 或其它服务。
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launchApp, nav } from './app'

interface Seen {
  path: string
  auth: string | undefined
  body: Record<string, unknown> | null
}

let server: Server
let base = ''
const seen: Seen[] = []

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => (raw += c.toString()))
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null })
      if (req.headers.authorization !== 'Bearer sk-local') return void res.writeHead(401).end('{"error":"bad key"}')
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'local-model' }, { id: 'other-model' }] }))
      if (req.url === '/v1/chat/completions') return void res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }))
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})

test.afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
})

const section = (page: Page): ReturnType<Page['getByRole']> => page.getByRole('region', { name: /识别截止时间/ })

/** antd Select：打开下拉框，点选项 */
async function choose(page: Page, combobox: ReturnType<Page['getByRole']>, option: string): Promise<void> {
  await combobox.click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: option }).click()
}

test('添加自定义供应商 → 拉取模型 → 保存并使用 → 测试 → 关闭 JSON 模式 → 切换 → 删除', async () => {
  const { app, page } = await launchApp({ userData: mkdtempSync(join(tmpdir(), 'ai-providers-')), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  try {
    await nav(page, '设置').click()
    const s = section(page)
    await expect(s.getByRole('heading', { name: /DeepSeek/ })).toBeVisible()
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()

    // 打开又取消：什么都没变
    await s.getByRole('button', { name: '添加供应商' }).click()
    await expect(s.getByRole('group', { name: '添加供应商' })).toBeVisible()
    // 添加时当前供应商的输入框收起来，只有表单里的一套
    await expect(s.getByLabel('API Key')).toHaveCount(1)
    await expect(s.getByRole('button', { name: '测试' })).toHaveCount(0)
    await s.getByRole('button', { name: '取消' }).click()
    await expect(s.getByRole('group', { name: '添加供应商' })).toHaveCount(0)
    await s.getByRole('combobox', { name: '供应商' }).click()
    await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveCount(1)
    await page.keyboard.press('Escape')

    // 填好再保存
    await s.getByRole('button', { name: '添加供应商' }).click()
    const form = s.getByRole('group', { name: '添加供应商' })
    await form.getByLabel('名称').fill('本地中转')
    await form.getByLabel('接口地址').fill(`${base}/`)
    await form.getByLabel('API Key').fill('sk-local')
    await form.getByRole('button', { name: '拉取模型列表' }).click()
    await expect(form.getByText('已拉取 2 个模型')).toBeVisible()
    await choose(page, form.getByRole('combobox', { name: '从拉取的模型中选择' }), 'local-model')
    await expect(form.getByLabel('模型', { exact: true })).toHaveValue('local-model')
    // 回车就保存
    await form.getByLabel('模型', { exact: true }).press('Enter')
    await expect(s.getByRole('heading', { name: /本地中转/ })).toBeVisible()
    await expect(s.getByText('已配置', { exact: true })).toBeVisible()
    await expect(s.getByLabel('接口地址')).toHaveValue(base)
    await expect(s.getByLabel('模型', { exact: true })).toHaveValue('local-model')

    await s.getByRole('button', { name: '测试' }).click()
    await expect(s.getByText('连接成功（local-model）')).toBeVisible()
    const chat = seen.filter((x) => x.path === '/v1/chat/completions')
    expect(chat.at(-1)?.body).toMatchObject({ model: 'local-model', response_format: { type: 'json_object' } })

    // 关掉 JSON 模式：测试的请求里不再带 response_format
    await s.getByRole('checkbox', { name: /JSON 模式/ }).uncheck()
    await expect(s.getByRole('checkbox', { name: /JSON 模式/ })).not.toBeChecked()
    await s.getByRole('button', { name: '测试' }).click()
    await expect(s.getByText('连接成功（local-model）')).toBeVisible()
    expect(seen.filter((x) => x.path === '/v1/chat/completions').at(-1)?.body).not.toHaveProperty('response_format')
    await page.screenshot({ path: 'test-results/ai-providers-custom.png', animations: 'disabled' })

    // 清掉 Key，重新输入后直接点「拉取模型列表」（这一下不能被吞掉），再从下拉框选模型：Key 保存后列表还在
    await s.getByRole('button', { name: '清除 Key' }).click()
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()
    await s.getByLabel('API Key').fill('sk-local')
    await s.getByRole('button', { name: '拉取模型列表' }).click()
    await expect(s.getByText('已拉取 2 个模型')).toBeVisible()
    await choose(page, s.getByRole('combobox', { name: '从拉取的模型中选择' }), 'other-model')
    await expect(s.getByText('已配置', { exact: true })).toBeVisible()
    await expect(s.getByLabel('模型', { exact: true })).toHaveValue('other-model')
    await expect(s.getByRole('combobox', { name: '从拉取的模型中选择' })).toBeVisible()

    // 切回 DeepSeek 官方：这边还没有 Key
    await choose(page, s.getByRole('combobox', { name: '供应商' }), 'DeepSeek 官方')
    await expect(s.getByRole('heading', { name: /^DeepSeek/ })).toBeVisible()
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()
    await expect(s.getByText('连接成功（local-model）')).toHaveCount(0)

    // 切回来删除
    await choose(page, s.getByRole('combobox', { name: '供应商' }), '本地中转')
    await s.getByRole('button', { name: '删除' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '删除' }).click()
    await expect(s.getByRole('heading', { name: /^DeepSeek/ })).toBeVisible()
    await s.getByRole('combobox', { name: '供应商' }).click()
    await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveCount(1)
    await page.keyboard.press('Escape')
    // 全程只用了填写的 Key
    expect(seen.every((x) => x.auth === 'Bearer sk-local')).toBe(true)
  } finally {
    await app.close()
  }
})
