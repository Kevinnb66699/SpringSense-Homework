// 发布热更新前后的实测（打包好的应用、隐藏窗口、临时数据目录，不碰你自己的应用数据）：
// 用 release/mac-arm64 里的 0.2.0 安装包，按真的更新流程一路更新上去，再检查更新本身和各版的功能：
// 第一次打开新版本时的引导（盖住整个窗口：放得出来、「跳过」后拿掉并记下）、
// 编辑器（任务列表、⇧↵、$$、#39 公式块、表格里的 |、⌘B 整个词、代码块开头退格、表格工具条）、文件栏拖动 / ⌘Z / 删除撤销、头像、多启动、PDF、加粗、MathJax、Mermaid 图、源码 + 预览、菜单栏图标（测试状态）、AI 工具接入（安装包的可执行文件跑命令行工具、MCP 握手）；之后「已是最新」。
//
// 用法（见 docs/DEVLOG.md 里的发布步骤）：
//   npm run release:hot -- --version x.y.z --dry-run --out /tmp/hot-x.y.z --notes "…"   先只生成更新包
//   npm run release:check -- /tmp/hot-x.y.z     本地：0.2.0 → 线上现在的版本（自动下载）→ 这个更新包（本机起一个更新服务）
//   npm run release:hot -- --version x.y.z --no-build --notes "…"                       发布
//   npm run release:check -- live               线上：0.2.0 按默认地址（它自己带的，原来的服务器）直接更新到线上最新，之后用新版本的地址检查更新
//   npm run release:check -- live https://dl.s2i2.si/springsense-homework/   同上，但 0.2.0 从给的地址更新（先验证新的下载站：旧版本的应用能不能从那里更新）
// 输出里的 updateHosts：每一步更新程序请求了哪些地址（看得出是从哪个更新服务更新的）
// 可选环境变量：CHECK_GITHUB_LOGIN（设置里账号卡片显示谁的头像，默认 Kevinnb66699）。
// 要的东西：release/mac-arm64 里的 0.2.0 安装包（打包时故意留着做基准）、网络（线上更新包、GitHub 头像、免费 AI 的说明）。
const { _electron: electron } = require('@playwright/test')
const { execFileSync, spawnSync } = require('node:child_process')
const { mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')

const ROOT = join(__dirname, '..')
const EXE = join(ROOT, 'release/mac-arm64/SpringSense Homework.app/Contents/MacOS/SpringSense Homework')
/** 更新服务地址（和应用、发布脚本同一份）：线上的版本从这里按先后取 */
const UPDATE = JSON.parse(readFileSync(join(ROOT, 'src/shared/updateServer.json'), 'utf8'))
const LOGIN = process.env.CHECK_GITHUB_LOGIN || 'Kevinnb66699'
const arg = process.argv[2]
const live = arg === 'live'
/** live 后面给了地址：安装包自带的 0.2.0 不按自己的默认地址，改从这个地址更新（SPRINGSENSE_UPDATE_URL，旧版本的应用也认），比如先验证新的下载站 */
const liveBase = live && process.argv[3] ? process.argv[3].replace(/\/?$/, '/') : null
if (!arg) {
  console.error('用法：npm run release:check -- <--dry-run 生成的更新目录> | live [更新服务地址]')
  process.exit(2)
}
if (!existsSync(EXE)) {
  console.error(`找不到基准安装包：${EXE}（release/mac-arm64 里要有 0.2.0 的打包版）`)
  process.exit(2)
}
const WORK = mkdtempSync(join(tmpdir(), 'ss-hot-check-'))
/** latest.json 里的版本号 */
const versionOf = (latest) => JSON.parse(latest.manifest).version
/** 更新服务现在发的目录（本地实测时先发线上那份，再换成这次的） */
let root = null
let TARGET = ''
let PREV = ''

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(get, ms, what) {
  const end = Date.now() + ms
  for (;;) {
    const v = await get()
    if (v) return v
    if (Date.now() > end) throw new Error('等待超时：' + what)
    await sleep(200)
  }
}

async function updateServer() {
  const server = createServer((req, res) => {
    const p = decodeURIComponent((req.url || '').replace(/^\/updates\//, ''))
    const f = join(root, p)
    if (p.includes('..') || !existsSync(f)) return void res.writeHead(404).end()
    const body = readFileSync(f)
    res.writeHead(200, { 'content-length': body.length }).end(body)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { server, base: `http://127.0.0.1:${server.address().port}/updates/` }
}
function envFor(userData, base, extraEnv = {}) {
  // SPRINGSENSE_NO_TOUR：第一次打开时的引导不自动放，不然它盖住检查要点的按钮（旧版本不认识它，没影响）；tourCheck 那一次传 '' 打开
  // SPRINGSENSE_AGENT_*：设置页「AI 工具接入」不读你自己的 ~/.cursor、~/.codex、~/.claude.json，不跑登录 shell、不找 claude（旧版本不认识，没影响）
  const env = {
    ...process.env,
    SPRINGSENSE_USER_DATA: userData,
    SPRINGSENSE_PLAIN_SECRETS: '1',
    SPRINGSENSE_HIDE_WINDOW: '1',
    SPRINGSENSE_NO_AUTO_REFRESH: '1',
    SPRINGSENSE_FAKE_NOTIFICATIONS: '1',
    SPRINGSENSE_NO_TOUR: '1',
    SPRINGSENSE_AGENT_HOME: join(userData, 'agent-home'),
    SPRINGSENSE_AGENT_LOGIN_PATH: '/usr/bin:/bin',
    SPRINGSENSE_AGENT_CLAUDE: 'none',
    ...extraEnv
  }
  delete env.ELECTRON_RUN_AS_NODE
  // socket 用应用自己算的位置（写在 agent.json 里，agentCheck 跑的命令行工具从那里找）
  delete env.SPRINGSENSE_AGENT_SOCKET
  delete env.SPRINGSENSE_TERMINAL_SHELL
  delete env.SPRINGSENSE_AI_RELAY_URL
  for (const k of ['LANG', 'LC_ALL', 'LC_CTYPE']) delete env[k]
  if (base) env.SPRINGSENSE_UPDATE_URL = base
  else delete env.SPRINGSENSE_UPDATE_URL
  return env
}
/** 应用开着时再直接启动一次可执行文件（拿不到单实例锁就退出） */
function extraLaunch(userData, base, extraEnv) {
  const r = spawnSync(EXE, [], { env: envFor(userData, base, extraEnv), timeout: 30_000 })
  return r.status ?? r.signal
}
async function launch(userData, base, extraEnv = {}) {
  const app = await electron.launch({ executablePath: EXE, args: [], env: envFor(userData, base, extraEnv), timeout: 60_000 })
  // 记下更新程序请求了哪些地址（latest.json、更新包）：看得出这一步是从哪个更新服务更新的。应用里的更新程序用的是 Electron 的 net.fetch
  await app
    .evaluate(({ net }) => {
      const orig = net.fetch.bind(net)
      globalThis.__updateUrls = []
      net.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        if (/\/latest\.json$|\.ssb$/.test(url)) globalThis.__updateUrls.push(url)
        return orig(input, init)
      }
    })
    .catch(() => {})
  // 隐藏窗口时关闭前的询问是系统对话框：「有未保存的修改」一律「不保存」
  await app.evaluate(({ dialog }) => {
    const show = dialog.showMessageBox.bind(dialog)
    dialog.showMessageBox = async (...args) => {
      const opts = args.length > 1 ? args[1] : args[0]
      if (opts && opts.message === '有未保存的修改') return { response: 1, checkboxChecked: false }
      return show(...args)
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}
const nav = (page, name) => page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true })
/** 这个应用的更新程序请求过的地址，写成「主机/路径最后一段」 */
const updateUrls = (a) =>
  a.app
    .evaluate(() => globalThis.__updateUrls ?? [])
    .then((urls) => urls.map((u) => `${new URL(u).host}/…/${u.split('/').pop()}`))
    .catch(() => ['（没记下）'])

/** 更新程序请求过的地址：每一步一组（out.updateHosts） */
const hosts = {}

async function updateTo(userData, base, from, to, fromLabel) {
  const a = await launch(userData, base)
  try {
    await nav(a.page, '设置').click()
    await a.page.getByText(`当前版本 ${from}（${fromLabel}）`).waitFor({ timeout: 15_000 })
    await a.page.getByRole('button', { name: '检查更新' }).click()
    try {
      await a.page.getByText(`新版本 ${to} 已下载好`).waitFor({ timeout: 90_000 })
    } catch (err) {
      // 没等到：把设置页上更新那一块的字、更新程序请求过的地址带进错误里（看得出是连不上、校验失败还是别的）
      const text = await a.page.locator('main').innerText().catch(() => '')
      const status = text.split('\n').filter((l) => /版本|更新|连不上|超时|失败|不对|返回/.test(l) && !/GitHub|DeepSeek|密钥/.test(l))
      throw new Error(`${from} → ${to} 没等到「已下载好」。设置页：${status.join(' | ').slice(0, 400)}；请求：${(await updateUrls(a)).join('，')}（${err.message.split('\n')[0]}）`)
    }
    hosts[`${from} → ${to}`] = await updateUrls(a)
  } finally {
    await a.app.close()
  }
}

/** 线上的 latest.json：按先后试各个更新服务地址（给了 liveBase 只用它），返回内容和答应的地址 */
async function liveLatest() {
  let failure = null
  for (const base of liveBase ? [liveBase] : UPDATE.bases) {
    try {
      const res = await fetch(`${base}latest.json`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(20_000) })
      if (!res.ok) throw new Error(`${base}latest.json 返回 ${res.status}`)
      return { latest: await res.json(), base }
    } catch (err) {
      failure = err
    }
  }
  throw failure
}

const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 28 Tf 40 90 Td (Hello PDF preview) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`

function fixtures(dir) {
  const STUDENT_URL = 'https://github.com/e2e-student/2026-TEST.git'
  const STUDENT_SSH = 'git@github.com:e2e-student/2026-TEST.git'
  const TEACHER_URL = 'https://github.com/e2e-teacher/2026-TEST.git'
  const gitconfig = join(dir, 'gitconfig')
  const upstreamBare = join(dir, 'upstream.git')
  const originBare = join(dir, 'origin.git')
  const teacher = join(dir, 'teacher')
  const myRepo = join(dir, 'my-homework', '2026-TEST')
  writeFileSync(
    gitconfig,
    `[user]\n\tname = Check\n\temail = check@example.com\n[init]\n\tdefaultBranch = main\n` +
      `[url "${originBare}"]\n\tinsteadOf = ${STUDENT_URL}\n\tinsteadOf = ${STUDENT_SSH}\n[url "${upstreamBare}"]\n\tinsteadOf = ${TEACHER_URL}\n` +
      `[url "${join(dir, 'nowhere')}/"]\n\tinsteadOf = git@github.com:SpringSense-Innovation-Institute/\n\tinsteadOf = https://github.com/SpringSense-Innovation-Institute/\n`
  )
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } }).trim()
  git(dir, 'init', '-q', '--bare', '-b', 'main', upstreamBare)
  git(dir, 'init', '-q', '-b', 'main', teacher)
  git(teacher, 'remote', 'add', 'origin', upstreamBare)
  const A = join(teacher, 'assignment-01')
  mkdirSync(join(A, 'notes'), { recursive: true })
  writeFileSync(join(A, 'README.md'), '# 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n\n加速度约合 $0.107\\text{ m/s}^2$。\n')
  writeFileSync(join(A, 'long.md'), '# 很长的笔记\n\n' + Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 段。`).join('\n\n') + '\n')
  writeFileSync(join(A, 'before.md'), '# before\n')
  writeFileSync(join(A, 'notes', 'keep.md'), '# keep\n')
  writeFileSync(join(A, 'doc.pdf'), PDF)
  writeFileSync(join(A, 'cjk.md'), '# 中文标点\n\n这是**「重点」**内容，**重点：**说明。\n\n$$\n\\begin{multline}a+b+c\\\\+d+e\\end{multline}\n$$\n\n$$\nE = mc^2\n$$\n')
  writeFileSync(join(A, 'tasks.md'), '- [ ] task one\n- [x] task two\n')
  writeFileSync(join(A, 'brk.md'), 'para one\n\nnext\n')
  writeFileSync(join(A, 'dol.md'), 'aaa\n\nbbb\n')
  writeFileSync(join(A, 'm39.md'), '1. asdfasdf\n    > $$asdfasdf$$\n2. asdf\n')
  writeFileSync(join(A, 'tbl.md'), '| a | b |\n| - | - |\n| x | y |\n')
  writeFileSync(join(A, 'word.md'), 'one two three\n')
  writeFileSync(join(A, 'code.md'), 'intro\n\n```py\ndef f():\n    return 1\n```\n')
  writeFileSync(join(A, 'mm.md'), '# 流程\n\n```mermaid\ngraph TD\n  A[开始] --> B{判断}\n  B -->|是| C[好]\n```\n')
  git(teacher, 'add', '-A')
  git(teacher, 'commit', '-qm', 'Publish assignment 01')
  git(teacher, 'push', '-q', 'origin', 'HEAD:main')
  git(dir, 'clone', '-q', '--bare', upstreamBare, originBare)
  mkdirSync(join(dir, 'my-homework'))
  git(join(dir, 'my-homework'), 'clone', '-q', STUDENT_URL, myRepo)
  git(myRepo, 'remote', 'set-url', 'origin', STUDENT_SSH)
  return { gitconfig, myRepo, STUDENT_URL, TEACHER_URL }
}

async function addCourse(a, fx) {
  const page = a.page
  await a.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
  }, join(fx.myRepo, '..'))
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByLabel('粘贴你的作业库链接').fill(fx.STUDENT_URL)
  await page.getByRole('button', { name: /^下一步/ }).click()
  await page.getByLabel('课程库链接').fill(fx.TEACHER_URL)
  await page.getByRole('button', { name: '选择文件夹…' }).click()
  await page.getByText(/用你电脑上已有的这个仓库/).waitFor({ timeout: 15_000 })
  await page.getByRole('button', { name: '开始下载' }).click()
  await page.getByText(/已添加，发现 \d+ 个作业/).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: '完成' }).click()
}

async function openAssignment(page) {
  await nav(page, '作业看板').click()
  const card0 = page.locator('article').filter({ hasText: 'assignment-01' })
  for (const tab of [null, /^历史作业/, /^进行中/]) {
    if (tab) await page.getByRole('radio', { name: tab }).click().catch(() => {})
    const end = Date.now() + 6000
    while (Date.now() < end && !(await card0.count())) await sleep(200)
    if (await card0.count()) break
  }
  // 标题是 AI 从作业说明里认出来的：按文件夹名找到卡片，点它的标题
  const art = card0.first()
  const title = ((await art.locator('h3').first().textContent()) || '').trim()
  await art.getByRole('button', { name: title, exact: true }).click()
  await page.getByRole('tree').waitFor({ timeout: 15_000 })
}

const aiSection = (page) => page.getByRole('region', { name: /识别作业信息/ })
const pdfLoaded = (app) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.some(
      (f) => !!f.parent?.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/') && f.url.startsWith('hwfile:')
    )
  )
/**
 * AI 工具接入（MCP / 命令行 springsense）：热更新上来的应用启动时把命令行工具放到 userData/agent/。和学生电脑上一样跑那里的小脚本
 * （它用安装包的可执行文件当 Node 跑 agent.cjs），不指定 socket：命令行工具从应用写的 agent.json 里找到它。
 * 列出作业里有 assignment-01；MCP 的 initialize + tools/list 握手得上，tools/call（list_courses）连得到应用
 */
function agentCheck(userData) {
  const shim = join(userData, 'agent', 'springsense')
  if (!existsSync(join(userData, 'agent', 'agent.cjs')) || !existsSync(shim) || !existsSync(join(userData, 'agent', 'agent.json')))
    throw new Error('应用没放好命令行工具：' + shim)
  if (!readFileSync(shim, 'utf8').includes(EXE)) throw new Error('小脚本跑的不是这个应用的可执行文件：' + readFileSync(shim, 'utf8'))
  const env = { ...process.env, SPRINGSENSE_AGENT_NO_LAUNCH: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.SPRINGSENSE_AGENT_SOCKET
  const list = spawnSync(shim, ['assignments', '--all', '--json'], { env, encoding: 'utf8', timeout: 30_000 })
  if (list.status !== 0) throw new Error('springsense assignments 失败：' + (list.stderr || list.error))
  const names = JSON.parse(list.stdout).map((x) => x.name)
  if (!names.some((n) => n.endsWith('/assignment-01'))) throw new Error('springsense assignments 里没有 assignment-01：' + names.join('、'))
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'release-check', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_courses', arguments: {} } }
  ]
  const mcp = spawnSync(shim, ['mcp'], { env, input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', encoding: 'utf8', timeout: 30_000 })
  const msgs = (mcp.stdout || '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const init = msgs.find((m) => m.id === 1)
  const tools = msgs.find((m) => m.id === 2)
  const call = msgs.find((m) => m.id === 3)
  const courses = call?.result && !call.result.isError ? JSON.parse(call.result.content[0].text) : null
  if (mcp.status !== 0 || !init?.result?.protocolVersion || !tools?.result?.tools?.some((t) => t.name === 'submit_assignment') || !courses?.length)
    throw new Error('MCP 不对：' + (mcp.stdout || '').slice(0, 300) + (mcp.stderr || ''))
  return { assignments: names.length, protocol: init.result.protocolVersion, tools: tools.result.tools.length, courses: courses.length }
}

const trayTitle = (app) => app.evaluate(() => (globalThis.__ssTray ? { tray: globalThis.__ssTray.tray, title: globalThis.__ssTray.title, badge: globalThis.__ssTray.badge } : null))
const row = (page, name) => page.getByRole('tree').getByText(name, { exact: true })
const toastOf = (page, text) => page.locator('.ss-toast').filter({ hasText: text })
async function dragRow(page, from, to) {
  const c = async (l) => {
    const b = await l.boundingBox()
    return { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 }
  }
  const a = await c(from)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  const b = await c(to)
  await page.mouse.move(b.x, b.y, { steps: 12 })
  await sleep(200)
  await page.mouse.up()
}
async function rowMenu(page, name, item) {
  await row(page, name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: item }).last().click()
}
const focusTree = (page) => page.getByRole('treeitem').first().focus()
function heldCount(userData) {
  const r = join(userData, 'move-held')
  if (!existsSync(r)) return 0
  let n = 0
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : n++
  }
  walk(r)
  return n
}
/**
 * 第一次打开新版本时的引导（每个热更新上来的人第一次都会看到，盖住整个窗口、挡住所有点击）：
 * 放得出来（看板画好后 0.5 秒开始；卡片量好位置之前是 visibility: hidden，waitFor visible 就是放好了）、下面没有开着的弹窗；
 * 「跳过」后拿掉、config.json 记下放过了，之后界面点得到
 */
async function tourCheck(page, userData) {
  const card = page.locator('[data-guide-tour] [role="dialog"]')
  await card.waitFor({ state: 'visible', timeout: 30_000 })
  const title = ((await card.locator('h2').first().textContent()) || '').trim()
  const modals = await page.locator('.ant-modal-wrap').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none').length)
  if (modals) throw new Error(`引导下面开着 ${modals} 个弹窗`)
  await card.getByRole('button', { name: '跳过' }).click()
  await until(async () => (await page.locator('[data-guide-tour]').count()) === 0, 5_000, '「跳过」后引导拿掉')
  const seen = JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).guideTourSeen
  if (seen !== true) throw new Error('引导放过了却没记下：guideTourSeen = ' + seen)
  await nav(page, '设置').click()
  await page.getByRole('banner').getByRole('heading', { name: '设置', exact: true }).waitFor({ timeout: 10_000 })
  return { title, seen }
}
function connectGithub(userData) {
  const p = join(userData, 'config.json')
  const cfg = JSON.parse(readFileSync(p, 'utf8'))
  cfg.github = { ...(cfg.github || {}), tokenEnc: 'plain:' + Buffer.from('ghp_check_avatar').toString('base64'), tokenSource: 'manual', login: LOGIN, scopes: ['repo'] }
  writeFileSync(p, JSON.stringify(cfg, null, 2))
}
/** 设置里账号卡片的头像：GitHub 慢（> 5 秒）或不给时只要求地址对、显示首字母 */
async function avatars(page) {
  await nav(page, '设置').click()
  const name = page.getByText(`已连接 @${LOGIN}`, { exact: true })
  await name.waitFor({ timeout: 15_000 })
  const card = page.locator('div').filter({ has: name }).filter({ has: page.getByRole('button', { name: '断开' }) }).last()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const state = (loc) => loc.count().then((n) => (n ? loc.first().evaluate((el) => ({ src: el.getAttribute('src'), loaded: el.complete && el.naturalWidth > 0, opacity: getComputedStyle(el).opacity })) : null))
  const end = Date.now() + 15_000
  let c = await state(card.locator('img'))
  while (Date.now() < end && !(c && c.loaded && c.opacity === '1')) {
    await sleep(300)
    c = await state(card.locator('img'))
  }
  const out = { card: c, cardText: ((await card.textContent()) || '').slice(0, 30) }
  if (!(c && c.loaded && c.opacity === '1')) {
    const t0 = Date.now()
    const status = await fetch(`https://github.com/${LOGIN}.png?size=80`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.status).catch(() => 0)
    if (status === 200 && Date.now() - t0 < 5000) throw new Error('头像不对：' + JSON.stringify(out))
    if (c && c.src !== `https://github.com/${LOGIN}.png?size=80`) throw new Error('头像地址不对：' + JSON.stringify(out))
    out.skipped = `GitHub 返回 ${status}，用了 ${Date.now() - t0} 毫秒`
  }
  return out
}
/** 打开作业：PDF 画出来没有；cjk.md 里「重点」加粗、multline 换成 MathJax、E=mc^2 还是 KaTeX；mm.md 的 Mermaid 画成图（blob: 的图片，有大小） */
async function probe(app, page) {
  await row(page, 'doc.pdf').click()
  let pdf = false
  const end = Date.now() + 12_000
  while (Date.now() < end && !(pdf = await pdfLoaded(app))) await sleep(300)
  await row(page, 'cjk.md').click()
  const ed = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await ed.waitFor({ timeout: 15_000 })
  await until(async () => ((await ed.textContent()) || '').includes('重点'), 10_000, 'cjk.md 打开')
  const end2 = Date.now() + 10_000
  while (Date.now() < end2 && !(await ed.evaluate((el) => !!el.querySelector('mjx-container svg')))) await sleep(300)
  const r = await ed.evaluate((el) => ({
    bold: [...el.querySelectorAll('[data-type="strong"] > strong')].map((s) => s.textContent),
    mathjax: el.querySelectorAll('mjx-container svg').length,
    katex: el.querySelectorAll('.katex').length,
    errors: el.querySelectorAll('.vditor-reset--error').length
  }))
  // Mermaid（#49）：安装包里 vditor 带的 mermaid.min.js 加载得到（热更新目录里也有），画成 blob: 的图片
  await row(page, 'mm.md').click()
  const mm = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await until(async () => ((await mm.textContent()) || '').includes('graph TD'), 10_000, 'mm.md 打开')
  const mermaid = await until(
    () =>
      mm.evaluate((el) => {
        const img = el.querySelector('.ss-mermaid[data-state="ok"] > img')
        return img && img.complete && img.naturalWidth > 0 ? { src: img.getAttribute('src').slice(0, 5), width: img.naturalWidth } : null
      }),
    20_000,
    'Mermaid 画成图'
  )
  return { ...r, pdf, mermaid }
}
/** 打开 name，光标放到含 find 的文字第 offset 个字前，按顺序打字 / 按键，⌘S，返回存下来的内容 */
async function editFile(page, fx, name, find, offset, steps) {
  await row(page, name).click()
  const ed = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await ed.waitFor({ timeout: 15_000 })
  await until(async () => ((await ed.textContent()) || '').includes(find), 10_000, `${name} 打开`)
  await sleep(500)
  await ed.evaluate(
    (el, [t, o]) => {
      el.focus()
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = n.textContent.indexOf(t)
        if (i < 0) continue
        const r = document.createRange()
        r.setStart(n, i + o)
        r.collapse(true)
        getSelection().removeAllRanges()
        getSelection().addRange(r)
        return
      }
      throw new Error('找不到 ' + t)
    },
    [find, offset]
  )
  for (const st of steps) {
    if (typeof st === 'string') await page.keyboard.type(st)
    else if (st.table) await page.getByRole('toolbar', { name: '表格' }).getByRole('button', { name: st.table, exact: true }).click()
    else await page.keyboard.press(st.key)
    await sleep(350)
  }
  await sleep(900)
  await page.keyboard.press('Meta+KeyS')
  await sleep(1200)
  return readFileSync(join(fx.myRepo, 'assignment-01', name), 'utf8')
}
async function typeRightOfFormula(page, fx) {
  await row(page, 'm39.md').click()
  const ed = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  const k = ed.locator('.vditor-ir__preview .katex').first()
  await k.waitFor({ timeout: 15_000 })
  await sleep(500)
  const b = await k.boundingBox()
  await page.mouse.click(b.x + b.width + 30, b.y + b.height / 2)
  await sleep(400)
  await page.keyboard.type('X')
  await sleep(1200)
  await page.keyboard.press('Meta+KeyS')
  await sleep(1200)
  return readFileSync(join(fx.myRepo, 'assignment-01', 'm39.md'), 'utf8')
}

;(async () => {
  const out = {}
  if (live) {
    const { latest, base } = await liveLatest()
    TARGET = versionOf(latest)
    out.liveBase = base
  } else {
    const dir = resolve(arg)
    TARGET = versionOf(JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')))
    // 线上现在的版本：下载到临时目录，先更新到它
    const prevDir = join(WORK, 'prev')
    mkdirSync(join(prevDir, 'bundles'), { recursive: true })
    const { latest, base: from } = await liveLatest()
    PREV = versionOf(latest)
    const bundlePath = JSON.parse(latest.manifest).bundle.path
    mkdirSync(dirname(join(prevDir, bundlePath)), { recursive: true })
    writeFileSync(join(prevDir, 'latest.json'), JSON.stringify(latest))
    writeFileSync(join(prevDir, bundlePath), Buffer.from(await (await fetch(from + bundlePath)).arrayBuffer()))
    if (PREV === TARGET) throw new Error(`线上已经是 ${TARGET} 了：本地实测要在发布之前跑`)
    root = prevDir
    out.nextRoot = dir
  }
  console.error(`[check] ${live ? '线上' : '本地'}：${live ? '' : `0.2.0 → ${PREV} → `}${TARGET}，临时目录 ${WORK}`)
  const up = live ? null : await updateServer()
  const userData = mkdtempSync(join(WORK, 'ud-'))
  const fxDir = mkdtempSync(join(WORK, 'fx-'))
  const fx = fixtures(fxDir)
  const fxEnv = { GIT_CONFIG_GLOBAL: fx.gitconfig, SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' }
  // live：默认地址（null，应用自己的默认）或者命令行给的地址
  const base = up ? up.base : liveBase
  const hotState = () => JSON.parse(readFileSync(join(userData, 'hot', 'state.json'), 'utf8'))
  const iso = (ms) => new Date(Date.now() + ms).toISOString()
  let a = null
  try {
    if (live) {
      await updateTo(userData, base, '0.2.0', TARGET, '安装包自带')
      out.path = `0.2.0 → ${TARGET}（线上${liveBase ? `，${liveBase}` : ''}）`
      a = await launch(userData, base, fxEnv)
      await addCourse(a, fx)
    } else {
      await updateTo(userData, base, '0.2.0', PREV, '安装包自带')
      a = await launch(userData, base, fxEnv)
      await nav(a.page, '设置').click()
      await a.page.getByText(`当前版本 ${PREV}（在线更新）`).waitFor({ timeout: 15_000 })
      await addCourse(a, fx)
      await a.app.close()
      a = null
      root = out.nextRoot
      delete out.nextRoot
      await updateTo(userData, base, PREV, TARGET, '在线更新')
      out.path = `0.2.0 → ${PREV} → ${TARGET}`
      a = await launch(userData, base, fxEnv)
    }
    await a.app.close()
    a = null
    // 更新上来的人第一次打开（上面几次启动都关着引导，config.json 里还没有 guideTourSeen）：这一次让引导放出来
    a = await launch(userData, base, { ...fxEnv, SPRINGSENSE_NO_TOUR: '' })
    out.tour = await tourCheck(a.page, userData)
    await a.app.close()
    a = null
    connectGithub(userData)
    writeFileSync(
      join(userData, 'manual-assignments.json'),
      JSON.stringify({ version: 1, items: [{ id: 'm-1', title: '读书笔记', note: '', courseId: null, schedule: { kind: 'once', deadline: iso(5 * 3600e3) }, since: iso(-3600e3), done: {}, createdAt: iso(-3600e3), updatedAt: iso(-3600e3) }] })
    )
    a = await launch(userData, base, fxEnv)
    const { page } = a
    await nav(page, '设置').click()
    await page.getByText(`当前版本 ${TARGET}（在线更新）`).waitFor({ timeout: 15_000 })
    out.running = TARGET
    for (let i = 0; i < 40; i++) {
      const st = hotState()
      if (st.active === TARGET && !st.booting) {
        out.state = st
        break
      }
      await sleep(250)
    }
    out.blurb = ((await aiSection(page).getByText(/^不用填 Key：/).textContent()) || '').slice(0, 30)
    if (!out.blurb.includes('@fable fan')) throw new Error('免费 AI 的说明不对：' + out.blurb)
    out.avatar = await avatars(page)
    out.extra = []
    for (let i = 0; i < 3; i++) out.extra.push({ status: extraLaunch(userData, base, fxEnv), state: hotState() })
    if (out.extra.some((e) => e.state.booting || e.state.bad.length || e.state.active !== TARGET)) throw new Error('多启动之后状态不对：' + JSON.stringify(out.extra))
    out.tray = await until(async () => {
      const t = await trayTitle(a.app)
      return t && t.title === '1' ? t : null
    }, 20_000, '菜单栏图标的数字')
    out.agent = agentCheck(userData)

    await openAssignment(page)
    out.probe = await probe(a.app, page)
    if (!(out.probe.pdf && out.probe.bold.includes('「重点」') && out.probe.mathjax >= 1 && out.probe.katex >= 1 && out.probe.errors === 0 && out.probe.mermaid.src === 'blob:'))
      throw new Error('PDF / 加粗 / 公式 / Mermaid 不对：' + JSON.stringify(out.probe))

    // 文件栏：拖进文件夹、⌘Z、⇧⌘Z；删除不确认、先放着、撤销放回来
    const at = (rel) => existsSync(join(fx.myRepo, 'assignment-01', rel))
    await row(page, 'notes').click()
    await dragRow(page, row(page, 'before.md'), row(page, 'notes'))
    await until(async () => at('notes/before.md') && !at('before.md'), 10_000, '拖进 notes')
    await focusTree(page)
    await page.keyboard.press('Meta+KeyZ')
    await until(async () => at('before.md') && !at('notes/before.md'), 10_000, '⌘Z 撤销移动')
    await focusTree(page)
    await page.keyboard.press('Meta+Shift+KeyZ')
    await until(async () => at('notes/before.md') && !at('before.md'), 10_000, '⇧⌘Z 重做移动')
    await focusTree(page)
    await page.keyboard.press('Meta+KeyZ')
    await until(async () => at('before.md') && !at('notes/before.md'), 10_000, '再撤销移动')
    await rowMenu(page, 'long.md', '删除（移到废纸篓）')
    await toastOf(page, '已移到废纸篓').first().waitFor({ timeout: 10_000 })
    await until(async () => !at('long.md'), 10_000, '删除')
    const heldAfterDelete = heldCount(userData)
    await toastOf(page, '已移到废纸篓').first().getByRole('button', { name: '撤销' }).click()
    await until(async () => at('long.md'), 10_000, '「撤销」放回来')
    out.treeOps = { heldAfterDelete, heldAtEnd: heldCount(userData) }
    if (!(heldAfterDelete > 0 && out.treeOps.heldAtEnd === 0)) throw new Error('文件操作不对：' + JSON.stringify(out.treeOps))

    // 编辑器：任务列表、⇧↵ 新行退格、行首 $$ ←、#39 公式右边
    out.editor = {
      tasks: await editFile(page, fx, 'tasks.md', 'task one', 8, ['Z']),
      brk: await editFile(page, fx, 'brk.md', 'para one', 8, [{ key: 'Shift+Enter' }, 'X', { key: 'Backspace' }, 'Y']),
      dollar: await editFile(page, fx, 'dol.md', 'aaa', 3, [{ key: 'Enter' }, '$$', { key: 'ArrowLeft' }, 'x']),
      m39: await typeRightOfFormula(page, fx),
      // 0.2.32：表格格子里打 |、光标在词中间按 ⌘B、代码块开头按退格
      table: await editFile(page, fx, 'tbl.md', 'x', 1, ['p|q']),
      word: await editFile(page, fx, 'word.md', 'two', 1, [{ key: 'Meta+KeyB' }]),
      code: await editFile(page, fx, 'code.md', 'def f', 0, [{ key: 'Backspace' }, 'X']),
      // 0.2.38（issue #45）：光标在表格里时上面有工具条，「下方插入行」后光标在新行的同一列
      tableTools: await editFile(page, fx, 'tbl.md', 'y', 1, [{ table: '下方插入行' }, 'z'])
    }
    const ok =
      out.editor.tasks === '- [ ] task oneZ\n- [x] task two\n' &&
      out.editor.brk === 'para one  \nY\n\nnext\n' &&
      out.editor.dollar.includes('$x$') &&
      !out.editor.dollar.includes('$$') &&
      out.editor.m39.includes('$$asdfasdf$$') &&
      /> X\n/.test(out.editor.m39) &&
      out.editor.table.includes('xp\\|q') &&
      out.editor.table.includes('y') &&
      out.editor.word.includes('one **two** three') &&
      out.editor.code.includes('```py') &&
      /\| *y *\|\n\| *\| *z *\|\n$/.test(out.editor.tableTools)
    if (!ok) throw new Error('编辑器不对：' + JSON.stringify(out.editor))

    // 源码 + 预览：切过去再切回来
    await row(page, 'cjk.md').click()
    const toolbar = page.getByRole('toolbar', { name: '格式' }).filter({ visible: true })
    await toolbar.getByRole('button', { name: '源码 + 预览', exact: true }).click()
    await page.locator('.cm-content').filter({ visible: true }).first().waitFor({ timeout: 10_000 })
    await page.getByRole('toolbar', { name: '格式' }).filter({ visible: true }).getByRole('button', { name: '即时渲染', exact: true }).click()
    out.sourceMode = true

    await nav(page, '设置').click()
    await page.getByRole('button', { name: '检查更新' }).click()
    await page.getByText('已是最新版本').waitFor({ timeout: 30_000 })
    out.upToDate = true
    hosts[`${TARGET}：检查更新`] = await updateUrls(a)
    out.updateHosts = hosts

    // 作业广场（0.2.33 起）：最后再开一次，GitHub 接口用真的（上面为了离线指到了 127.0.0.1:9）。读得到真的仓库
    //（这里的 Token 是假的：401 后不带 Token 再读），不是「还没开放」、不是读不了。只读，不发东西
    await a.app.close()
    a = await launch(userData, base, { ...fxEnv, SPRINGSENSE_GITHUB_API_BASE: 'https://api.github.com' })
    await nav(a.page, '作业广场').click()
    out.plaza = await until(async () => {
      const text = await a.page.locator('main').innerText().catch(() => '')
      if (/作业广场还没开放|作业广场读不出来|读不了作业广场|请求次数用完/.test(text)) throw new Error('作业广场读不到：' + text.replace(/\s+/g, ' ').slice(0, 120))
      const items = await a.page.getByRole('region', { name: '作业广场的作业' }).getByRole('article').count().catch(() => 0)
      return text.includes('作业广场上还没有作业') || items > 0 ? { items } : null
    }, 30_000, '作业广场')
    // 主题工坊（0.2.38 起；仓库 2026-11-10 建好）：用真的 GitHub 接口读得出来——有主题或「还没有主题」，不是读不出来、不是「还没开放」
    await nav(a.page, '外观壁纸').click()
    await a.page.getByRole('tab', { name: '主题工坊', exact: true }).click()
    out.workshop = await until(async () => {
      const text = await a.page.locator('main').innerText().catch(() => '')
      if (/主题工坊读不出来|请求次数用完/.test(text)) throw new Error('主题工坊读不到：' + text.replace(/\s+/g, ' ').slice(0, 160))
      if (text.includes('主题工坊还没开放')) throw new Error('主题工坊显示「还没开放」：仓库读不到（404）')
      const items = await a.page.getByRole('group', { name: '主题工坊的主题' }).getByRole('article').count().catch(() => 0)
      return text.includes('主题工坊里还没有主题') || items > 0 ? { items } : null
    }, 30_000, '主题工坊')

    // 液态玻璃（0.2.35 起，仿 macOS 26）：开一张网格壁纸、材质选液态，导航栏和顶栏要有按自己大小做的透镜滤镜（三层位移），模糊在透镜后面
    await a.app.close()
    const grid = join(WORK, 'grid.svg')
    writeFileSync(grid, '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><defs><pattern id="g" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#fff" stroke-width="3"/></pattern></defs><rect width="1600" height="1000" fill="#203050"/><rect width="1600" height="1000" fill="url(#g)"/></svg>')
    const wid = '123e4567-e89b-12d3-a456-426614174000'
    const liquid = { color: '#20232b', opacity: 55, blur: 6, border: 20, radius: 14, fidelity: 100, material: 'liquid' }
    writeFileSync(join(userData, 'wallpapers.json'), JSON.stringify({ version: 1, appearance: { enabled: true, activeId: wid, theme: 'light', glass: { global: liquid } }, items: [{ id: wid, name: 'grid', kind: 'image', entry: 'grid.svg', sourcePath: grid, addedAt: '2026-11-09T00:00:00Z', hidden: false, favorite: false, properties: [], values: {} }] }))
    // 自定义 CSS（0.2.36 起）：userData 里写好的要在启动时用上（没按住 ⌥）
    writeFileSync(join(userData, 'custom-theme.css'), ':root { --ss-primary: rgb(200, 30, 40) !important; }\n')
    writeFileSync(join(userData, 'custom-theme.json'), JSON.stringify({ enabled: true }))
    a = await launch(userData, base, fxEnv)
    out.liquid = await until(async () => {
      return a.page.evaluate(() => {
        const css = (s) => getComputedStyle(document.querySelector(s)).backdropFilter
        const header = css('[data-glass=header]'), rail = css('[data-glass=rail]')
        const id = (f) => (f.match(/url\("#(ss-lens-[^"]+)"\)/) || [])[1]
        const ok = (f) => !!id(f) && /\) blur\([\d.]+px\) saturate\(/.test(f) && document.querySelectorAll(`filter[id="${id(f)}"] feDisplacementMap`).length === 3
        return ok(header) && ok(rail) ? { header: id(header), rail: id(rail), liquid: document.documentElement.dataset.liquid } : null
      })
    }, 20_000, '液态玻璃的透镜')
    // 液态玻璃自动变色（0.2.36 起，issue #43）：网格壁纸是深色、应用是浅色 → 导航栏变成深色的样子，字变浅
    out.tone = await until(() => a.page.evaluate(() => {
      const rail = document.querySelector('[data-glass=rail]')
      const label = rail && rail.querySelector('button:not([aria-current]) span:last-child')
      if (!rail || rail.getAttribute('data-glass-tone') !== 'dark' || !label) return null
      const [r, g, b] = getComputedStyle(label).color.match(/[\d.]+/g).map(Number)
      return { tone: 'dark', labelLuma: Math.round(((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * 100) / 100 }
    }), 20_000, '液态玻璃自动变色')
    if (out.tone.labelLuma < 0.6) throw new Error('自动变色后字不够亮：' + JSON.stringify(out.tone))
    // 鼠标停在液态的导航栏上底色加深（0.2.37 起，#43 作者补充的）
    const railAlpha = () => a.page.locator('[data-glass=rail]').evaluate((n) => Number((getComputedStyle(n).backgroundColor.match(/([\d.]+)\)$/) || [])[1] || 1))
    const restAlpha = await railAlpha()
    const railBox = await a.page.locator('[data-glass=rail]').boundingBox()
    await a.page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height - 160)
    out.hover = await until(async () => {
      const v = await railAlpha()
      return v > restAlpha + 0.2 ? { rest: restAlpha, hover: v } : null
    }, 10_000, '导航栏悬停加深')
    out.customCss = await until(() => a.page.evaluate(() => {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--ss-primary').trim()
      return document.getElementById('ss-custom-css') && /200,\s*30,\s*40/.test(v) ? v : null
    }), 20_000, '自定义 CSS')
    // 内置主题（0.2.38 起，issue #46）：「Claude 风格」套用后强调色变成陶土橙，卡片显示「使用中」
    await nav(a.page, '外观壁纸').click()
    await a.page.getByRole('tab', { name: '自定义 CSS', exact: true }).click()
    const claude = a.page.getByRole('article', { name: '主题：Claude 风格' })
    await claude.getByRole('button', { name: '套用', exact: true }).click()
    out.builtinTheme = await until(() => a.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ss-primary').trim()).then((v) => (/d97757|217,\s*119,\s*87/i.test(v) ? v : null)), 10_000, '内置主题')
    await claude.getByText('使用中', { exact: true }).waitFor({ timeout: 10_000 })
  } catch (err) {
    out.error = String(err && err.message ? err.message.split('\n')[0] : err)
    if (a) await a.page.screenshot({ path: join(WORK, 'error.png') }).catch(() => {})
    out.screenshot = join(WORK, 'error.png')
  } finally {
    if (a) await a.app.close().catch(() => {})
    up?.server.close()
  }
  console.log(JSON.stringify(out, null, 2))
  const skipped = out.avatar?.skipped ? `（头像跳过：${out.avatar.skipped}）` : ''
  console.error(out.error ? `[check] 失败：${out.error}${out.screenshot ? `，截图 ${out.screenshot}` : ''}` : `[check] 全部通过：${out.path}${skipped}`)
  process.exit(out.error ? 1 : 0)
})()
