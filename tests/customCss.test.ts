// 自定义 CSS（外观壁纸 → 自定义 CSS，issue #43）的主进程部分：存在 userData 的 custom-theme.css / custom-theme.json（原子写入、200 KB 上限、开关），
// 导入的 .css 文件，启动时按没按住 ⌥（osascript 的输出、环境变量、别的系统），接口（对话框是假的）；
// 「自定义 CSS」页列的主题变量和 tokens.css、wallpaper.css、ThemeRoot 对得上（渲染层的数据，纯 TS）
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CUSTOM_CSS_MAX_BYTES, customCssBytes, customCssError, customCssFileTooLarge, customCssRemoteUrl, customCssSizeError, formatKb } from '@shared/customCss'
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
const variables = (): Promise<{
  CSS_VARIABLE_GROUPS: { title: string; vars: CssVariable[] }[]
  CSS_VARIABLES: CssVariable[]
  CUSTOM_CSS_EXAMPLE: string
  themed(name: string): boolean
}> => import(R + 'theme/cssVariables')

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

describe('网上的地址', () => {
  const remote = (css: string): string | null => customCssRemoteUrl(css)

  it('url(…) 里的网上地址：带不带引号、大小写、前后空白、// 开头（反斜杠也算）都认', () => {
    expect(remote('a { background: url(https://example.com/a.png) }')).toBe('https://example.com/a.png')
    expect(remote('a { background: url( "http://example.com/a" ) }')).toBe('http://example.com/a')
    expect(remote("a { background: URL('HTTPS://EXAMPLE.COM') }")).toBe('HTTPS://EXAMPLE.COM')
    expect(remote('a { background: url(  //example.com/a  ) }')).toBe('//example.com/a')
    // CSS 里的 \\ 是一个反斜杠：url("\\\\host\\share") 是 \\host\share
    expect(remote('a { background: url("\\\\\\\\example.com\\\\share") }')).toBe('\\\\example.com\\share')
    expect(remote('a { background: url(/\\\\example.com/a) }')).toBe('/\\example.com/a')
    expect(remote('a { background: url(https:example.com) }')).toBe('https:example.com')
    expect(remote('a { cursor: url(ftp://x/c.cur), auto }')).toBe('ftp://x/c.cur')
    expect(remote('a { background: url(javascript:alert(1)) }')).toBe('javascript:alert(1')
    expect(remote('@import url(https://example.com/x.css);')).toBe('https://example.com/x.css')
    expect(remote('@font-face { font-family: x; src: url(https://example.com/f.woff2) format("woff2") }')).toBe('https://example.com/f.woff2')
    expect(remote('a { mask: src("https://example.com/m.svg") }')).toBe('https://example.com/m.svg')
  })

  it('转义先还原：\\68ttps、\\75rl(、字符串里的 \\9 Tab、续行', () => {
    expect(remote('a { background: url(\\68ttps://example.com) }')).toBe('https://example.com')
    expect(remote('a { background: \\75 rl(https://example.com) }')).toBe('https://example.com')
    expect(remote('a { background: u\\72l(https://example.com) }')).toBe('https://example.com')
    expect(remote('a { background: image-set("ht\\9 tps://example.com" 1x) }')).toBe('https://example.com')
    expect(remote('a { background: image-set("htt\\\nps://example.com" 1x) }')).toBe('https://example.com')
    expect(remote('a { background: url(\\1 https://example.com) }')).toBe('https://example.com')
  })

  it('别的字符串里像网址的也不行：image-set、自定义变量（之后可能用到 image-set 里）、@import', () => {
    expect(remote('a { background: image-set("https://example.com/a.png" 1x) }')).toBe('https://example.com/a.png')
    expect(remote('a { background: -webkit-image-set("//example.com/a.png" 1x) }')).toBe('//example.com/a.png')
    expect(remote(':root { --a: "https://example.com/a.png" }')).toBe('https://example.com/a.png')
    expect(remote('@import "https://example.com/x.css";')).toBe('https://example.com/x.css')
    expect(remote('a { background: image-set("file://server/share/a.png" 1x) }')).toBe('file://server/share/a.png')
  })

  it('能用的：data:、blob:、hwfile:、sswallpaper:、相对路径、#id、空的；注释里、普通的字里的网址不算', () => {
    const ok = [
      'a { background: url("data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\'></svg>") }',
      "a { background: url(data:image/png;base64,iVBORw0KGgo=) }",
      'a { background: url(blob:abc) url(hwfile://x/a.png) url(sswallpaper://w/1.jpg) }',
      'a { background: url(images/a.png) url(#f) url() }',
      '/* 主题来自 https://example.com/theme */ a { color: red }',
      'a::after { content: "Hello: world" }',
      'a[title="不是网址"] { color: red }',
      'a { font-family: "Helvetica Neue", local("x") }',
      ':root { --ss-primary: #d6455d !important; }'
    ]
    for (const css of ok) expect(remote(css), css).toBeNull()
  })

  it('说明里有地址（太长的截断）；太大的先说太大', () => {
    expect(customCssError('a { background: url(https://example.com/a.png) }')).toBe('自定义 CSS 不能引用网上的地址：https://example.com/a.png。图片请换成 data: 地址。')
    expect(customCssError(`a { background: url(https://example.com/${'x'.repeat(100)}) }`)).toContain(`https://example.com/${'x'.repeat(40)}…。`)
    expect(customCssError(`url(https://x) ${'a'.repeat(CUSTOM_CSS_MAX_BYTES)}`)).toContain('太大了')
    expect(customCssError('a { color: red }')).toBeNull()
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

  it('超过 200 KB、引用了网上的地址：报错，什么都不改（开关也不改）；不是文字、开关不是 true / false 也报错', () => {
    const store = new CustomCssStore(dir)
    store.save({ css: 'a{}', enabled: true })
    expect(() => store.save({ css: 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 1), enabled: false })).toThrow('自定义 CSS 太大了')
    expect(() => store.save({ css: 'a { background: url(https://example.com/a) }', enabled: false })).toThrow('自定义 CSS 不能引用网上的地址')
    expect(store.read()).toEqual({ css: 'a{}', enabled: true })
    expect(() => store.save({ css: 1 })).toThrow('自定义 CSS 只能是文字')
    expect(() => store.save({ enabled: 'no' })).toThrow('参数不对')
    expect(store.read()).toEqual({ css: 'a{}', enabled: true })
  })

  it('文件里的超过 200 KB（在别的编辑器里改大的）：不读进来，当作空的、带上大小，文件不动；开关文件坏了当作开着', () => {
    const big = 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 10)
    writeFileSync(join(dir, CUSTOM_CSS_FILE), big)
    writeFileSync(join(dir, CUSTOM_CSS_FLAG_FILE), '{坏的')
    expect(new CustomCssStore(dir).read()).toEqual({ css: '', enabled: true, tooLarge: CUSTOM_CSS_MAX_BYTES + 10 })
    expect(customCssFileTooLarge(CUSTOM_CSS_MAX_BYTES + 10)).toBe('custom-theme.css 有 200.1 KB，超过 200 KB，没有加载。在这里改了 CSS 后，原来的文件改名成 custom-theme.css.bak 留着。')
    expect(readFileSync(join(dir, CUSTOM_CSS_FILE), 'utf8')).toBe(big)
    writeFileSync(join(dir, CUSTOM_CSS_FLAG_FILE), JSON.stringify({ enabled: 'false' }))
    expect(new CustomCssStore(dir).read().enabled).toBe(true)
  })

  it('没读进来的大文件：只改开关时不动；存新的 CSS 前先改名成 custom-theme.css.bak；导出时原样复制（不导出成空的）', async () => {
    const big = 'a'.repeat(CUSTOM_CSS_MAX_BYTES + 10)
    writeFileSync(join(dir, CUSTOM_CSS_FILE), big)
    const store = new CustomCssStore(dir)
    const out = join(dir, 'out.css')
    await store.exportTo(out)
    expect(readFileSync(out, 'utf8')).toBe(big)
    expect(store.save({ enabled: false })).toEqual({ css: '', enabled: false, tooLarge: CUSTOM_CSS_MAX_BYTES + 10 })
    expect(existsSync(join(dir, `${CUSTOM_CSS_FILE}.bak`))).toBe(false)
    expect(store.save({ css: 'a{}' })).toEqual({ css: 'a{}', enabled: false })
    expect(readFileSync(join(dir, `${CUSTOM_CSS_FILE}.bak`), 'utf8')).toBe(big)
    await store.exportTo(out)
    expect(readFileSync(out, 'utf8')).toBe('a{}')
    // 之后再存：不再改名（.bak 还是原来那份）
    store.save({ css: 'b{}' })
    expect(readFileSync(join(dir, `${CUSTOM_CSS_FILE}.bak`), 'utf8')).toBe(big)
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
    writeFileSync(file, 'a { background: url(https://example.com/a.png) }')
    await expect(readCssFile(file)).rejects.toThrow('自定义 CSS 不能引用网上的地址：https://example.com/a.png')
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

  it('ThemeRoot 设的玻璃变量里，样式表真的用到的都在列表里（如液态玻璃自动换深浅时的 -liquid-bg-light / -dark）', async () => {
    const { CSS_VARIABLES } = await variables()
    const themeRoot = read('theme/ThemeRoot.tsx')
    const listed = new Set(CSS_VARIABLES.map((v) => v.name))
    const suffixes = [...themeRoot.matchAll(/setProperty\(`--\$\{prefix\}-([a-z-]+)`/g)].map((m) => m[1])
    const prefixes = [...themeRoot.matchAll(/setGlass\('(glass-[a-z]+)'/g)].map((m) => m[1])
    const direct = [...themeRoot.matchAll(/setProperty\('(--glass-[a-z-]+)'/g)].map((m) => m[1])
    expect(suffixes).toContain('liquid-bg-dark')
    expect(prefixes).toEqual(['glass-rail', 'glass-header', 'glass-content', 'glass-cards', 'glass-editor'])
    const styles = (dir: string): string =>
      readdirSync(dir, { withFileTypes: true })
        .map((e) => (e.isDirectory() ? styles(join(dir, e.name)) : e.name.endsWith('.css') ? readFileSync(join(dir, e.name), 'utf8') : ''))
        .join('\n')
    const css = styles(join(__dirname, R))
    const used = [...prefixes.flatMap((p) => suffixes.map((x) => `--${p}-${x}`)), ...direct].filter((n) => new RegExp(`var\\(${n}[,)]`).test(css))
    expect(used.length).toBeGreaterThan(20)
    for (const name of used) expect(listed.has(name), name).toBe(true)
  })

  it('哪些随深浅变：--ss-* 里 tokens.css 的深色一套里有的才算', async () => {
    const { CSS_VARIABLES, themed } = await variables()
    const tokens = read('theme/tokens.css')
    const dark = new Set(tokens.slice(tokens.indexOf("[data-theme='dark']"), tokens.indexOf('@media')).match(/--ss-[a-z0-9-]+(?=\s*:)/g))
    for (const { name } of CSS_VARIABLES.filter((v) => v.name.startsWith('--ss-'))) expect(themed(name), name).toBe(dark.has(name))
    // 减少动态效果时的 0 带 !important：点变量插进去的时长（不带）盖不过它
    expect(tokens).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{\s*--ss-motion-fast: 0ms !important;\s*--ss-motion: 0ms !important;/)
  })

  it('例子（占位文字）里用的变量都在列表里，都带 !important', async () => {
    const { CSS_VARIABLES, CUSTOM_CSS_EXAMPLE } = await variables()
    const used = CUSTOM_CSS_EXAMPLE.match(/--[a-z0-9-]+(?=:)/g) ?? []
    expect(used.length).toBeGreaterThan(0)
    for (const name of used) expect(CSS_VARIABLES.some((v) => v.name === name), name).toBe(true)
    for (const line of CUSTOM_CSS_EXAMPLE.split('\n').filter((l) => /^\s+--/.test(l))) expect(line).toMatch(/ !important;$/)
  })
})
