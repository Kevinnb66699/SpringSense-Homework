// 作业工作区里的终端（离线，只在 macOS 上）：顶栏「终端」打开编辑区下面的面板，从作业文件夹开始；输入输出、中文、Ctrl+C；
// 拖高面板后终端的行数跟着变；离开作业页面再回来，终端还在、之前的输出还在；收起后 ⌃` 再打开；结束后重新打开；
// 退出应用时里面在跑的程序被结束（测试里「终端里还有程序在运行」的询问由 launchApp 自动回答「结束并退出」）。
// 用 zsh -f（不读用户的 .zshrc），提示符是默认的「主机名%」。
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../tests/helpers/fixtures'
import { launchApp } from './app'

test.skip(process.platform !== 'darwin', '终端只支持 macOS')

const screen = (page: Page): Promise<string> => page.locator('section[aria-label="终端"] .xterm-rows').innerText()
/** 关闭 / 退出前的询问：按 message 给答案，并记下问过什么（launchApp 的默认回答换成这个） */
async function answerPrompts(app: ElectronApplication, answers: Record<string, number>): Promise<void> {
  await app.evaluate(({ dialog }, answers) => {
    const g = globalThis as { __ssPrompts?: string[] }
    g.__ssPrompts ??= []
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = (args.length > 1 ? args[1] : args[0]) as { message: string }
      g.__ssPrompts!.push(opts.message)
      return { response: answers[opts.message] ?? 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  }, answers)
}
const prompts = (app: ElectronApplication): Promise<string[]> => app.evaluate(() => (globalThis as { __ssPrompts?: string[] }).__ssPrompts ?? [])

async function setup(name: string, files: Record<string, string> = {}) {
  const root = makeTempDir(name)
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root)
  const course = await cloneFixtureCourse(ctx, fixture)
  writeLocal(course, files)
  const launched = await launchApp({
    userData: ctx.paths.userData,
    env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_TERMINAL_SHELL: '/bin/zsh -f -i' }
  })
  const panel = launched.page.locator('section[aria-label="终端"]')
  const type = async (text: string): Promise<void> => {
    await panel.locator('.xterm').click()
    await launched.page.keyboard.type(text)
    await launched.page.keyboard.press('Enter')
  }
  await launched.page.getByText('assignment-01').first().click()
  await launched.page.getByRole('button', { name: '终端', exact: true }).click()
  await expect.poll(() => screen(launched.page)).toContain('%')
  return { ...launched, root, course, panel, type }
}

/** 有没有命令行正好是 command 的进程（不能只搜子串：启动测试的命令行里也可能有这几个字） */
const running = (command: string): boolean => {
  try {
    execFileSync('pgrep', ['-f', `^${command}$`])
    return true
  } catch {
    return false
  }
}

test('终端：在作业文件夹里打开，离开页面后还在，结束后能重新打开，退出应用时一起结束', async () => {
  const root = makeTempDir('terminal-e2e-')
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root)
  const course = await cloneFixtureCourse(ctx, fixture)
  const { app, page } = await launchApp({
    userData: ctx.paths.userData,
    env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_TERMINAL_SHELL: '/bin/zsh -f -i' }
  })
  const panel = page.locator('section[aria-label="终端"]')
  const type = async (text: string): Promise<void> => {
    await panel.locator('.xterm').click()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
  try {
    await page.getByText('assignment-01').first().click()
    const toggle = page.getByRole('button', { name: '终端', exact: true })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(panel).toBeVisible()
    await expect(panel.getByText(/zsh · /)).toBeVisible()
    await expect.poll(() => screen(page)).toContain('%')

    // 从作业文件夹开始；中文；是真正的终端
    await type('pwd; echo 你好; test -t 1 && echo IS_TTY')
    // 输出单独一行（敲进去的命令里也有这些字）
    await expect.poll(() => screen(page)).toMatch(/\nIS_TTY/)
    const text = await screen(page)
    expect(text.replace(/\s+/g, '')).toContain(`${course.localPath}/assignment-01`.replace(/\s+/g, ''))
    expect(text).toMatch(/\n你好/)
    expect(text).not.toMatch(/__SS_|\/dev\/ttys/)
    await page.screenshot({ path: 'test-results/terminal-open.png' })

    // Ctrl+C 中断前台程序
    await type('sleep 30; echo NOT_INTERRUPTED')
    await page.waitForTimeout(400)
    await page.keyboard.press('Control+C')
    await type('echo BACK')
    await expect.poll(() => screen(page)).toMatch(/\nBACK/)
    expect(await screen(page)).not.toMatch(/\nNOT_INTERRUPTED/)

    // 拖高面板（方向键）：终端的行数跟着变
    // clear 之后 stty size 的输出在第一行
    const SIZE = /(?:^|\n)(\d+) \d+\s/
    await type('clear; stty size')
    await expect.poll(() => screen(page)).toMatch(SIZE)
    const rows1 = Number(SIZE.exec(await screen(page))![1])
    const handle = page.getByRole('separator', { name: '拖动调整终端高度' })
    await handle.focus()
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp')
    await page.waitForTimeout(400)
    await type('clear; stty size')
    await expect.poll(async () => Number(SIZE.exec(await screen(page))?.[1] ?? rows1)).toBeGreaterThan(rows1)

    // 离开作业页面再回来：面板还开着，之前的输出还在（终端在后台继续跑）
    await type('echo 后台还在')
    await expect.poll(() => screen(page)).toMatch(/\n后台还在/)
    await page.getByRole('button', { name: '返回看板' }).click()
    await page.getByText('assignment-01').first().click()
    await expect(panel).toBeVisible()
    await expect.poll(() => screen(page)).toContain('后台还在')

    // 收起后 ⌃` 再打开：还是同一个终端
    await panel.getByRole('button', { name: '收起终端（⌘J，在后台继续运行）' }).click()
    await expect(panel).toHaveCount(0)
    await page.keyboard.press('Control+Backquote')
    await expect(panel).toBeVisible()
    await expect.poll(() => screen(page)).toContain('后台还在')

    // 结束后重新打开：新的终端
    await panel.getByRole('button', { name: '结束终端（里面在跑的程序也会结束）' }).click()
    await expect(panel.getByText('已结束', { exact: true })).toBeVisible()
    await expect.poll(() => screen(page)).toContain('[终端已结束]')
    await panel.getByRole('button', { name: '重新打开终端' }).click()
    await expect(panel.getByText('已结束', { exact: true })).toHaveCount(0)
    await expect.poll(() => screen(page)).not.toContain('后台还在')
    await expect.poll(() => screen(page)).toContain('%')
    // 不用先点终端，直接打字（焦点不能留在变成「结束终端」的按钮上：空格会把刚开的终端结束掉）
    await page.keyboard.type("echo NEW_''SESSION")
    await page.keyboard.press('Enter')
    await expect.poll(() => screen(page)).toMatch(/\nNEW_SESSION/)
    await expect(panel.getByText('已结束', { exact: true })).toHaveCount(0)

    // 退出应用：里面在跑的程序一起结束
    await type('sleep 101')
    await expect.poll(() => running('sleep 101')).toBe(true)
  } finally {
    await app.close()
  }
  await expect.poll(() => running('sleep 101')).toBe(false)
  removeDir(root)
})

test('重新打开面板时，旧输出里的终端查询不会再被回答、当成输入发给现在的程序', async () => {
  const { app, page, panel, type, root } = await setup('terminal-replay-')
  try {
    // 问光标位置（vim、IPython 等都会问）：先关回显再问，这次的回答被 cat 读走、不显示；之后前台是 cat -v，收到什么都会显示出来（ESC 显示成 ^[）
    // （不能用 read -s：回答可能在 read 关回显之前就到了，被终端回显出来）
    await type(`s=$(stty -g); stty -echo -icanon min 0 time 10; printf '\\033[6n'; cat >/dev/null; stty "$s"; echo READ''_DONE; cat -v`)
    await expect.poll(() => screen(page)).toMatch(/\nREAD_DONE/)
    await page.waitForTimeout(300)
    expect(await screen(page)).not.toMatch(/\^\[\[/)
    // 收起再打开：重新显示旧输出时不能再回答一次（回答会被 cat -v 显示成 ^[[行;列R）
    await panel.getByRole('button', { name: '收起终端（⌘J，在后台继续运行）' }).click()
    await page.getByRole('button', { name: '终端', exact: true }).click()
    await expect.poll(() => screen(page)).toMatch(/\nREAD_DONE/)
    await page.waitForTimeout(800)
    expect(await screen(page)).not.toMatch(/\^\[\[\d+;\d+R/)
    await page.keyboard.press('Control+C')
    await type('echo CLEAN')
    await expect.poll(() => screen(page)).toMatch(/\nCLEAN/)
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('打开到一半就收起面板：在跑的程序不会因为等界面确认画出来而停住', async () => {
  const { page, app, panel, type, root } = await setup('terminal-stale-open-')
  const done = join(root, 'flood-done')
  try {
    // 过一会儿输出 3M 字（超过流量控制的上限），输出完留下一个文件
    await type(`sleep 2; head -c 3000000 /dev/zero | tr '\\0' x; echo; touch '${done}'`)
    await panel.getByRole('button', { name: '收起终端（⌘J，在后台继续运行）' }).click()
    await expect(panel).toHaveCount(0)
    // 不放收起的动画：再按一次 ⌃` 时面板马上拿掉（不然动画放完时打开的回复多半已经到了，测不到这种情况）
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // ⌃` 打开，面板一挂上（打开的请求已经发出去、回复还不可能到）就再按一次 ⌃` 收起
    await page.evaluate(() => {
      const press = (): void => void window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backquote', key: '`', ctrlKey: true, bubbles: true, cancelable: true }))
      const watch = new MutationObserver(() => {
        if (!document.querySelector('section[aria-label="终端"]')) return
        watch.disconnect()
        press()
      })
      watch.observe(document.body, { childList: true, subtree: true })
      press()
    })
    await expect(panel).toHaveCount(0)
    await expect.poll(() => existsSync(done), { timeout: 20_000 }).toBe(true)
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('打开终端的请求还没回来时就打字：接上后照样发给 shell', async () => {
  const { app, page, panel, root } = await setup('terminal-typeahead-')
  try {
    await panel.getByRole('button', { name: '收起终端（⌘J，在后台继续运行）' }).click()
    await expect(panel).toHaveCount(0)
    // 主进程晚 1 秒才回复打开终端（换掉 Electron 内部的 invoke 处理表里的 'api'）
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
      const api = handlers.get('api')!
      handlers.set('api', async (e: unknown, channel: unknown, ...args: unknown[]) => {
        if (channel === 'terminal.open') await new Promise((r) => setTimeout(r, 1000))
        return api(e, channel, ...args)
      })
    })
    await page.getByRole('button', { name: '终端', exact: true }).click()
    await panel.locator('.xterm').click()
    await page.keyboard.type("echo AHEAD''_TYPED")
    await page.keyboard.press('Enter')
    await expect.poll(() => screen(page)).toMatch(/\nAHEAD_TYPED/)
  } finally {
    await app.close()
    removeDir(root)
  }
})

test('「有未保存的修改」开着时又要退出：选「不保存」后接着退出', async () => {
  const { app, page, type, root } = await setup('terminal-late-quit-', { 'assignment-01/answer.md': '一段文字\n' })
  try {
    await type('echo READY')
    await expect.poll(() => screen(page)).toMatch(/\nREADY/)
    await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
    await page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first().getByText('一段文字').click()
    await page.keyboard.type('没保存')
    await expect(page.getByText(/未保存/).first()).toBeVisible()
    // 「有未保存的修改」先不回答：等要退出之后再回答「不保存」
    await app.evaluate(({ dialog }) => {
      const g = globalThis as { __ssPrompts?: string[]; __ssAnswer?: (response: number) => void }
      g.__ssPrompts = []
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as { message: string }
        g.__ssPrompts!.push(opts.message)
        if (opts.message !== '有未保存的修改') return { response: 0, checkboxChecked: false }
        return new Promise((r) => (g.__ssAnswer = (response) => r({ response, checkboxChecked: false })))
      }) as typeof dialog.showMessageBox
    })
    // 关窗口时问未保存；问着的时候 ⌘Q
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(() => prompts(app)).toEqual(['有未保存的修改'])
    await app.evaluate(({ app: a }) => a.quit())
    const closed = new Promise<void>((r) => app.once('close', () => r()))
    void app.evaluate(() => (globalThis as { __ssAnswer?: (response: number) => void }).__ssAnswer!(1)).catch(() => {})
    await Promise.race([closed, new Promise((_, no) => setTimeout(() => no(new Error('选了不保存之后没有退出')), 10_000))])
  } finally {
    // 中途失败时：回答还在等的询问，之后的询问照常回答，不然下面的关闭会卡住
    await app.evaluate(() => (globalThis as { __ssAnswer?: (response: number) => void }).__ssAnswer?.(1)).catch(() => {})
    await answerPrompts(app, { 有未保存的修改: 1, 终端里还有程序在运行: 0 }).catch(() => {})
    await app.close().catch(() => {})
    removeDir(root)
  }
})

test('关了窗口（macOS 上应用还在、终端还在跑）再退出：先问；取消就接着跑，确认后一起结束', async () => {
  const { app, type, root } = await setup('terminal-nowin-')
  try {
    await type('sleep 102')
    await expect.poll(() => running('sleep 102')).toBe(true)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0)
    expect(running('sleep 102')).toBe(true)
    // 取消
    await answerPrompts(app, { 终端里还有程序在运行: 1 })
    await app.evaluate(({ app: a }) => a.quit())
    await expect.poll(() => prompts(app)).toEqual(['终端里还有程序在运行'])
    // 窗口已经关了，不能用 page.waitForTimeout
    await new Promise((r) => setTimeout(r, 500))
    expect(running('sleep 102')).toBe(true)
    // 确认
    await answerPrompts(app, { 终端里还有程序在运行: 0 })
    const closed = new Promise<void>((r) => app.once('close', () => r()))
    // 应用在这次调用里就退出了：不等它返回
    void app.evaluate(({ app: a }) => a.quit()).catch(() => {})
    await closed
    await expect.poll(() => running('sleep 102')).toBe(false)
  } finally {
    // 中途失败时：退出询问改回「结束并退出」，不然下面的关闭会被自己的「取消」拦住
    await answerPrompts(app, { 终端里还有程序在运行: 0 }).catch(() => {})
    await app.close().catch(() => {})
    removeDir(root)
  }
})

test('终端开着、编辑器里有没保存的修改：第一次退出就会问未保存，然后退出', async () => {
  const { app, page, type, root } = await setup('terminal-unsaved-', { 'assignment-01/answer.md': '一段文字\n' })
  try {
    await type('echo READY')
    await expect.poll(() => screen(page)).toMatch(/\nREADY/)
    await page.getByRole('tree').getByText('answer.md', { exact: true }).click()
    await page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first().getByText('一段文字').click()
    await page.keyboard.type('没保存')
    await expect(page.getByText(/未保存/).first()).toBeVisible()
    await answerPrompts(app, { 有未保存的修改: 1 })
    const closed = new Promise<void>((r) => app.once('close', () => r()))
    void app.evaluate(({ app: a }) => a.quit()).catch(() => {})
    await Promise.race([closed, new Promise((_, no) => setTimeout(() => no(new Error('第一次退出没有退出')), 10_000))])
  } finally {
    await app.close().catch(() => {})
    removeDir(root)
  }
})
