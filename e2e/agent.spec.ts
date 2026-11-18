// AI 工具接入（离线）：用 ELECTRON_RUN_AS_NODE 跑构建出来的命令行工具 out/main/agent.cjs（和学生电脑上一样，用应用的可执行文件当 Node），连这个测试应用的 socket：
// 查看课程 / 作业 / 作业说明 / 文件、写文件（文件栏里马上出现，⌘Z 撤销）、改打开着的文件（编辑器跟着变）、编辑器里没保存的不改也不提交、
// 提交（推到本地的裸仓库，应用里提示、历史里看得到；窗口看不到时发系统通知）、刷新（老师的新作业）、备忘（删掉的能在提示里撤销）和手动作业、MCP（stdio）；
// 设置页「AI 工具接入」：假的 HOME、假的登录 PATH、假的 claude，放进 PATH、添加到 Claude Code / Cursor / Codex、移除；浅色 / 深色截图；减少动态效果时过渡是 0。
// 不碰真的 GitHub、真的 ~/.cursor、~/.codex、~/.claude.json 和 PATH 里的文件夹；删掉的不进真的废纸篓
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Course } from '@shared/types'
import { cloneFixtureCourse, createCourseFixture, git, makeTempDir, removeDir, testContext, type CourseFixture } from '../tests/helpers/fixtures'
import { launchApp, nav, notifications, type LaunchedApp } from './app'

test.describe.configure({ mode: 'serial' })

const A = 'assignment-01'
const NAME = `TEST/${A}`
const root = makeTempDir('agent-e2e-')
/** socket 的路径不能太长（macOS 104 字节） */
const sockDir = mkdtempSync('/tmp/ssa-')
const sock = join(sockDir, 's.sock')
const home = join(root, 'home')
const fakeTrash = join(root, 'Trash')
const fakeClaude = join(root, 'fake-claude')
const ROOT = join(__dirname, '..')
/** 应用的可执行文件（测安装包时是 E2E_EXECUTABLE，平时是 node_modules 里的 Electron），当 Node 跑命令行工具 */
const ELECTRON = process.env.E2E_EXECUTABLE ?? join(ROOT, 'node_modules', 'electron', 'dist', readFileSync(join(ROOT, 'node_modules', 'electron', 'path.txt'), 'utf8').trim())
const AGENT = join(process.env.E2E_MAIN ? dirname(process.env.E2E_MAIN) : join(ROOT, 'out', 'main'), 'agent.cjs')

let launched: LaunchedApp
let page: Page
let course: Course
let fixture: CourseFixture

interface Ran {
  code: number | null
  out: string
  err: string
}

/** 跑一次命令行工具：args 是 springsense 后面的参数；input 从管道传进去 */
function helper(args: string[], input = '', env: Record<string, string> = {}, cmd = ELECTRON, pre = [AGENT]): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(cmd, [...pre, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SPRINGSENSE_AGENT_SOCKET: sock, SPRINGSENSE_AGENT_NO_LAUNCH: '1', ...env }
    })
    const r: Ran = { code: null, out: '', err: '' }
    child.stdout.on('data', (d: Buffer) => (r.out += d.toString('utf8')))
    child.stderr.on('data', (d: Buffer) => (r.err += d.toString('utf8')))
    child.on('close', (code) => resolve({ ...r, code }))
    child.stdin.end(input)
  })
}

const inRepo = (rel: string): string => join(course.localPath, A, rel)
const read = (rel: string): string => readFileSync(inRepo(rel), 'utf8')
const item = (rel: string): Locator => page.locator(`[role="treeitem"][title="${A}/${rel}"]`)
const tree = (): Locator => page.getByRole('tree', { name: `${A} 的文件` })
const toast = (text: string | RegExp): Locator => page.locator('.ss-toast:not([class*="-leave"] *)').filter({ hasText: text })
const editor = (rel: string): Locator => page.locator(`[data-pane="${A}/${rel}"]:not([data-fading]) .vditor-ir .vditor-reset`)
const section = (): Locator => page.getByRole('region', { name: 'AI 工具接入' })
const row = (name: string): Locator => section().getByRole('group', { name })

async function focusTreeBlank(): Promise<void> {
  const box = (await tree().locator('xpath=..').boundingBox())!
  await page.mouse.click(box.x + 30, box.y + box.height - 16)
}

async function openWorkspace(): Promise<void> {
  await nav(page, '作业看板').click()
  await page.locator('article').filter({ hasText: A }).first().click()
  await expect(item('笔记.md')).toBeVisible()
}

test.beforeAll(async () => {
  const ctx = testContext(root)
  fixture = await createCourseFixture(root, { [`${A}/README.md`]: '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n\n写一篇笔记。\n' })
  course = await cloneFixtureCourse(ctx, fixture)
  writeFileSync(inRepo('笔记.md'), '# 笔记\n\n原来的\n')
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })
  mkdirSync(join(home, '.cursor'), { recursive: true })
  writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other-mcp' } } }, null, 2))
  // 假的 claude：记下参数，按 add / remove 改假 HOME 里的 ~/.claude.json
  writeFileSync(
    fakeClaude,
    `#!/bin/sh
echo "$@" >> "$HOME/claude-args.log"
if [ "$2" = add ]; then printf '{"mcpServers":{"springsense":{"type":"stdio","command":"%s","args":["mcp"]}}}' "$7" > "$HOME/.claude.json"; fi
if [ "$2" = remove ]; then printf '{"mcpServers":{}}' > "$HOME/.claude.json"; fi
`
  )
  chmodSync(fakeClaude, 0o755)
  launched = await launchApp({
    userData: ctx.paths.userData,
    env: {
      SPRINGSENSE_NO_AUTO_REFRESH: '1',
      SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9',
      SPRINGSENSE_AGENT_SOCKET: sock,
      HOME: home,
      SPRINGSENSE_AGENT_HOME: home,
      SPRINGSENSE_AGENT_LOGIN_PATH: `${join(home, '.local', 'bin')}:/usr/bin:/bin`,
      SPRINGSENSE_AGENT_CLAUDE: fakeClaude
    }
  })
  // 不往真的废纸篓里放（同 file-undo.spec.ts）
  mkdirSync(fakeTrash)
  await launched.app.evaluate(({ shell }, bin) => {
    const fs = (process as unknown as { mainModule: NodeJS.Module }).mainModule.require('node:fs') as typeof import('node:fs')
    const path = (process as unknown as { mainModule: NodeJS.Module }).mainModule.require('node:path') as typeof import('node:path')
    let n = 0
    shell.trashItem = async (p: string) => fs.renameSync(p, path.join(bin, `${++n}-${path.basename(p)}`))
  }, fakeTrash)
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  // 应用开好了 socket
  await expect.poll(async () => (await helper(['version'])).code, { timeout: 20_000 }).toBe(0)
  await openWorkspace()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
  removeDir(sockDir)
})

test('查看：课程、作业、作业说明、文件、读文件（中文输出和 --json）；找不到时说能用的名字', async () => {
  const courses = await helper(['courses', '--json'])
  expect(courses.code).toBe(0)
  expect(JSON.parse(courses.out)).toEqual([expect.objectContaining({ code: 'TEST', repo: 'student/2026-TEST', state: 'ok' })])
  const list = await helper(['assignments'])
  expect(list).toMatchObject({ code: 0, err: '' })
  expect(list.out).toContain(`${NAME}  作业 1`)
  expect(list.out).toMatch(/截止 2099-01-01 周. \d\d:00/)
  const show = await helper(['show', NAME])
  expect(show.out).toContain('作业说明')
  expect(show.out).toContain('写一篇笔记。')
  const files = JSON.parse((await helper(['files', A, '--json'])).out)
  expect(files.files.map((f: { path: string }) => f.path).sort()).toEqual(['README.md', '笔记.md'])
  expect(await helper(['read', NAME, '笔记.md'])).toMatchObject({ code: 0, out: '# 笔记\n\n原来的\n' })
  const missing = await helper(['show', 'nope'])
  expect(missing.code).toBe(1)
  expect(missing.err).toContain(`找不到作业「nope」。可以用的有：${NAME}`)
  expect((await helper(['read', NAME, '../README.md'])).code).toBe(2)
})

test('写新文件：马上出现在文件栏里、有提示；在文件栏里按 ⌘Z 撤销', async () => {
  const r = await helper(['write', NAME, 'AI答案.md'], '# AI 写的\n')
  expect(r).toMatchObject({ code: 0 })
  expect(r.out).toContain('已新建 AI答案.md')
  expect(read('AI答案.md')).toBe('# AI 写的\n')
  await expect(item('AI答案.md')).toBeVisible()
  await expect(toast('AI 工具新建了「AI答案.md」（assignment-01），在文件栏里按 ⌘Z 可以撤销')).toBeVisible()
  await page.screenshot({ path: 'test-results/agent-notice.png' })
  await focusTreeBlank()
  await page.keyboard.press('Meta+KeyZ')
  await expect(toast('已撤销：新建「AI答案.md」')).toBeVisible()
  await expect(item('AI答案.md')).toHaveCount(0)
  expect(existsSync(inRepo('AI答案.md'))).toBe(false)
})

test('改打开着的文件：编辑器里马上换成新的；⌘Z 换回原来的', async () => {
  await item('笔记.md').click()
  await expect(editor('笔记.md')).toContainText('原来的')
  expect((await helper(['write', NAME, '笔记.md'], '# 笔记\n\nAI 改的\n')).code).toBe(0)
  await expect(editor('笔记.md')).toContainText('AI 改的')
  await expect(toast('AI 工具修改了「笔记.md」')).toBeVisible()
  await focusTreeBlank()
  await page.keyboard.press('Meta+KeyZ')
  await expect(toast('已撤销：修改「笔记.md」')).toBeVisible()
  expect(read('笔记.md')).toBe('# 笔记\n\n原来的\n')
  await expect(editor('笔记.md')).toContainText('原来的')
})

test('编辑器里有没保存的修改：AI 工具不改它、也不提交，说清楚原因；保存后就可以了', async () => {
  await editor('笔记.md').getByText('原来的').click()
  await page.keyboard.press('End')
  await page.keyboard.type('，我加的')
  await expect(page.locator(`[data-tab-path="${A}/笔记.md"]`).getByRole('img', { name: '未保存' })).toBeVisible()
  const write = await helper(['write', NAME, '笔记.md'], 'AI\n')
  expect(write.code).toBe(1)
  expect(write.err).toContain('「笔记.md」在 SpringSense Homework 的编辑器里还有没保存的修改，没有改它')
  expect(read('笔记.md')).toBe('# 笔记\n\n原来的\n')
  const submit = await helper(['submit', NAME])
  expect(submit.code).toBe(1)
  expect(submit.err).toContain('没有提交')
  await page.keyboard.press('Meta+KeyS')
  await expect.poll(() => read('笔记.md')).toContain('原来的，我加的')
  await expect(page.locator(`[data-tab-path="${A}/笔记.md"]`).getByRole('img', { name: '未保存' })).toHaveCount(0)
  // 保存了：同一个文件现在就能改（编辑器报的没保存的文件跟着清掉了），只试一次
  const again = await helper(['write', NAME, '笔记.md'], '# 笔记\n\n保存后 AI 改的\n')
  expect(again.err).toBe('')
  expect(again.code).toBe(0)
  expect(read('笔记.md')).toBe('# 笔记\n\n保存后 AI 改的\n')
  await expect(editor('笔记.md')).toContainText('保存后 AI 改的')
})

test('提交：推到作业库（本地的裸仓库），应用里提示、提交历史里看得到；窗口看不到时还发系统通知', async () => {
  const r = await helper(['submit', NAME, '-m', 'AI 提交的作业'])
  expect(r.err).toBe('')
  expect(r.code).toBe(0)
  expect(r.out).toContain(`已提交并推送 ${NAME}（1 个文件）：AI 提交的作业`)
  expect((await git(fixture.originBare, ['log', '-1', '--format=%s', 'main'])).trim()).toBe('AI 提交的作业')
  expect(await git(fixture.originBare, ['show', '--name-only', '--format=', 'main'])).toContain(`${A}/笔记.md`)
  await expect(toast('AI 工具提交了 assignment-01（1 个文件）')).toBeVisible()
  // 测试里窗口不显示（SPRINGSENSE_HIDE_WINDOW）：和窗口关掉了一样，提交还发一条系统通知，点了打开这个作业
  expect(await notifications(launched.app)).toContainEqual({
    title: 'AI 工具',
    body: 'AI 工具提交了 assignment-01（1 个文件）',
    open: { courseId: course.id, dir: A },
    openMemo: null
  })
  await page.getByRole('tab', { name: '历史' }).click()
  await expect(page.getByText('AI 提交的作业').first()).toBeVisible()
  const after = JSON.parse((await helper(['assignments', '--all', '--json'])).out)
  expect(after.find((a: { name: string }) => a.name === NAME)).toMatchObject({ status: 'submitted', submitted: true })
})

test('刷新：和顶栏的刷新一样拉到老师的新作业，看板上出现', async () => {
  await fixture.teacherCommit({ 'assignment-02/README.md': '# 作业 2\n\n截止时间：2099 年 2 月 1 日 21:00\n' }, '发布作业 2')
  const r = await helper(['refresh'])
  expect(r.code).toBe(0)
  expect(r.out).toContain('新作业：TEST/assignment-02')
  await expect(toast('AI 工具刷新了课程，发现 1 个新作业')).toBeVisible()
  await nav(page, '作业看板').click()
  await expect(page.locator('article').filter({ hasText: 'assignment-02' }).first()).toBeVisible()
})

test('备忘和手动添加的作业：AI 工具加的、改的、删的，应用里马上看得到', async () => {
  const memo = JSON.parse((await helper(['memos', 'add', '交实验报告', '--content', '第 3 章', '--json'])).out)
  await nav(page, '备忘录').click()
  await expect(page.getByText('交实验报告').first()).toBeVisible()
  await expect(toast('AI 工具添加了备忘「交实验报告」')).toBeVisible()
  expect((await helper(['memos', 'edit', memo.id.slice(0, 8), '--title', '交实验报告（改）'])).code).toBe(0)
  await expect(page.getByText('交实验报告（改）').first()).toBeVisible()
  expect((await helper(['memos', 'done', memo.id])).code).toBe(0)
  expect(JSON.parse((await helper(['memos', '--json'])).out)[0]).toMatchObject({ done: true })
  // 完成了的收在「已完成」里（提示里也有备忘的名字，不用 getByText 找）
  const doneGroup = page.getByRole('button', { name: '已完成（1）', exact: true })
  await expect(doneGroup).toBeVisible()
  expect((await helper(['memos', 'delete', memo.id])).code).toBe(0)
  await expect(doneGroup).toHaveCount(0)
  // 和在备忘录里删一样：提示里可以撤销
  await toast('AI 工具删除了备忘「交实验报告（改）」').getByRole('button', { name: '撤销' }).click()
  await expect(doneGroup).toBeVisible()
  await expect(toast('已恢复备忘「交实验报告（改）」')).toBeVisible()
  expect(JSON.parse((await helper(['memos', '--json'])).out).map((m: { id: string }) => m.id)).toEqual([memo.id])
  expect((await helper(['memos', 'delete', memo.id])).code).toBe(0)
  await expect(doneGroup).toHaveCount(0)

  const manual = JSON.parse((await helper(['manual', 'add', '读书笔记', '--deadline', '2099-01-05 21:00', '--note', '第一章', '--json'])).out)
  expect(manual).toMatchObject({ title: '读书笔记', schedule: { kind: 'once' } })
  await nav(page, '作业看板').click()
  const card = page.locator('article').filter({ hasText: '读书笔记' })
  await expect(card.first()).toBeVisible()
  const done = JSON.parse((await helper(['manual', 'done', manual.id, '--json'])).out)
  expect(done.cycles[0].state).toBe('done')
  expect((await helper(['manual', 'delete', manual.id])).code).toBe(0)
  await expect(card).toHaveCount(0)
})

test('MCP（stdio）：initialize、tools/list、tools/call', async () => {
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_assignments', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_file', arguments: { assignment: NAME, path: '../x' } } }
  ]
  const r = await helper(['mcp'], lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  expect(r.code).toBe(0)
  const out = r.out.trim().split('\n').map((l) => JSON.parse(l))
  const byId = (id: number) => out.find((m) => m.id === id)
  expect(byId(1).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'springsense' }, capabilities: { tools: {} } })
  expect(byId(2).result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['list_assignments', 'write_file', 'submit_assignment', 'add_memo']))
  expect(byId(3).result.isError).toBe(false)
  expect(JSON.parse(byId(3).result.content[0].text).map((a: { name: string }) => a.name)).toContain('TEST/assignment-02')
  expect(byId(4).result).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('不能有 ..') }] })
  expect(out).toHaveLength(4)
})

test('管道另一头先关了（MCP 客户端中途退出、… | head）：安静地结束，退出码 0、没有 EPIPE 的报错；<命令> --help 是用法', async () => {
  const r = await new Promise<Ran>((resolve) => {
    const child = spawn(ELECTRON, [AGENT, 'mcp'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SPRINGSENSE_AGENT_SOCKET: sock, SPRINGSENSE_AGENT_NO_LAUNCH: '1' } })
    const ran: Ran = { code: null, out: '', err: '' }
    child.stderr.on('data', (d: Buffer) => (ran.err += d.toString('utf8')))
    child.stdin.on('error', () => {})
    const req = (id: number): string => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list' }) + '\n'
    // 收到第一条回复就关掉读的这头，接着再发几个请求：之后的回复都写不出去
    child.stdout.once('data', () => {
      child.stdout.destroy()
      let id = 2
      const timer = setInterval(() => {
        child.stdin.write(req(id++))
        if (id > 40) {
          clearInterval(timer)
          child.stdin.end()
        }
      }, 5)
    })
    child.stdin.write(req(1))
    child.on('close', (code) => resolve({ ...ran, code }))
  })
  expect(r.err).not.toContain('EPIPE')
  expect(r.code).toBe(0)
  const help = await helper(['write', '--help'])
  expect(help).toMatchObject({ code: 0, err: '' })
  expect(help.out).toContain('write <作业> <路径>')
})

test('设置「AI 工具接入」：放进 PATH、添加到 Claude Code / Cursor / Codex、移除；状态跟着变；浅色 / 深色截图；减少动态效果时过渡是 0', async () => {
  await nav(page, '设置').click()
  await section().scrollIntoViewIfNeeded()
  const cli = row('命令行工具 springsense')
  await expect(cli.getByText('未安装', { exact: true })).toBeVisible()
  await expect(cli).toContainText(`会放在 ${join(home, '.local', 'bin')}`)
  await cli.getByRole('button', { name: '安装命令行工具' }).click()
  await expect(cli.getByText('已安装', { exact: true })).toBeVisible()
  const link = join(home, '.local', 'bin', 'springsense')
  const shim = join(launched.userData, 'agent', 'springsense')
  expect(readlinkSync(link)).toBe(shim)
  // 装好的命令（PATH 里的符号链接 → 小脚本 → 应用的可执行文件跑 agent.cjs）：不用指定 socket（agent.json 里有）
  const viaPath = await helper(['courses', '--json'], '', { SPRINGSENSE_AGENT_SOCKET: '', ELECTRON_RUN_AS_NODE: '' }, link, [])
  expect(viaPath.err).toBe('')
  expect(JSON.parse(viaPath.out)[0].code).toBe('TEST')

  const cursor = row('Cursor')
  await expect(cursor.getByText('未添加', { exact: true })).toBeVisible()
  await cursor.getByRole('button', { name: '添加', exact: true }).click()
  await expect(cursor.getByText('已添加', { exact: true })).toBeVisible()
  const cursorFile = join(home, '.cursor', 'mcp.json')
  expect(JSON.parse(readFileSync(cursorFile, 'utf8'))).toEqual({ mcpServers: { other: { command: 'other-mcp' }, springsense: { type: 'stdio', command: shim, args: ['mcp'] } } })
  expect(existsSync(`${cursorFile}.springsense-backup`)).toBe(true)

  const codex = row('Codex')
  await codex.getByRole('button', { name: '添加', exact: true }).click()
  await expect(codex.getByText('已添加', { exact: true })).toBeVisible()
  const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8')
  expect(toml).toContain('[mcp_servers.springsense]')
  expect(toml).toContain(`command = ${JSON.stringify(shim)}`)
  expect(toml).toContain('args = ["mcp"]')

  const claude = row('Claude Code')
  await claude.getByRole('button', { name: '添加', exact: true }).click()
  await expect(claude.getByText('已添加', { exact: true })).toBeVisible()
  expect(readFileSync(join(home, 'claude-args.log'), 'utf8').trim()).toBe(`mcp add --scope user springsense -- ${shim} mcp`)
  await expect(section().getByText('已接入', { exact: true })).toBeVisible()

  await section().getByRole('button', { name: '其他支持 MCP 的工具（通用配置）' }).click()
  await expect(section().getByLabel('MCP 配置', { exact: true })).toContainText(`"command": ${JSON.stringify(shim)}`)
  // 这一块比窗口还高、页面在里面的滚动区里滚：滚到这一块的顶上，截整个窗口（截元素会截到滚动区外面的样子）
  const shoot = async (name: string): Promise<void> => {
    await section().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(400)
    await page.screenshot({ path: `test-results/agent-settings-${name}.png` })
  }
  await shoot('light')
  await page.emulateMedia({ colorScheme: 'dark' })
  try {
    await shoot('dark')
  } finally {
    await page.emulateMedia({ colorScheme: 'light' })
  }

  // 减少动态效果：状态换上来的淡入、展开收起都是 0
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await cursor.getByRole('button', { name: '移除' }).click()
    await expect(cursor.getByText('未添加', { exact: true })).toBeVisible()
    expect(await cursor.getByText('未添加', { exact: true }).evaluate((el) => getComputedStyle(el).animationDuration)).toBe('0s')
    const reveal = section().locator('[data-reveal]').filter({ has: page.getByLabel('MCP 配置', { exact: true }) })
    expect(await reveal.evaluate((el) => `${getComputedStyle(el).animationDuration} ${getComputedStyle(el).transitionDuration}`)).toMatch(/^0s 0s(, 0s)*$/)
    await section().getByRole('button', { name: '其他支持 MCP 的工具（通用配置）' }).click()
    await expect(section().getByLabel('MCP 配置', { exact: true })).toHaveCount(0)
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  expect(JSON.parse(readFileSync(cursorFile, 'utf8'))).toEqual({ mcpServers: { other: { command: 'other-mcp' } } })
  await codex.getByRole('button', { name: '移除' }).click()
  await expect(codex.getByText('未添加', { exact: true })).toBeVisible()
  expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toBe('')
  await claude.getByRole('button', { name: '移除' }).click()
  await expect(claude.getByText('未添加', { exact: true })).toBeVisible()
  await cli.getByRole('button', { name: '卸载' }).click()
  await expect(cli.getByText('未安装', { exact: true })).toBeVisible()
  expect(existsSync(link)).toBe(false)
  await expect(section().getByText('未接入', { exact: true })).toBeVisible()

  // 找不到 claude 命令（这里把假的改成不能执行）：窗口回到前台时重新看一次，Claude Code 那一行给要在终端里运行的命令
  chmodSync(fakeClaude, 0o644)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(claude).toContainText('没找到 claude 命令')
  await expect(claude.getByLabel('添加到 Claude Code 的命令', { exact: true })).toHaveText(`claude mcp add --scope user springsense -- '${shim}' mcp`)
  await expect(claude.getByRole('button', { name: '添加', exact: true })).toHaveCount(0)
  await shoot('no-claude')
  // 没有 claude 命令，但已经在终端里添加过了：给移除的那行命令（不是还让它添加）
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { springsense: { type: 'stdio', command: shim, args: ['mcp'] } } }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(claude.getByText('已添加', { exact: true })).toBeVisible()
  await expect(claude).toContainText('要移除的话在终端里运行下面这行')
  await expect(claude.getByLabel('从 Claude Code 移除的命令', { exact: true })).toHaveText('claude mcp remove --scope user springsense')
})
