// 同学的提交情况（离线）：看板卡片「同学已提交 x/N」→ 同学列表 → 只读查看某位同学的作业文件（Markdown + 图片、PDF；他改过的标出来，
// 外部图片不加载，.venv 不列出，PDF 先下载好、读不到可以重试）→ 放大查看 → 重新查询 → 换同学、读文件失败重试 → 只有 .venv、视频的文件夹
// → 有同学连不上时卡片变灰 → Token 失效给「去设置」；断开 Token 后说明需要 Token。
// 课程库 / 作业库是本地裸库（url.insteadOf），GitHub API 由本地桩扮演（SPRINGSENSE_GITHUB_API_BASE）。
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { addCourseViaUi, launchApp, nav, pdfLoaded, type LaunchedApp } from './app'

const STUDENT_URL = 'https://github.com/e2e-student/2026-CLASS.git'
const TEACHER_URL = 'https://github.com/e2e-teacher/2026-CLASS.git'
const TOKEN = 'ghp_e2e_classmates_token'

const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 24 Tf 40 90 Td (Alice report) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

/** 同学 Markdown 里指向外部服务器的图片（端口 1 上没有服务）：不能被请求 */
const TRACKER = '127.0.0.1:1'
/** 同学的 Mermaid 图（#49）的标签里的外部图片：画图的时候、显示的时候都不能被请求 */
const MERMAID_TRACKER = '127.0.0.1:2'

/** alice 的作业库里的文件：A0_task.md、README.md 是老师放的（她没改过），按名字排在她的答案前面 */
const ALICE_FILES: Record<string, string | Buffer> = {
  'assignment-01/A0_task.md': '# 第一题（老师给的题目）\n',
  'assignment-01/README.md': '# 作业 1\n',
  'assignment-01/answer.md':
    '# Alice 的答案\n\n第一题：用能量守恒。\n\n![受力图](assets/fig.png)\n\n' +
    `![t](https://${TRACKER}/track.png?viewer=1) ![p](//${TRACKER}/pr.png)\n\n` +
    `<span style="background-image:url(https://${TRACKER}/bg.png)">背景</span> <img src="https://${TRACKER}/raw.png" srcset="https://${TRACKER}/2x.png 2x">\n\n` +
    // 内嵌的 SVG 也能自己去请求外部地址（url() 填充、<image>、<use>）
    `<svg width="10" height="10"><rect width="10" height="10" fill="url(https://${TRACKER}/fill.svg#p)"/><image href="https://${TRACKER}/svgimg.png"/><use href="https://${TRACKER}/use.svg#x"/></svg>\n\n` +
    `\`\`\`mermaid\ngraph TD\n  A[受力分析] --> B["<img src='https://${MERMAID_TRACKER}/mm.png'> 结论"]\n  click A call window.__pwned()\n  click B href "javascript:window.__pwned=1"\n\`\`\`\n`,
  'assignment-01/report.pdf': PDF,
  'assignment-01/assets/fig.png': PNG
}

test.describe.configure({ mode: 'serial' })

const root = mkdtempSync(join(tmpdir(), 'ssh-classmates-'))
const gitconfig = join(root, 'gitconfig')
let launched: LaunchedApp
let page: Page
let githubStub: Server
/** 应用发给 GitHub API 桩的请求 */
const calls: { method: string; url: string; auth: string | undefined }[] = []
/** 渲染进程发出的请求 */
const pageRequests: string[] = []
/** 桩的开关：Token 失效（fork 列表回 401）、bob 的文件下一次读取失败、alice 的 PDF 下一次读取失败（等一会儿才回）、bob 的 assignment-02 里有视频 */
const stub = { badToken: false, bobReadFails: 0, pdfFails: 0, bobVideo: false }
/** 每位同学的 fork：pushed_at 和改动的文件（null = 查不到，drop = 连接断开） */
const forks: Record<string, { pushedAt: string; files: string[] | null | 'drop' }> = {
  'e2e-student': { pushedAt: '2026-10-01T00:00:00Z', files: ['assignment-01/mine.md'] },
  alice: { pushedAt: '2026-10-01T00:00:00Z', files: ['assignment-01/answer.md', 'assignment-01/assets/fig.png', 'assignment-01/report.pdf'] },
  bob: { pushedAt: '2026-10-01T00:00:00Z', files: ['assignment-02/notes.md'] },
  carol: { pushedAt: '2026-10-01T00:00:00Z', files: null }
}

async function startGithubStub(): Promise<string> {
  githubStub = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stub')
    calls.push({ method: req.method ?? '', url: url.pathname + url.search, auth: req.headers.authorization })
    const send = (status: number, body: unknown): void => {
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
    }
    const p = url.pathname
    let m: RegExpExecArray | null
    if (req.method !== 'GET') return send(405, { message: 'read-only stub' })
    if (p === '/repos/e2e-student/2026-CLASS')
      return send(200, {
        name: '2026-CLASS',
        owner: { login: 'e2e-student' },
        private: true,
        fork: true,
        default_branch: 'main',
        parent: { name: '2026-CLASS', owner: { login: 'e2e-teacher' }, default_branch: 'main' }
      })
    if (p === '/repos/e2e-teacher/2026-CLASS/forks' && stub.badToken) return send(401, { message: 'Bad credentials' })
    if (p === '/repos/e2e-teacher/2026-CLASS/forks')
      return send(
        200,
        url.searchParams.get('page') === '1'
          ? Object.entries(forks).map(([login, f]) => ({ name: '2026-CLASS', owner: { login }, default_branch: 'main', pushed_at: f.pushedAt }))
          : []
      )
    if ((m = /^\/repos\/e2e-teacher\/2026-CLASS\/compare\/main\.\.\.([^:]+):2026-CLASS:main$/.exec(p))) {
      const files = forks[m[1]]?.files
      if (files === 'drop') return req.socket.destroy()
      return files ? send(200, { ahead_by: 1, files: files.map((filename) => ({ filename })) }) : send(404, { message: 'Not Found' })
    }
    if (p === '/repos/bob/2026-CLASS/contents/assignment-01')
      return send(200, [{ type: 'file', name: 'bob.md', path: 'assignment-01/bob.md', size: 20, sha: 'bob' }])
    if (p === '/repos/bob/2026-CLASS/contents/assignment-02')
      return send(200, [
        // 他只提交了 Python 虚拟环境（和 .DS_Store）
        { type: 'dir', name: '.venv', path: 'assignment-02/.venv', size: 0, sha: 'bob-venv' },
        { type: 'file', name: '.DS_Store', path: 'assignment-02/.DS_Store', size: 6148, sha: 'ds' },
        ...(stub.bobVideo ? [{ type: 'file', name: 'demo.mp4', path: 'assignment-02/demo.mp4', size: 40 * 1024 * 1024, sha: 'mp4' }] : [])
      ])
    if (p === '/repos/bob/2026-CLASS/contents/assignment-01/bob.md') {
      if (stub.bobReadFails > 0 && stub.bobReadFails--) return send(502, { message: 'Server Error' })
      res.statusCode = 200
      return res.end('# Bob 的答案\n')
    }
    if (p === '/repos/alice/2026-CLASS/contents/assignment-01')
      return send(200, [
        ...['A0_task.md', 'README.md', 'answer.md', 'report.pdf'].map((name) => ({
          type: 'file',
          name,
          path: `assignment-01/${name}`,
          size: Buffer.byteLength(ALICE_FILES[`assignment-01/${name}`]),
          sha: name
        })),
        { type: 'dir', name: 'assets', path: 'assignment-01/assets', size: 0, sha: 'assets-tree' },
        // 她把 Python 虚拟环境也提交了：不列出来
        { type: 'dir', name: '.venv', path: 'assignment-01/.venv', size: 0, sha: 'venv-tree' }
      ])
    if (p === '/repos/alice/2026-CLASS/git/trees/assets-tree')
      return send(200, { tree: [{ path: 'fig.png', type: 'blob', size: PNG.length }], truncated: false })
    if ((m = /^\/repos\/alice\/2026-CLASS\/contents\/(.+)$/.exec(p))) {
      if (m[1] === 'assignment-01/report.pdf' && stub.pdfFails > 0 && stub.pdfFails--) return void setTimeout(() => send(502, { message: 'Server Error' }), 800)
      const file = ALICE_FILES[decodeURIComponent(m[1])]
      if (file === undefined || req.headers.accept !== 'application/vnd.github.raw+json') return send(404, { message: 'Not Found' })
      res.statusCode = 200
      return res.end(file)
    }
    send(404, { message: 'Not Found' })
  })
  await new Promise<void>((r) => githubStub.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(githubStub.address() as AddressInfo).port}`
}

const card = (dir: string): ReturnType<Page['locator']> => page.locator('article').filter({ has: page.getByText(dir, { exact: true }) })

test.beforeAll(async () => {
  const upstream = join(root, 'upstream.git')
  const origin = join(root, 'origin.git')
  const work = join(root, 'teacher')
  writeFileSync(
    gitconfig,
    `[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${origin}"]\n\tinsteadOf = ${STUDENT_URL}\n[url "${upstream}"]\n\tinsteadOf = ${TEACHER_URL}\n`
  )
  const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } })
  git(root, 'init', '-q', '--bare', '-b', 'main', upstream)
  git(root, 'init', '-q', '-b', 'main', work)
  for (const dir of ['assignment-01', 'assignment-02']) {
    mkdirSync(join(work, dir), { recursive: true })
    writeFileSync(join(work, dir, 'README.md'), `# 作业 ${dir.slice(-1)}\n\n截止时间：2099 年 1 月 1 日\n`)
  }
  git(work, 'add', '-A')
  git(work, 'commit', '-qm', 'Publish assignments')
  git(work, 'push', '-q', upstream, 'HEAD:main')
  git(root, 'clone', '-q', '--bare', upstream, origin)

  // 已经连接了 Token（测试里明文保存，SPRINGSENSE_PLAIN_SECRETS=1）
  const userData = join(root, 'userData')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify({
      version: 1,
      github: { tokenEnc: 'plain:' + Buffer.from(TOKEN).toString('base64'), tokenSource: 'manual', login: 'e2e-student', scopes: ['repo'] }
    })
  )
  const githubApi = await startGithubStub()
  launched = await launchApp({ userData, env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: githubApi } })
  page = launched.page
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  page.on('request', (r) => void pageRequests.push(r.url()))
  await addCourseViaUi(page, STUDENT_URL, null, /已自动设为课程库/)
  await nav(page, '作业看板').click()
})

test.afterAll(async () => {
  await launched?.app.close()
  githubStub?.close()
})

test('看板卡片显示「同学已提交 x/N」：不含自己，查不到的同学也算在总数里', async () => {
  await expect(card('assignment-01').getByRole('button', { name: '同学已提交 1/3' })).toBeVisible()
  await expect(card('assignment-02').getByRole('button', { name: '同学已提交 1/3' })).toBeVisible()
  await page.screenshot({ path: 'test-results/classmates-cards.png', animations: 'disabled' })
  // 自己的作业库不比较
  expect(calls.some((c) => c.url.includes('compare/main...e2e-student:'))).toBe(false)
})

test('同学列表 → 只读查看 alice 的文件：Markdown（含相对路径图片）、图片、PDF', async () => {
  await card('assignment-01').getByRole('button', { name: '同学已提交 1/3' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: /同学的提交 · assignment-01/ })).toBeVisible()
  await expect(dialog.getByText('另外 1 位同学还没在这个文件夹里提交改动')).toBeVisible()
  await expect(dialog.getByText(/1 位同学的作业库查不到/)).toBeVisible()
  await expect(dialog.getByText(/只读：内容直接从 GitHub 读取/)).toBeVisible()

  // 记下之后写成的图片（blob）里的 SVG 原文（页面的 CSP 不许 fetch blob:）：看她的 Mermaid 图画成了什么
  await page.evaluate(() => {
    const svgs: string[] = []
    ;(window as unknown as { __svgs: string[] }).__svgs = svgs
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (o: Blob | MediaSource) => {
      if (o instanceof Blob && o.type === 'image/svg+xml') void o.text().then((t) => svgs.push(t))
      return create(o)
    }
  })
  await dialog.getByRole('button', { name: 'alice', exact: true }).click()
  const files = dialog.getByRole('region', { name: 'alice 的文件' })
  // 她改过的标着「改动」排在前面，老师放的题目、README 在后面
  await expect(files.getByRole('button')).toHaveText([/^answer\.md改动/, /^assets\/fig\.png改动/, /^report\.pdf改动/, /^A0_task\.md\d/, /^README\.md\d/])
  await expect(files.getByText(/标着「改动」的是他新加或改过的文件/)).toBeVisible()
  await expect(files.getByText('已略过 .venv 等依赖 / 缓存文件夹（1 个）')).toBeVisible()
  expect(calls.some((c) => c.url.includes('venv-tree'))).toBe(false)
  // 先打开她改过的 Markdown（不是老师的 A0_task.md）；里面的相对路径图片也从她的作业库读
  await expect(dialog.getByRole('heading', { name: 'Alice 的答案' })).toBeVisible()
  await expect(files.getByRole('button', { name: /^answer\.md/ })).toHaveAttribute('aria-pressed', 'true')
  const img = dialog.locator('.vditor-reset img').first()
  await expect(img).toHaveAttribute('src', /^hwfile:\/\/classmate\//)
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
  // 外部图片（可以用来知道谁在什么时候看了）不加载，换成说明；内联样式里的外部地址也去掉
  await expect(dialog.getByText('外部图片没有加载：t')).toBeVisible()
  await expect(dialog.getByText('外部图片没有加载：p')).toBeVisible()
  expect(await dialog.locator('.vditor-reset img:not(.ss-mermaid > img)').evaluateAll((list) => list.map((i) => (i as HTMLImageElement).src))).toEqual([
    expect.stringMatching(/^hwfile:\/\/classmate\//)
  ])
  // 她的 Mermaid 图画成一张图片（blob:，不能加载、不能运行任何东西），标签里的外部图片不请求（#49）
  const diagram = dialog.locator('.vditor-reset .ss-mermaid > img')
  await expect(diagram).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => diagram.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
  // strict：javascript: 链接被去掉（<a> 没有 href），标签里的 HTML 过滤过（没有 on… 属性、没有外部图片）
  const svgs = (): Promise<string[]> => page.evaluate(() => (window as unknown as { __svgs: string[] }).__svgs.filter((t) => t.includes('受力分析')))
  await expect.poll(async () => (await svgs()).length).toBeGreaterThan(0)
  const svg = (await svgs())[0]
  expect(svg).not.toMatch(/javascript:/i)
  expect(svg).toMatch(/<a\b/)
  expect(svg).not.toMatch(/<a\b[^>]*href=/)
  expect(svg).not.toMatch(/\son[a-z]+\s*=/i)
  expect(svg).not.toContain(MERMAID_TRACKER)
  await diagram.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/mermaid-classmates-light.png', animations: 'disabled' })
  const lightSrc = await diagram.getAttribute('src')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => diagram.getAttribute('src')).not.toBe(lightSrc)
  await expect.poll(() => diagram.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/mermaid-classmates-dark.png', animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'light' })
  expect(pageRequests.filter((u) => u.includes(MERMAID_TRACKER))).toEqual([])
  expect(await dialog.locator('.vditor-reset').innerHTML()).not.toContain(TRACKER)
  await page.waitForTimeout(300)
  expect(pageRequests.filter((u) => u.includes(TRACKER))).toEqual([])
  await page.waitForFunction(() => !document.querySelector('[class*="ant-zoom"]'))
  await page.screenshot({ path: 'test-results/classmates-viewer.png', animations: 'disabled' })

  // PDF 先下载好再显示：这期间说明在读什么；读不到时说明原因，可以重试
  stub.pdfFails = 1
  await files.getByRole('button', { name: /^report\.pdf/ }).click()
  const pane = dialog.getByRole('region', { name: '文件内容' })
  await expect(pane.getByText(/^正在从 GitHub 读取「report\.pdf」（\d+ B）…$/)).toBeVisible()
  await expect(pane.getByText('读取同学的文件失败（GitHub 返回 502）')).toBeVisible()
  await expect(pane.getByRole('button', { name: '在 GitHub 上查看' })).toBeVisible()
  await pane.getByRole('button', { name: '重试' }).click()
  await expect(dialog.locator('iframe[title="report.pdf"]')).toBeVisible()
  await expect.poll(() => calls.some((c) => c.url === '/repos/alice/2026-CLASS/contents/assignment-01/report.pdf?ref=main')).toBe(true)
  // 阅读器真的装进了文档（#31）
  await expect.poll(() => pdfLoaded(launched.app, 'hwfile://classmate/')).toBe(true)
  await page.waitForTimeout(1500)
  await page.screenshot({ path: 'test-results/classmates-pdf.png', animations: 'disabled' })

  await files.getByRole('button', { name: /^assets\/fig\.png/ }).click()
  const pic = dialog.locator('img[alt="fig.png"]')
  await expect(pic).toBeVisible()
  await expect.poll(() => pic.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true)
})

test('放大查看：弹窗差不多占满窗口，Markdown 用正常字号、正文更宽；还原后回到原来的大小；关掉再打开还记得', async () => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('region', { name: 'alice 的文件' }).getByRole('button', { name: /^answer\.md/ }).click()
  await expect(dialog.getByRole('heading', { name: 'Alice 的答案' })).toBeVisible()
  const md = dialog.locator('.vditor-reset')
  const size = async (): Promise<{ w: number; h: number }> => {
    const b = await dialog.boundingBox()
    return { w: Math.round(b?.width ?? 0), h: Math.round(b?.height ?? 0) }
  }
  const viewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
  expect((await size()).w).toBe(1080)
  expect(await md.evaluate((el) => getComputedStyle(el).fontSize)).toBe('14px')
  expect(await md.evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(700)

  await dialog.getByRole('button', { name: '放大查看' }).click()
  await expect.poll(size).toEqual({ w: viewport.w - 32, h: viewport.h - 32 })
  expect(await page.evaluate(() => localStorage.getItem('ss.classmates.maximized'))).toBe('1')
  expect(await md.evaluate((el) => getComputedStyle(el).fontSize)).toBe('15px')
  // 正文不再限制在 640px 以内（压缩排版是 620px）
  expect(await md.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(760)
  await page.screenshot({ path: 'test-results/classmates-maximized.png', animations: 'disabled' })

  await dialog.getByRole('button', { name: '关闭' }).last().click()
  await expect(dialog).toBeHidden()
  // 换个页面再回来：看板重新挂载，从 localStorage 读
  await nav(page, '备忘录').click()
  await nav(page, '作业看板').click()
  await card('assignment-01').getByRole('button', { name: '同学已提交 1/3' }).click()
  await expect(dialog.getByRole('button', { name: '还原' })).toBeVisible()
  await expect.poll(size).toEqual({ w: viewport.w - 32, h: viewport.h - 32 })
  await dialog.getByRole('button', { name: '还原' }).click()
  await expect.poll(async () => (await size()).w).toBe(1080)
  await expect(dialog.getByRole('button', { name: '放大查看' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('ss.classmates.maximized'))).toBe('0')
})

test('两栏可以拖宽度：同学列表、文件列表右边的拖动条（拖、方向键），有最窄最宽；关掉再打开还记得', async () => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'alice', exact: true }).click()
  const people = dialog.getByRole('complementary', { name: '已提交的同学' })
  const files = dialog.getByRole('region', { name: 'alice 的文件' })
  await expect(files).toBeVisible()
  const width = async (l: typeof people): Promise<number> => Math.round((await l.boundingBox())!.width)
  await expect.poll(() => width(people)).toBe(210)
  await expect.poll(() => width(files)).toBe(250)
  const drag = async (name: string, dx: number): Promise<void> => {
    const box = (await dialog.getByRole('separator', { name }).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 120)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + 120, { steps: 4 })
    await page.mouse.up()
  }
  await drag('拖动调整同学列表宽度', 60)
  await expect.poll(() => width(people)).toBe(270)
  await drag('拖动调整文件列表宽度', 80)
  await expect.poll(() => width(files)).toBe(330)
  // 预览那一栏跟着变窄，不出弹窗
  const preview = dialog.getByRole('region', { name: '文件内容' })
  const dialogBox = (await dialog.boundingBox())!
  const previewBox = (await preview.boundingBox())!
  expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 1)
  await page.screenshot({ path: 'test-results/classmates-resized.png', animations: 'disabled' })
  // 最宽、最窄
  await drag('拖动调整同学列表宽度', 400)
  await expect.poll(() => width(people)).toBe(340)
  await drag('拖动调整文件列表宽度', -400)
  await expect.poll(() => width(files)).toBe(180)
  // 方向键：一次 16
  await dialog.getByRole('separator', { name: '拖动调整文件列表宽度' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => width(files)).toBe(196)
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('ss.classmates.widths')))!)).toEqual({ people: 340, files: 196 })
  // 关掉、换个页面再回来（看板重新挂载，从 localStorage 读）：还是这个宽度
  await dialog.getByRole('button', { name: '关闭' }).last().click()
  await expect(dialog).toBeHidden()
  await nav(page, '备忘录').click()
  await nav(page, '作业看板').click()
  await card('assignment-01').getByRole('button', { name: '同学已提交 1/3' }).click()
  await dialog.getByRole('button', { name: 'alice', exact: true }).click()
  await expect(files).toBeVisible()
  // 弹窗刚打开时在放大的动画里（量到的宽度按比例小一些）：等它放完
  await expect.poll(() => width(people)).toBe(340)
  await expect.poll(() => width(files)).toBe(196)
  // 拖回默认，后面的用例照原来的样子
  await drag('拖动调整同学列表宽度', -130)
  await drag('拖动调整文件列表宽度', 54)
  await expect.poll(() => width(people)).toBe(210)
  await expect.poll(() => width(files)).toBe(250)
})

test('重新查询：bob 在 assignment-01 里也提交了 → 已提交 2/3', async () => {
  forks.bob = { pushedAt: '2026-10-20T00:00:00Z', files: ['assignment-02/notes.md', 'assignment-01/bob.md'] }
  const before = calls.filter((c) => c.url.includes('/compare/')).length
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '重新查询同学的提交情况' }).click()
  await expect(dialog.getByText(/已提交 2\/3/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'bob', exact: true })).toBeVisible()
  // pushed_at 没变的 alice 不再比较；查不到的 carol 再试一次
  const compares = calls.filter((c) => c.url.includes('/compare/')).slice(before).map((c) => c.url)
  expect(compares.sort()).toEqual([
    '/repos/e2e-teacher/2026-CLASS/compare/main...bob:2026-CLASS:main?per_page=1',
    '/repos/e2e-teacher/2026-CLASS/compare/main...carol:2026-CLASS:main?per_page=1'
  ])
})

test('换同学：不会拿上一位同学打开的文件路径去读新同学的仓库；读文件失败可以重试', async () => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'alice', exact: true }).click()
  await dialog.getByRole('region', { name: 'alice 的文件' }).getByRole('button', { name: /^assets\/fig\.png/ }).click()
  await expect(dialog.locator('img[alt="fig.png"]')).toBeVisible()
  stub.bobReadFails = 1
  const before = calls.length
  await dialog.getByRole('button', { name: 'bob', exact: true }).click()
  await expect(dialog.getByText('读取同学的文件失败（GitHub 返回 502）')).toBeVisible()
  await expect(dialog.getByRole('region', { name: '文件内容' }).getByRole('button', { name: '在 GitHub 上查看' })).toBeVisible()
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog.getByRole('heading', { name: 'Bob 的答案' })).toBeVisible()
  const bobCalls = calls.slice(before).map((c) => c.url).filter((u) => u.startsWith('/repos/bob/'))
  expect(bobCalls).toEqual([
    '/repos/bob/2026-CLASS/contents/assignment-01?ref=main',
    '/repos/bob/2026-CLASS/contents/assignment-01/bob.md?ref=main',
    '/repos/bob/2026-CLASS/contents/assignment-01/bob.md?ref=main'
  ])
  expect(pageRequests.some((u) => u.includes('/bob/assignment-01/assets/'))).toBe(false)
  await dialog.getByRole('button', { name: '关闭' }).last().click()
  await expect(card('assignment-01').getByRole('button', { name: '同学已提交 2/3' })).toBeVisible()
})

test('同学的文件夹里只有略过的 .venv：不说是空的；只有不能预览的文件时不自动打开，提示选一个文件', async () => {
  const dialog = page.getByRole('dialog')
  const files = dialog.getByRole('region', { name: 'bob 的文件' })
  await card('assignment-02').getByRole('button', { name: '同学已提交 1/3' }).click()
  await dialog.getByRole('button', { name: 'bob', exact: true }).click()
  await expect(files.getByText('已略过 .venv 等依赖 / 缓存文件夹（1 个）')).toBeVisible()
  await expect(files.getByText('这个文件夹是空的')).toBeHidden()
  await dialog.getByRole('button', { name: '关闭' }).last().click()
  await expect(dialog).toBeHidden()

  stub.bobVideo = true
  await card('assignment-02').getByRole('button', { name: '同学已提交 1/3' }).click()
  await dialog.getByRole('button', { name: 'bob', exact: true }).click()
  await expect(files.getByRole('button', { name: /^demo\.mp4/ })).toBeVisible()
  const pane = dialog.getByRole('region', { name: '文件内容' })
  await expect(pane.getByText('在左边选一个文件查看')).toBeVisible()
  await files.getByRole('button', { name: /^demo\.mp4/ }).click()
  await expect(pane.getByText('demo.mp4 · 40.0 MB，这种文件不能在应用里预览')).toBeVisible()
  await dialog.getByRole('button', { name: '关闭' }).last().click()
  await expect(dialog).toBeHidden()
})

test('有同学这次没查到（连接断了）：其他同学照查，卡片变灰并说明数字可能偏少', async () => {
  forks.dave = { pushedAt: '2026-10-20T00:00:00Z', files: 'drop' }
  const before = calls.length
  await card('assignment-01').getByRole('button', { name: '同学已提交 2/3' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '重新查询同学的提交情况' }).click()
  await expect(dialog.getByText('1 位同学这次还没查到，过几分钟会自动再查，也可以点右上角重新查询')).toBeVisible()
  await expect(dialog.getByText(/1 位同学这次没查成（无法连接 GitHub/)).toBeVisible()
  await expect(dialog.getByText(/已提交 2\/4/)).toBeVisible()
  // 只有查不到权限的 carol 算「查不到」
  await expect(dialog.getByText('1 位同学的作业库查不到（没有权限，或者仓库是空的）')).toBeVisible()
  // dave 重试过一次
  expect(calls.slice(before).filter((c) => c.url.includes('compare/main...dave:')).length).toBeGreaterThanOrEqual(2)
  await dialog.getByRole('button', { name: '关闭' }).last().click()
  const entry = card('assignment-01').getByRole('button', { name: '同学已提交 2/4' })
  await expect(entry).toHaveAttribute('title', /还有 1 位同学这次没查到，数字可能偏少/)
  await expect(entry).toHaveClass(/classmatesMuted/)
})

test('Token 失效：说明原因，可以去设置', async () => {
  stub.badToken = true
  await card('assignment-01').getByRole('button', { name: /已提交 2\/4/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '重新查询同学的提交情况' }).click()
  await expect(dialog.getByRole('status')).toContainText('GitHub Token 无效或已过期，请在设置中重新设置')
  await expect(dialog.getByRole('status').getByRole('button', { name: '去设置' })).toBeVisible()
  stub.badToken = false
  await dialog.getByRole('button', { name: '关闭' }).last().click()
})

test('只读、Token 不进渲染进程：只发 GET，都带 Token；页面里找不到 Token', async () => {
  expect(calls.length).toBeGreaterThan(0)
  expect(calls.every((c) => c.method === 'GET')).toBe(true)
  expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true)
  expect(await page.content()).not.toContain(TOKEN)
  expect(await page.evaluate(() => JSON.stringify(localStorage) + document.cookie)).not.toContain(TOKEN)
})

test('断开 Token 后：卡片变成「同学的提交」，点开说明需要 Token 并可以去设置', async () => {
  await nav(page, '设置').click()
  await page.getByRole('button', { name: '断开' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: '断开' }).click()
  await expect(page.getByText('还没连接 GitHub')).toBeVisible()
  await nav(page, '作业看板').click()
  const entry = card('assignment-01').getByRole('button', { name: '同学的提交' })
  await expect(entry).toBeVisible()
  await entry.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(/查看同学的提交情况需要 GitHub Token/)).toBeVisible()
  await page.screenshot({ path: 'test-results/classmates-no-token.png', animations: 'disabled' })
  await dialog.getByRole('button', { name: '去设置' }).click()
  await expect(page.getByText('还没连接 GitHub')).toBeVisible()
})
