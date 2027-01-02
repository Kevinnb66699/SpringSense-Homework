// 作业终端（core/terminal.ts）：macOS 自带的 script 给 shell 一个真正的伪终端。用 zsh -f（不读用户的配置文件），只在 macOS 上跑
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEvent } from '../src/shared/types'
import { createTerminalManager, type TerminalManager } from '../src/main/core/terminal'
import { makeTempDir, removeDir } from './helpers/fixtures'

const mac = process.platform === 'darwin'
let root = ''
let events: AppEvent[] = []
let terms: TerminalManager

const outputOf = (id: string): string =>
  events.flatMap((e) => (e.type === 'terminal-output' && e.id === id ? [e.data] : [])).join('')

async function waitFor<T>(get: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 8000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await get()
    if (v) return v
    if (Date.now() > end) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 50))
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

beforeEach(() => {
  root = makeTempDir('terminal-')
  events = []
  terms = createTerminalManager({ emit: (e) => events.push(e), shell: { path: '/bin/zsh', args: ['-f', '-i'] } })
})
afterEach(() => {
  terms.closeAll()
  removeDir(root)
})

describe.runIf(mac)('作业终端', () => {
  it('在作业文件夹里打开一个真正的终端：输入输出、中文、设备名的标记不显示、改大小、Ctrl+C', async () => {
    const cwd = join(root, '作业 1')
    mkdirSync(cwd)
    const t = terms.open('c/作业 1', cwd, { cols: 90, rows: 20 })
    expect(t).toMatchObject({ key: 'c/作业 1', cwd, shell: 'zsh', exited: null })
    await waitFor(() => outputOf(t.id).includes('%'))
    // 等的标记在命令里用 "" 拆开：回显出来的命令里没有，只有真的输出里有
    terms.write(t.id, 'pwd; echo 你""好; test -t 1 && echo IS_""TTY; stty size\n')
    await waitFor(() => outputOf(t.id).includes('20 90'))
    const out = outputOf(t.id)
    expect(out).toContain(cwd)
    expect(out).toContain('你好')
    expect(out).toContain('IS_TTY')
    expect(out).not.toMatch(/__SS_|\/dev\/ttys/)

    terms.resize(t.id, 120, 33)
    await new Promise((r) => setTimeout(r, 300))
    terms.write(t.id, 'stty size\n')
    await waitFor(() => outputOf(t.id).includes('33 120'))

    terms.write(t.id, 'sleep 30; echo NOT_""INTERRUPTED\n')
    await waitFor(async () => (await terms.busy()).includes('sleep'))
    expect(await terms.busy()).toEqual(['sleep'])
    terms.write(t.id, '\x03')
    terms.write(t.id, 'echo BA""CK\n')
    await waitFor(() => outputOf(t.id).includes('BACK\r\n'))
    expect(outputOf(t.id)).not.toContain('NOT_INTERRUPTED')
    await waitFor(async () => (await terms.busy()).length === 0)
  })

  it('同一个作业再打开是同一个终端，带着之前的输出；序号对得上', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    terms.write(t.id, 'echo FI""RST\n')
    await waitFor(() => outputOf(t.id).includes('FIRST\r\n'))
    const again = terms.open('c/a', root, { cols: 100, rows: 30 })
    expect(again.id).toBe(t.id)
    expect(again.output).toBe(outputOf(t.id))
    const last = events.filter((e) => e.type === 'terminal-output' && e.id === t.id).at(-1)
    expect(again.seq).toBe(last?.type === 'terminal-output' ? last.seq : -1)
    // 别的作业是另一个终端
    expect(terms.open('c/b', root, { cols: 80, rows: 24 }).id).not.toBe(t.id)
    expect(terms.live()).toBe(2)
  })

  it('shell 退出时报告退出码，再打开是新的终端；结束终端时整组进程都结束', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    terms.write(t.id, 'exit 3\n')
    const exit = await waitFor(() => events.find((e) => e.type === 'terminal-exit' && e.id === t.id))
    expect(exit).toMatchObject({ code: 3 })
    expect(terms.live()).toBe(0)
    const next = terms.open('c/a', root, { cols: 80, rows: 24 })
    expect(next.id).not.toBe(t.id)

    // 结束：里面在跑的程序也结束
    terms.write(next.id, 'sleep 60 & echo PID=$!\n')
    const pid = Number((await waitFor(() => /PID=(\d+)/.exec(outputOf(next.id))))[1])
    expect(alive(pid)).toBe(true)
    // 等 zsh 把后台任务登记好、回到提示符：刚打出 PID 的几毫秒里终端就没了的话，zsh 来不及结束它
    await waitFor(async () => (await terms.busy()).includes('sleep'))
    terms.close(next.id)
    await waitFor(() => !alive(pid))
    expect(terms.live()).toBe(0)
  })

  it('已经结束、被回收的终端不再发信号（进程号可能给了别的程序）', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    terms.write(t.id, 'exit 0\n')
    await waitFor(() => events.find((e) => e.type === 'terminal-exit' && e.id === t.id))
    await new Promise((r) => setTimeout(r, 300))
    const spy = vi.spyOn(process, 'kill')
    try {
      terms.closeAll()
      terms.close(t.id)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('shell 的环境里没有应用自己的变量（安装包的 NODE_PATH、启动用的 SS_*）', async () => {
    const prev = process.env.NODE_PATH
    process.env.NODE_PATH = ['/Applications/X.app/Contents/Resources/app.asar/node_modules', '/my/own/node_modules'].join(':')
    try {
      const t = terms.open('c/a', root, { cols: 80, rows: 24 })
      terms.write(t.id, 'echo "NP=$NODE_PATH"; echo "SS=$(env | grep -c ^SS_)"\n')
      await waitFor(() => /\nSS=\d/.test(outputOf(t.id)))
      expect(outputOf(t.id)).toMatch(/\nNP=\/my\/own\/node_modules\r?\n/)
      expect(outputOf(t.id)).toMatch(/\nSS=0/)
    } finally {
      if (prev === undefined) delete process.env.NODE_PATH
      else process.env.NODE_PATH = prev
    }
  })

  it('后台任务（&）和 Ctrl+Z 暂停的程序也算在运行（退出前要问）', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    await waitFor(() => outputOf(t.id).includes('%'))
    terms.write(t.id, 'sleep 41 &\n')
    await waitFor(async () => (await terms.busy()).includes('sleep'))
    terms.write(t.id, 'kill %1\n')
    await waitFor(async () => (await terms.busy()).length === 0)
    terms.write(t.id, 'sleep 42\n')
    await waitFor(async () => (await terms.busy()).includes('sleep'))
    terms.write(t.id, '\x1a')
    await waitFor(() => /suspended/.test(outputOf(t.id)))
    expect(await terms.busy()).toEqual(['sleep'])
  })

  it('留着的输出超过上限时从转义序列的开头开始（没有换行的彩色输出）', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    terms.write(t.id, `awk 'BEGIN { for (i = 0; i < 50000; i++) printf "\\033[31mab\\033[0m"; print "END_" "OF_IT" }'\n`)
    await waitFor(() => outputOf(t.id).includes('END_OF_IT'), 20_000)
    const again = terms.open('c/a', root, { cols: 80, rows: 24 })
    expect(again.output.length).toBeLessThanOrEqual(400_000)
    expect(again.output.length).toBeGreaterThan(390_000)
    expect(again.output[0]).toBe('\x1b')
  })

  it('丢掉的输出里设过的终端模式（全屏程序的备用屏幕、隐藏光标）重新打开时补在前面；改回默认后不再补', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    await waitFor(() => outputOf(t.id).includes('%'))
    // 超过上限的输出（一行 50 个数字），最后打出 mark（命令里拆开写）
    const flood = (mark: string): string => `awk 'BEGIN { for (i = 0; i < 9000; i++) printf "%050d\\n", i; print "${mark.slice(0, 3)}" "${mark.slice(3)}" }'`
    // 像 top：进备用屏幕、藏起光标，之后一直输出
    terms.write(t.id, `printf '\\033[?1049h\\033[?25l'; ${flood('TUI_ON')}\n`)
    await waitFor(() => outputOf(t.id).includes('TUI_ON'), 20_000)
    expect(terms.open('c/a', root, { cols: 80, rows: 24 }).output).toMatch(/^\x1b\[\?1049h\x1b\[\?25l\d{50}\r\n/)
    // 全屏程序退出了（改回默认），之后的输出又超过上限：不用补
    terms.write(t.id, `printf '\\033[?25h\\033[?1049l'; ${flood('TUI_OFF')}\n`)
    await waitFor(() => outputOf(t.id).includes('TUI_OFF'), 20_000)
    expect(terms.open('c/a', root, { cols: 80, rows: 24 }).output).toMatch(/^\d{50}\r\n/)
  })

  it('流量控制：界面没确认画出来的输出太多时先不读，确认（或界面不再显示）后接着读', async () => {
    const t = terms.open('c/a', root, { cols: 80, rows: 24 })
    terms.write(t.id, 'yes 0123456789 | head -c 3000000; echo; echo FLOOD_""DONE\n')
    const total = (): number => outputOf(t.id).length
    // 没有确认：停在 1M 左右
    await new Promise((r) => setTimeout(r, 1500))
    const stuck = total()
    expect(stuck).toBeGreaterThan(900_000)
    expect(stuck).toBeLessThan(1_300_000)
    await new Promise((r) => setTimeout(r, 500))
    expect(total()).toBe(stuck)
    // 确认画出来了：接着读
    terms.ack(t.id, stuck)
    await waitFor(() => total() > stuck + 500_000)
    // 界面不再显示（收起面板）：不再等确认，读完
    terms.detach(t.id)
    await waitFor(() => outputOf(t.id).includes('FLOOD_DONE'), 20_000)
  })

  it('作业文件夹不存在时说明原因', () => {
    expect(() => terms.open('c/x', join(root, 'nope'), { cols: 80, rows: 24 })).toThrow('找不到作业文件夹')
  })
})
