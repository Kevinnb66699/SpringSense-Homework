import { useCallback, useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { AppEvent } from '@shared/types'
import { api, onAppEvent } from '../lib/api'
import { useDarkMode } from './useDarkMode'

export type TerminalStatus = 'starting' | 'running' | 'exited' | 'error'

export interface TerminalController {
  /** 挂 xterm 的元素（ref 回调）：挂上时接上这个作业的终端（没有就新开），拿掉时只拆界面，终端在后台继续跑 */
  attach(el: HTMLDivElement | null): void
  status: TerminalStatus
  /** status 为 exited 时的退出码（null：被结束） */
  exitCode: number | null
  error: string | null
  cwd: string | null
  shell: string | null
  /** 已经结束了：在作业文件夹里重新开一个 */
  restart(): void
  /** 结束这个终端（连同里面在跑的程序） */
  kill(): void
  focus(): void
}

/** 终端只支持 macOS（用系统自带的 script 做伪终端） */
export const terminalSupported = (): boolean => /Mac/i.test(navigator.platform)

/** 颜色跟着应用的浅色 / 深色：背景、文字、光标、选中用主题色；ANSI 颜色浅色下用深一点的（默认的黄、白在白底上看不清） */
function themeOf(dark: boolean): ITheme {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string): string => css.getPropertyValue(name).trim() || fallback
  const base: ITheme = {
    background: v('--ss-surface', dark ? '#24231F' : '#FFFFFF'),
    foreground: v('--ss-text', dark ? '#ECE8E1' : '#1D2129'),
    cursor: v('--ss-primary', dark ? '#93a9f5' : '#3355C8'),
    cursorAccent: v('--ss-surface', dark ? '#24231F' : '#FFFFFF'),
    selectionBackground: dark ? 'rgba(147, 169, 245, 0.35)' : 'rgba(51, 85, 200, 0.22)'
  }
  return dark
    ? {
        ...base,
        black: '#3b3a36', red: '#f1707b', green: '#7ccf8a', yellow: '#e6c46a', blue: '#7aa2f7', magenta: '#d39ae6', cyan: '#6cc7d6', white: '#d8d4cc',
        brightBlack: '#77736b', brightRed: '#ff8c95', brightGreen: '#97e0a4', brightYellow: '#f2d68a', brightBlue: '#9db8ff', brightMagenta: '#e3b4f2', brightCyan: '#8ad8e4', brightWhite: '#f4f1ea'
      }
    : {
        ...base,
        black: '#1d2129', red: '#c4283a', green: '#1a7f37', yellow: '#8a6400', blue: '#2a50b8', magenta: '#a0368f', cyan: '#0e7490', white: '#6b6f78',
        brightBlack: '#5b5f68', brightRed: '#d73a49', brightGreen: '#22863a', brightYellow: '#9a6d00', brightBlue: '#3355c8', brightMagenta: '#b5409f', brightCyan: '#1288a3', brightWhite: '#8c9099'
      }
}

/** 每个作业最近一次打开请求的编号（离开再回到作业页面是新的 hook 实例，所以放在外面） */
let openCount = 0
const latestOpen = new Map<string, number>()

/**
 * 作业工作区里的终端（逻辑部分；样子见 TerminalPanel）。key：作业 key（courseId/dir），每个作业一个终端。
 * holdFit：旁边的栏正在展开 / 收起，这期间不跟着重排（每一帧都按新宽度重排很费），变回 false 时按最后的大小排一次
 */
export function useTerminal(key: string, holdFit = false): TerminalController {
  const dark = useDarkMode()
  const [status, setStatus] = useState<TerminalStatus>('starting')
  const [exitCode, setExitCode] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<{ cwd: string; shell: string } | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  /** 接上的终端 id；正在打开时为 null（这期间的输出先存着） */
  const idRef = useRef<string | null>(null)
  /** 已经写进 xterm 的最后一块输出的序号 */
  const seqRef = useRef(0)
  /** 正在打开时收到的事件（打开结果回来后补上）；只在打开的请求还没回来时存，收起面板时不存 */
  const early = useRef<AppEvent[]>([])
  const inFlight = useRef(false)
  const opening = useRef(0)
  /** 正在把之前的输出重新写进 xterm：这期间 xterm 对旧输出里的终端查询（vim、IPython 问光标位置等）的自动回答不能发给现在的程序 */
  const replaying = useRef(false)
  /** 正在打开时敲的键（接上后再发，和普通终端一样可以提前打字） */
  const typedAhead = useRef('')
  const holdRef = useRef(holdFit)
  holdRef.current = holdFit
  /** 按面板现在的大小重排（挂着 xterm 时才有） */
  const fitRef = useRef<(() => void) | null>(null)

  const apply = useCallback((e: AppEvent): void => {
    const term = termRef.current
    if (!term) return
    if (e.type === 'terminal-output') {
      // 打开时拿到的输出里已经有了
      if (e.seq <= seqRef.current) return
      seqRef.current = e.seq
      // 画出来之后告诉主进程（流量控制：没确认的太多时主进程先不读程序的输出）
      const id = e.id
      const n = e.data.length
      term.write(e.data, () => void api.terminal.ack(id, n))
    } else if (e.type === 'terminal-exit') {
      setStatus('exited')
      setExitCode(e.code)
      term.write(`\r\n\x1b[2m[终端已结束${e.code !== null ? `，退出码 ${e.code}` : ''}]\x1b[0m\r\n`)
    }
  }, [])

  useEffect(
    () =>
      onAppEvent((e) => {
        if (e.type !== 'terminal-output' && e.type !== 'terminal-exit') return
        if (idRef.current === null) {
          if (inFlight.current && early.current.length < 2000) early.current.push(e)
          return
        }
        if (e.id === idRef.current) apply(e)
      }),
    [apply]
  )

  /** 接上这个作业的终端（没有或已经结束了就新开一个），先显示最近的输出 */
  const connect = useCallback(
    (term: Terminal): void => {
      const my = ++opening.current
      const latest = ++openCount
      latestOpen.set(key, latest)
      idRef.current = null
      early.current = []
      typedAhead.current = ''
      inFlight.current = true
      setStatus('starting')
      setError(null)
      api.terminal.open(key, { cols: term.cols, rows: term.rows }).then(
        (s) => {
          if (my !== opening.current || termRef.current !== term) {
            // 要它的界面已经没了（打开到一半收起面板、离开页面），之后也没有再打开：告诉主进程不用等这个界面确认，
            // 不然程序输出 1M 字后就停住。之后又打开过的不能发：主进程会先处理那次打开，这里再 detach 就把它的流量控制关掉了
            if (latestOpen.get(key) === latest) void api.terminal.detach(s.id)
            return
          }
          inFlight.current = false
          idRef.current = s.id
          seqRef.current = s.seq
          term.reset()
          replaying.current = true
          term.write(s.output, () => {
            replaying.current = false
            const ahead = typedAhead.current
            typedAhead.current = ''
            if (ahead && idRef.current === s.id) void api.terminal.write(s.id, ahead)
          })
          setInfo({ cwd: s.cwd, shell: s.shell })
          setExitCode(s.exited?.code ?? null)
          setStatus(s.exited ? 'exited' : 'running')
          for (const e of early.current) if ((e.type === 'terminal-output' || e.type === 'terminal-exit') && e.id === s.id) apply(e)
          early.current = []
        },
        (err) => {
          if (my !== opening.current) return
          inFlight.current = false
          early.current = []
          typedAhead.current = ''
          setStatus('error')
          setError(err instanceof Error ? err.message : String(err))
        }
      )
    },
    [key, apply]
  )

  const attach = useCallback(
    (el: HTMLDivElement | null): void => {
      cleanupRef.current?.()
      cleanupRef.current = null
      termRef.current = null
      idRef.current = null
      inFlight.current = false
      early.current = []
      replaying.current = false
      typedAhead.current = ''
      opening.current++
      if (!el) return
      const css = getComputedStyle(document.documentElement)
      const term = new Terminal({
        fontFamily: css.getPropertyValue('--ss-font-mono').trim() || 'Menlo, monospace',
        fontSize: 13,
        lineHeight: 1.2,
        cursorBlink: true,
        scrollback: 5000,
        theme: themeOf(document.documentElement.dataset.theme === 'dark'),
        // 外观里开了玻璃效果时背景是半透明的
        allowTransparency: true
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(el)
      const refit = (): void => {
        try {
          fit.fit()
        } catch {
          /* 还没有尺寸、面板收起了 */
        }
      }
      refit()
      const input = term.onData((d) => {
        const id = idRef.current
        if (replaying.current) return
        if (id) void api.terminal.write(id, d)
        else if (inFlight.current && typedAhead.current.length < 4096) typedAhead.current += d
      })
      let resizeTimer: ReturnType<typeof setTimeout> | undefined
      const resize = term.onResize(({ cols, rows }) => {
        clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => {
          const id = idRef.current
          if (id) void api.terminal.resize(id, cols, rows)
        }, 80)
      })
      // 面板拖高拖矮、窗口变大变小：按新的大小重新排（旁边的栏动画中途不排，见 holdFit）
      let frame = 0
      const observer = new ResizeObserver(() => {
        if (holdRef.current) return
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(refit)
      })
      observer.observe(el)
      termRef.current = term
      fitRef.current = refit
      cleanupRef.current = () => {
        fitRef.current = null
        // 不再显示：主进程不用等这个界面确认收到输出
        const id = idRef.current
        if (id) void api.terminal.detach(id)
        observer.disconnect()
        cancelAnimationFrame(frame)
        clearTimeout(resizeTimer)
        input.dispose()
        resize.dispose()
        term.dispose()
      }
      connect(term)
    },
    [connect]
  )

  // 拿掉界面（离开作业页面、收起面板）：终端在后台继续跑
  useEffect(
    () => () => {
      cleanupRef.current?.()
      cleanupRef.current = null
      termRef.current = null
    },
    []
  )

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = themeOf(dark)
  }, [dark])

  // 旁边的栏动画放完：按最后的大小排一次
  useEffect(() => {
    if (!holdFit) fitRef.current?.()
  }, [holdFit])

  return {
    attach,
    status,
    exitCode,
    error,
    cwd: info?.cwd ?? null,
    shell: info?.shell ?? null,
    restart() {
      const t = termRef.current
      if (!t) return
      connect(t)
      // 按钮会变成「结束终端」：焦点不能留在它上面（接着打字时空格、回车会把刚开的终端结束掉）
      t.focus()
    },
    kill() {
      const id = idRef.current
      if (id) void api.terminal.close(id)
    },
    focus() {
      termRef.current?.focus()
    }
  }
}
