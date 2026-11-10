// 自定义 CSS（外观壁纸 → 自定义 CSS，issue #43）的主进程部分：存在 userData 的 custom-theme.css / custom-theme.json（原子写入、200 KB 上限、开关），
// 导入的 .css 文件，启动时按没按住 ⌥（osascript 的输出、环境变量、别的系统），接口（对话框是假的）；
// 「自定义 CSS」页列的主题变量和 tokens.css、wallpaper.css、ThemeRoot 对得上（渲染层的数据，纯 TS）
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CUSTOM_CSS_MAX_BYTES, customCssBytes, customCssSizeError, formatKb } from '@shared/customCss'
import { createCustomCssApi, type CssFileDialogs } from '../src/main/api/customCss'
import { CustomCssStore, CUSTOM_CSS_FILE, CUSTOM_CSS_FLAG_FILE, optionHeld, optionHeldAtLaunch, readCssFile } from '../src/main/core/customCss'
import { makeTempDir, removeDir } from './helpers/fixtures'

const R = '../src/renderer/src/'
const read = (path: string): string => readFileSync(join(__dirname, R, path), 'utf8')
interface CssVariable {
  name: string
  desc: string
}
/** 渲染层的 theme/cssVariables.ts（纯数据；路径不是字面量：渲染层文件不属于 tsconfig.node.json 的类型检查范围，同 rendererHooks.test.ts） */
const variables = (): Promise<{ CSS_VARIABLE_GROUPS: { title: string; vars: CssVariable[] }[]; CSS_VARIABLES: CssVariable[]; CUSTOM_CSS_EXAMPLE: string }> =>
  import(R + 'theme/cssVariables')

let dir = ''
beforeEach(() => {
  dir = makeTempDir('custom-css-')
})
afterEach(() => removeDir(dir))

describe('大小', () => {
  it('按 UTF-8 的字节数算：中文 3 个字节；正好 200 KB 可以，多 1 个字节不行，说明里有上限和现在的大小', () => {
    expect(customCssBytes('a中')).toBe(4)
    expect([formatKb(0), formatKb(52), formatKb(1024), formatKb(1025)]).toEqual(['0.0 KB', '0.1 KB', '1.0 KB', '1.1 KB'])
    expect(customCssSizeError('a'.repeat(CUSTOM_CSS_MAX_BYTES))).toBeNull()
    expect(customCssSizeError('a'.repeat(CUSTOM_CSS_MAX_BYTES + 1))).toBe('自定义 CSS 太大了：最多 200 KB，现在 200.1 KB。删掉一些再试。')
    expect(customCssSizeError('中'.repeat(70_000))).toContain('现在 205.1 KB')
  })
})

describe('存在 userData 里', () => {
  it('没写过：空的、开关开着；不建文件', () => {
    expect(new CustomCssStore(dir).read()).toEqual({ css: '', enabled: true })
    expect(readdirSync(dir)).toEqual([])
  })

  it('CSS 存进 custom-theme.css、开关存进 custom-theme.json（只改传了的）；新开一个（重启）读回来一样；不留临时文件', () => {
    const store = new CustomCssStore(dir)
    expect(store.save({ css: ':root { --ss-primary: red; }' })).toEqual({ css: ':root { --ss-primary: red; }', enabled: true })
    expect(readFileSync(join(dir, CUSTOM_CSS_FILE), 'utf8')).toBe(':root { --ss-primary: red; }')
    expect(existsSync(join(dir, CUSTOM_CSS_FLAG_FILE))).toBe(false)
    expect(store.save({ enabled: false })).toEqual({ css: ':root { --ss-primary: red; }', enabled: false })
    expect(JSON.parse(readFileSync(join(dir, CUSTOM_CSS_FLAG_FILE), 'utf8'))).toEqual({ enabled: false })
    expect(new CustomCssStore(dir).read()).toEqual({ css: ':root { --ss-primary: red; }', enabled: false })
    expect(store.save({ css: '' }).css).toBe('')
    expect(readdirSync(dir).sort()).toEqual([CUSTOM_CSS_FILE, CUSTOM_CSS_FLAG_FILE])
  })

  it('超过 200 KB：报错，什么都不改（开关也不改）；不是文字、开关不是 true / false 也报错', () => {
    const store = new CustomCssStore(dir)
    store.save({ css: 'a{}', enabled: true })
    expect(() => store.save({ css: 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 1), enabled: false })).toThrow('自定义 CSS 太大了')
    expect(store.read()).toEqual({ css: 'a{}', enabled: true })
    expect(() => store.save({ css: 1 })).toThrow('自定义 CSS 只能是文字')
    expect(() => store.save({ enabled: 'no' })).toThrow('参数不对')
    expect(store.read()).toEqual({ css: 'a{}', enabled: true })
  })

  it('文件里的超过 200 KB（在 Finder 里改大的）：不读进来，当作空的，文件不动；开关文件坏了当作开着', () => {
    const big = 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 10)
    writeFileSync(join(dir, CUSTOM_CSS_FILE), big)
    writeFileSync(join(dir, CUSTOM_CSS_FLAG_FILE), '{坏的')
    expect(new CustomCssStore(dir).read()).toEqual({ css: '', enabled: true })
    expect(readFileSync(join(dir, CUSTOM_CSS_FILE), 'utf8')).toBe(big)
    writeFileSync(join(dir, CUSTOM_CSS_FLAG_FILE), JSON.stringify({ enabled: 'false' }))
    expect(new CustomCssStore(dir).read().enabled).toBe(true)
  })
})

describe('导入的 .css 文件', () => {
  it('去掉开头的 BOM；太大的先看大小就不读；有 \\0 的不是文本', async () => {
    const file = join(dir, 'theme.css')
    writeFileSync(file, '﻿a { color: red }')
    expect(await readCssFile(file)).toBe('a { color: red }')
    writeFileSync(file, 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 1))
    await expect(readCssFile(file)).rejects.toThrow('theme.css 太大了：自定义 CSS 最多 200 KB，这个文件 200.1 KB')
    writeFileSync(file, Buffer.from([0x61, 0x00, 0x62]))
    await expect(readCssFile(file)).rejects.toThrow('theme.css 不是文本文件')
  })
})

describe('启动时按住了 ⌥ 没有', () => {
  it('NSEvent.modifierFlags 的 ⌥ 位（0x80000）：和别的键一起按也认；没按、读不懂的都当没按', () => {
    expect(optionHeld('0\n')).toBe(false)
    expect(optionHeld('524288\n')).toBe(true) // 只有 ⌥
    expect(optionHeld(String(0x80000 + 0x100000))).toBe(true) // ⌥⌘
    expect(optionHeld(String(0x80000 + 0x20000 + 0x100))).toBe(true) // ⌥⇧ + 设备相关的低位
    expect(optionHeld(String(0x100000))).toBe(false) // 只有 ⌘
    expect(optionHeld(String(0x40000 + 0x20000))).toBe(false) // ⌃⇧
    expect(optionHeld(String(2 ** 40 + 0x80000))).toBe(true) // 超过 32 位也对
    expect(optionHeld(String(2 ** 40))).toBe(false)
    for (const bad of ['', 'abc', '-524288', '5.24288e5', 'Error: …']) expect(optionHeld(bad)).toBe(false)
  })

  it('SPRINGSENSE_SAFE_CSS=1 当作按住了、=0 当作没按（都不查）；别的系统不查；macOS 用 osascript 查，出错、超时当没按', async () => {
    const run = vi.fn(async () => '524288\n')
    expect(await optionHeldAtLaunch({ SPRINGSENSE_SAFE_CSS: '1' }, 'darwin', run)).toBe(true)
    expect(await optionHeldAtLaunch({ SPRINGSENSE_SAFE_CSS: '0' }, 'darwin', run)).toBe(false)
    expect(await optionHeldAtLaunch({}, 'win32', run)).toBe(false)
    expect(await optionHeldAtLaunch({}, 'linux', run)).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(await optionHeldAtLaunch({}, 'darwin', run)).toBe(true)
    expect(run).toHaveBeenCalledWith('/usr/bin/osascript', ['-l', 'JavaScript', '-e', "ObjC.import('Cocoa'); $.NSEvent.modifierFlags"], 2000)
    run.mockResolvedValueOnce('0\n')
    expect(await optionHeldAtLaunch({}, 'darwin', run)).toBe(false)
    run.mockRejectedValueOnce(new Error('timeout'))
    expect(await optionHeldAtLaunch({}, 'darwin', run)).toBe(false)
  })
})

describe('接口', () => {
  const dialogs = (open: string | null, save: string | null): CssFileDialogs & { saveName?: string } => {
    const d: CssFileDialogs & { saveName?: string } = {
      open: async () => open,
      save: async (name) => {
        d.saveName = name
        return save
      }
    }
    return d
  }

  it('get / save：带上这次启动按没按住 ⌥；参数不对报错', async () => {
    const api = createCustomCssApi(new CustomCssStore(dir), dialogs(null, null), Promise.resolve(true))
    expect(await api.get()).toEqual({ css: '', enabled: true, skipped: true })
    expect(await api.save({ css: 'a{}', enabled: false })).toEqual({ css: 'a{}', enabled: false, skipped: true })
    await expect(api.save(null as never)).rejects.toThrow('参数不对')
    await expect(api.save({ css: 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 1) })).rejects.toThrow('太大了')
    expect((await api.get()).css).toBe('a{}')
  })

  it('导入：取消是 null；选了文件换掉 CSS（开关不动）、带回文件名；导出：取消是 false，选了位置写存着的 CSS', async () => {
    const store = new CustomCssStore(dir)
    store.save({ css: 'old{}', enabled: false })
    expect(await createCustomCssApi(store, dialogs(null, null), Promise.resolve(false)).importFile()).toBeNull()
    expect(store.read().css).toBe('old{}')
    const file = join(dir, 'mine.css')
    writeFileSync(file, 'new{}')
    const api = createCustomCssApi(store, dialogs(file, null), Promise.resolve(false))
    expect(await api.importFile()).toEqual({ state: { css: 'new{}', enabled: false, skipped: false }, name: 'mine.css' })
    expect(await api.exportFile()).toBe(false)
    const out = join(dir, 'out.css')
    const d = dialogs(null, out)
    expect(await createCustomCssApi(store, d, Promise.resolve(false)).exportFile()).toBe(true)
    expect(d.saveName).toBe('SpringSense-theme.css')
    expect(readFileSync(out, 'utf8')).toBe('new{}')
  })
})

describe('主题变量的列表', () => {
  it('tokens.css 里的 --ss-* 一个不少、一个不多，名字不重复，每个都有说明', async () => {
    const { CSS_VARIABLE_GROUPS, CSS_VARIABLES } = await variables()
    const tokens = new Set(read('theme/tokens.css').match(/--ss-[a-z0-9-]+(?=\s*:)/g))
    const listed = CSS_VARIABLES.map((v) => v.name)
    expect(new Set(listed).size).toBe(listed.length)
    expect(listed.filter((n) => n.startsWith('--ss-')).sort()).toEqual([...tokens].sort())
    for (const v of CSS_VARIABLES) expect(v.desc.trim(), v.name).not.toBe('')
    expect(CSS_VARIABLE_GROUPS.every((g) => g.vars.length > 0)).toBe(true)
  })

  it('玻璃的变量：每个都真的有地方用（wallpaper.css 里 var(…)、或者 ThemeRoot 设的别名里），--liquid-gap 在 wallpaper.css 里定义', async () => {
    const { CSS_VARIABLES } = await variables()
    const wallpaper = read('components/wallpaper/wallpaper.css')
    const themeRoot = read('theme/ThemeRoot.tsx')
    const glass = CSS_VARIABLES.filter((v) => !v.name.startsWith('--ss-'))
    expect(glass.length).toBeGreaterThan(20)
    for (const { name } of glass) expect(wallpaper.includes(`var(${name}`) || themeRoot.includes(`var(${name})`), name).toBe(true)
    // ThemeRoot 按分区设的都在（全局的 --glass-bg 等只是没设分区时的底，每块玻璃都有分区，用不上；--cards-* / --editor-bg 是别名）
    for (const region of ['rail', 'header', 'content', 'cards', 'editor'])
      for (const key of ['bg', 'border', 'radius']) expect(CSS_VARIABLES.some((v) => v.name === `--glass-${region}-${key}`), `${region}-${key}`).toBe(true)
    expect(wallpaper).toMatch(/--liquid-gap:\s*8px/)
  })

  it('例子（占位文字）里用的变量都在列表里，都带 !important', async () => {
    const { CSS_VARIABLES, CUSTOM_CSS_EXAMPLE } = await variables()
    const used = CUSTOM_CSS_EXAMPLE.match(/--[a-z0-9-]+(?=:)/g) ?? []
    expect(used.length).toBeGreaterThan(0)
    for (const name of used) expect(CSS_VARIABLES.some((v) => v.name === name), name).toBe(true)
    for (const line of CUSTOM_CSS_EXAMPLE.split('\n').filter((l) => /^\s+--/.test(l))) expect(line).toMatch(/ !important;$/)
  })
})
