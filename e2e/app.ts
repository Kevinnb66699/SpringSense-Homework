import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

export interface LaunchedApp {
  app: ElectronApplication
  page: Page
  userData: string
}

/**
 * macOS 的「显示滚动条」默认是「根据鼠标或触控板自动」：连着鼠标时滚动条一直显示、占 15px，正文跟着窄 15px，排版测试（表格放不放得下）的结果就跟着变。
 * 测试时固定用只有触控板时的浮动滚动条（不占地方）。这是 macOS 认的命令行参数，只对这个进程有效，不改系统设置
 */
const OVERLAY_SCROLLBARS = ['-AppleShowScrollBars', 'WhenScrolling']

/** 用独立的临时数据目录启动构建好的应用（先 npm run build） */
export async function launchApp(opts: { userData?: string; env?: Record<string, string> } = {}): Promise<LaunchedApp> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'ssh-e2e-'))
  // E2E_EXECUTABLE 指向打包后的应用（如 release/mac-arm64/SpringSense Homework.app/Contents/MacOS/SpringSense Homework）时测试安装包
  const executablePath = process.env.E2E_EXECUTABLE
  const app = await electron.launch({
    // E2E_MAIN 指向另一份构建产物的 main/index.js（并行开发时各自 build 到自己的 outDir）
    ...(executablePath
      ? { executablePath, args: OVERLAY_SCROLLBARS }
      : { args: [process.env.E2E_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js'), ...OVERLAY_SCROLLBARS] }),
    env: {
      ...process.env,
      SPRINGSENSE_USER_DATA: userData,
      SPRINGSENSE_PLAIN_SECRETS: '1',
      // 「笔记」页默认的文件夹：不碰你自己的 ~/SpringSense 笔记
      SPRINGSENSE_NOTES_DIR: join(userData, 'notes'),
      // 打包版默认会检查热更新：测试时关掉（热更新测试自己指定本地更新服务）
      SPRINGSENSE_UPDATE_URL: 'off',
      // 没填 AI Key 时不用线上的免费转发（要测它的用例自己指定本地桩）
      SPRINGSENSE_AI_RELAY_URL: 'off',
      // 测试时不弹出窗口；要看着它跑就设 E2E_SHOW=1
      ...(process.env.E2E_SHOW ? {} : { SPRINGSENSE_HIDE_WINDOW: '1' }),
      // 截止提醒不弹真的系统通知，记在主进程里（见 notifications()）
      SPRINGSENSE_FAKE_NOTIFICATIONS: '1',
      // 第一次打开时的引导不自动放（会盖住别的测试要点的按钮）；测引导的用例传 SPRINGSENSE_NO_TOUR: '' 打开
      SPRINGSENSE_NO_TOUR: '1',
      // 不查启动时按没按住 ⌥（跑测试时正好按着 ⌥ 打字，自定义 CSS 就不加载了）；测这个的用例传 SPRINGSENSE_SAFE_CSS: '1'
      SPRINGSENSE_SAFE_CSS: '0',
      // 设置页「AI 工具接入」：不读你自己的 ~/.cursor、~/.codex、~/.claude.json，不跑登录 shell、不找真的 claude（agent.spec.ts 自己指定假的）
      SPRINGSENSE_AGENT_HOME: join(userData, 'agent-home'),
      SPRINGSENSE_AGENT_LOGIN_PATH: '/usr/bin:/bin',
      SPRINGSENSE_AGENT_CLAUDE: 'none',
      ...opts.env
    } as Record<string, string>
  })
  // 窗口隐藏时，关闭前的询问照样作为系统对话框弹到屏幕上（测试中途失败、打了字没保存就关闭时）：「有未保存的修改」一律「不保存」，
  // 「终端里还有程序在运行」一律「结束并退出」
  if (!process.env.E2E_SHOW)
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox.bind(dialog)
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as { message?: string } | undefined
        if (opts?.message === '有未保存的修改') return { response: 1, checkboxChecked: false }
        if (opts?.message === '终端里还有程序在运行') return { response: 0, checkboxChecked: false }
        return (show as (...a: unknown[]) => Promise<unknown>)(...args)
      }) as typeof dialog.showMessageBox
    })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page, userData }
}

export interface FakeNotification {
  title: string
  body: string
  /** 截止提醒：点了打开的作业 */
  open: { courseId: string; dir: string } | null
  /** 备忘提醒：点了定位到的备忘 */
  openMemo: string | null
}

/** 到现在为止发出的系统通知（SPRINGSENSE_FAKE_NOTIFICATIONS：主进程只记录、不弹出） */
export function notifications(app: ElectronApplication): Promise<FakeNotification[]> {
  return app.evaluate(() => {
    const list = (globalThis as unknown as { __ssNotifications?: FakeNotification[] }).__ssNotifications ?? []
    return list.map(({ title, body, open, openMemo }) => ({ title, body, open, openMemo }))
  })
}

/** 模拟点第 i 条通知 */
export function clickNotification(app: ElectronApplication, i: number): Promise<void> {
  return app.evaluate((_electron, index) => {
    const list = (globalThis as unknown as { __ssNotifications: { click(): void }[] }).__ssNotifications
    list[index].click()
  }, i)
}

/** 马上检查一次截止提醒和备忘提醒（等它检查完） */
export function checkReminders(app: ElectronApplication): Promise<void> {
  return app.evaluate(() => (globalThis as unknown as { __ssReminderCheck: () => Promise<void> }).__ssReminderCheck())
}

/**
 * Chromium 的 PDF 阅读器真的装进了文档（#31）：阅读器（chrome-extension://…/index.html）里装文档的子 frame 到了 PDF 的地址（prefix 开头）。
 * 被拦下时这个 frame 的地址一直是空的，只看得到工具栏（光看 iframe 在不在、截图都看不出来）
 */
export function pdfLoaded(app: ElectronApplication, prefix: string): Promise<boolean> {
  return app.evaluate(
    ({ BrowserWindow }, p) =>
      BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.some(
        (f) => !!f.parent?.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/') && f.url.startsWith(p)
      ),
    prefix
  )
}

/** 左侧导航栏的按钮（作业看板 / 作业广场 / 备忘录 / 笔记 / 课程管理 / 设置） */
export function nav(page: Page, name: '作业看板' | '作业广场' | '备忘录' | '笔记' | '课程管理' | '设置'): ReturnType<Page['locator']> {
  return page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true })
}

/** 添加课程弹窗：粘贴作业库链接 → 填课程库（非 fork 时）→ 开始下载 → 等到"已添加"。expectNotFork 为正则时等这句识别结果出现 */
export async function addCourseViaUi(page: Page, originUrl: string, upstreamUrl: string | null, expectNotFork: boolean | RegExp = true): Promise<void> {
  await nav(page, '课程管理').click()
  await page.getByRole('button', { name: '添加课程' }).first().click()
  await page.getByLabel('粘贴你的作业库链接').fill(originUrl)
  await page.getByRole('button', { name: /^下一步/ }).click()
  if (expectNotFork) await page.getByText(expectNotFork === true ? /不是 fork|手动填写课程库/ : expectNotFork).first().waitFor()
  if (upstreamUrl) await page.getByLabel('课程库链接').fill(upstreamUrl)
  await page.getByRole('button', { name: '开始下载' }).click()
  await page.getByText(/已添加，发现 \d+ 个作业/).waitFor({ timeout: 120_000 })
  await page.getByRole('button', { name: '完成' }).click()
}
