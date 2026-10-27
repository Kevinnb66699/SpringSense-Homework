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

const section = (page: Page): ReturnType<Page['getByRole']> => page.getByRole('region', { name: /识别作业信息/ })

/** antd Select：打开下拉框，点选项 */
async function choose(page: Page, combobox: ReturnType<Page['getByRole']>, option: string): Promise<void> {
  await combobox.click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: option }).click()
}

test('供应商草稿独立保存、模型选择、显式启用、JSON 模式和删除', async () => {
  seen.length = 0
  const { app, page } = await launchApp({ userData: mkdtempSync(join(tmpdir(), 'ai-providers-')), env: { SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  try {
    await nav(page, '设置').click()
    const s = section(page)
    await expect(s.getByRole('heading', { name: /AI 供应商/ })).toBeVisible()
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()
    await expect(s.getByRole('switch', { name: 'JSON 模式' })).toBeDisabled()

    await s.getByRole('button', { name: '添加供应商' }).click()
    await expect(s.getByLabel('API Key', { exact: true })).toHaveCount(1)
    await s.getByRole('button', { name: '放弃修改' }).click()
    await s.getByRole('combobox', { name: '编辑供应商' }).click()
    await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveCount(1)
    await page.keyboard.press('Escape')

    await s.getByRole('button', { name: '添加供应商' }).click()
    await s.getByLabel('供应商名称', { exact: true }).fill('本地中转')
    await s.getByLabel('API 地址', { exact: true }).fill(`${base}/`)
    await s.getByLabel('API Key', { exact: true }).fill('sk-local')
    await s.getByRole('button', { name: '拉取模型列表' }).click()
    await expect(s.getByText('已拉取 2 个模型')).toBeVisible()
    // 拉取后还是只有一个模型框：点开就能选拉取到的模型
    await expect(s.getByRole('combobox', { name: '模型', exact: true })).toHaveCount(1)
    await expect(s.getByRole('combobox', { name: '选择已拉取的模型' })).toHaveCount(0)
    await choose(page, s.getByLabel('模型', { exact: true }), 'local-model')
    await expect(s.getByLabel('模型', { exact: true })).toHaveValue('local-model')
    await s.getByRole('button', { name: '保存配置' }).click()
    await expect(s.getByLabel('API 地址', { exact: true })).toHaveValue(base)
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()
    await expect(s.getByText(/当前使用：DeepSeek/)).toBeVisible()
    await s.getByRole('button', { name: '设为当前供应商' }).click()
    await expect(s.getByText('已配置', { exact: true })).toBeVisible()
    await expect(s.getByText(/当前使用：本地中转/)).toBeVisible()

    await s.getByRole('button', { name: '测试连接' }).click()
    await expect(s.getByText('连接成功（local-model）')).toBeVisible()
    expect(seen.filter(x => x.path === '/v1/chat/completions').at(-1)?.body).toMatchObject({ model: 'local-model', response_format: { type: 'json_object' } })

    await s.getByRole('switch', { name: 'JSON 模式' }).uncheck()
    await s.getByRole('button', { name: '保存配置' }).click()
    await s.getByRole('button', { name: '测试连接' }).click()
    await expect(s.getByText('连接成功（local-model）')).toBeVisible()
    expect(seen.filter(x => x.path === '/v1/chat/completions').at(-1)?.body).not.toHaveProperty('response_format')

    await s.getByRole('button', { name: '清除 Key' }).click()
    await page.getByRole('button', { name: '确定', exact: true }).click()
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()
    await s.getByLabel('API Key', { exact: true }).fill('sk-local')
    await s.getByRole('button', { name: '拉取模型列表' }).click()
    await expect(s.getByText('已拉取 2 个模型')).toBeVisible()
    // 框里已经是拉取到的某个模型：点开照样列出全部
    await choose(page, s.getByLabel('模型', { exact: true }), 'other-model')
    await s.getByRole('button', { name: '保存配置' }).click()
    await expect(s.getByText('已配置', { exact: true })).toBeVisible()

    await choose(page, s.getByRole('combobox', { name: '编辑供应商' }), 'DeepSeek')
    await expect(s.getByLabel('API Key', { exact: true })).toHaveValue('')
    await expect(s.getByLabel('API Key', { exact: true })).toHaveAttribute('placeholder', '粘贴此供应商的 API Key')
    await expect(s.getByText(/当前使用：本地中转/)).toBeVisible()
    await expect(s.getByLabel('模型', { exact: true })).toHaveValue('deepseek-flash')
    await choose(page, s.getByRole('combobox', { name: '编辑供应商' }), '本地中转')
    await expect(s.getByLabel('模型', { exact: true })).toHaveValue('other-model')
    await s.getByRole('button', { name: '删除供应商' }).click()
    await page.getByRole('button', { name: '确定', exact: true }).click()
    await expect(s.getByText(/当前使用：DeepSeek/)).toBeVisible()
    await expect(s.getByText('未配置', { exact: true })).toBeVisible()
    await s.getByRole('combobox', { name: '编辑供应商' }).click()
    await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveCount(1)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(x => x.auth === 'Bearer sk-local')).toBe(true)
  } finally {
    await app.close()
  }
})
