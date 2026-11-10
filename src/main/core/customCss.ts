// 自定义 CSS（外观壁纸 → 自定义 CSS，issue #43）：用户自己写的 CSS 存在 userData 的 custom-theme.css，「启用自定义 CSS」开关在 custom-theme.json。
// 单独的两个文件，不放进 wallpapers.json / config.json：热更新退回旧版本时，旧代码不认识也不会改它们，再更新回来还在。
// 写入都是先写临时文件再 rename（和 config.json、wallpapers.json 一样），写到一半退出也不会只剩半个文件。
// 这里不 import electron：对话框由 api/customCss.ts 传进来
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { CUSTOM_CSS_MAX_BYTES, customCssSizeError, formatKb } from '@shared/customCss'
import { UserError } from './errors'

export const CUSTOM_CSS_FILE = 'custom-theme.css'
export const CUSTOM_CSS_FLAG_FILE = 'custom-theme.json'

export interface StoredCss {
  css: string
  enabled: boolean
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}

export class CustomCssStore {
  private readonly cssFile: string
  private readonly flagFile: string

  constructor(userData: string) {
    this.cssFile = join(userData, CUSTOM_CSS_FILE)
    this.flagFile = join(userData, CUSTOM_CSS_FLAG_FILE)
  }

  /** 没写过时是空的、开关开着；超过上限的文件（在 Finder 里改大了）不读进来，当作空的，文件留着不动，直到保存新的 CSS */
  read(): StoredCss {
    let css = ''
    try {
      if (statSync(this.cssFile).size <= CUSTOM_CSS_MAX_BYTES) css = readFileSync(this.cssFile, 'utf8')
    } catch {
      /* 还没写过 */
    }
    let enabled = true
    try {
      const flag = JSON.parse(readFileSync(this.flagFile, 'utf8')) as { enabled?: unknown }
      if (typeof flag?.enabled === 'boolean') enabled = flag.enabled
    } catch {
      /* 还没设过开关、文件坏了：开着 */
    }
    return { css, enabled }
  }

  /** 只改传了的项；CSS 超过 200 KB 时报错，什么都不改 */
  save(patch: { css?: unknown; enabled?: unknown }): StoredCss {
    if (patch.css !== undefined && typeof patch.css !== 'string') throw new UserError('自定义 CSS 只能是文字')
    if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw new UserError('参数不对')
    const error = typeof patch.css === 'string' ? customCssSizeError(patch.css) : null
    if (error) throw new UserError(error)
    if (typeof patch.css === 'string') writeAtomic(this.cssFile, patch.css)
    if (typeof patch.enabled === 'boolean') writeAtomic(this.flagFile, JSON.stringify({ enabled: patch.enabled }, null, 2))
    return this.read()
  }
}

/** 导入的 .css 文件：先看大小再读（不把大文件整个读进来）；去掉开头的 BOM；有 \0 的不是文本 */
export async function readCssFile(path: string): Promise<string> {
  const size = (await stat(path)).size
  if (size > CUSTOM_CSS_MAX_BYTES) throw new UserError(`${basename(path)} 太大了：自定义 CSS 最多 ${CUSTOM_CSS_MAX_BYTES / 1024} KB，这个文件 ${formatKb(size)}`)
  const text = (await readFile(path, 'utf8')).replace(/^﻿/, '')
  if (text.includes('\0')) throw new UserError(`${basename(path)} 不是文本文件`)
  // 字节数没超，换成 UTF-8 后（坏的字节变成 3 字节的 �）还可能超
  const error = customCssSizeError(text)
  if (error) throw new UserError(error)
  return text
}

/** NSEventModifierFlagOption = 1 << 19 */
const OPTION_FLAG = 0x80000

/** osascript 打出来的 NSEvent.modifierFlags（十进制数）里 ⌥ 那一位是不是 1；读不懂的当没按 */
export function optionHeld(stdout: string): boolean {
  const text = stdout.trim()
  if (!/^\d+$/.test(text)) return false
  // 不用按位与：JS 的位运算只有 32 位
  return Math.floor(Number(text) / OPTION_FLAG) % 2 === 1
}

export type RunFile = (file: string, args: string[], timeoutMs: number) => Promise<string>

const runFile: RunFile = (file, args, timeout) =>
  new Promise((resolve, reject) => execFile(file, args, { timeout }, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))))

/**
 * 启动时按住了 ⌥ 没有：按住了这次就不加载自定义 CSS。SPRINGSENSE_SAFE_CSS=1 当作按住了、=0 当作没按（E2E 用）。
 * 只在 macOS 上查，不用原生模块：osascript 读 NSEvent.modifierFlags（约 60 ms，不用辅助功能权限）；别的系统、查不了、超时都当没按
 */
export async function optionHeldAtLaunch(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, run: RunFile = runFile): Promise<boolean> {
  if (env.SPRINGSENSE_SAFE_CSS === '1') return true
  if (env.SPRINGSENSE_SAFE_CSS === '0' || platform !== 'darwin') return false
  try {
    return optionHeld(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', "ObjC.import('Cocoa'); $.NSEvent.modifierFlags"], 2000))
  } catch {
    return false
  }
}
