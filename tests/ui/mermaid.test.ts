// Mermaid 图（#49）的纯逻辑：渲染器（mermaidRender.ts 的 createRenderer：每次画之前都设回 strict、一个一个画（每张之前让出主线程）、缓存、
// 不要了的不画、缓存满了扔掉没在显示的并 revoke、不受信任的内容上限更严）、报错一句话（第几行按代码块里的行数）、viewBox 的大小；
// 编辑区 HTML 里去掉图（stripMermaid、记撤销时，正在离开的图也去掉）；
// 光标在画成图的 Mermaid 代码块里按方向键（markdownMathCaret.ts 的 diagramSide、diagramEntered）；查找时原文算藏着的、图里没有字（findReplace.ts）。
// 真的 mermaid（要排版）在 e2e/mermaid.spec.ts 里测：strict 下 click / javascript: 链接不起作用、写成的 SVG 是合法的 XML、图片画得出来
import { beforeAll, describe, expect, it } from 'vitest'
import { collectBlocks, textOf } from '../../src/renderer/src/components/workspace/findReplace'
import { diagramEntered, diagramSide } from '../../src/renderer/src/components/workspace/markdownMathCaret'
import { HOST, keepMermaidOutOfUndo, LEAVING, stripMermaid } from '../../src/renderer/src/components/workspace/markdownMermaid'
import {
  createRenderer,
  errorLine,
  mermaidConfig,
  SANDBOX_CSP,
  sourceLine,
  TRUSTED,
  UNTRUSTED,
  viewBoxSize,
  type MermaidEngine,
  type MermaidImage,
  type RendererDeps
} from '../../src/renderer/src/components/workspace/mermaidRender'

/** 一个假的 mermaid：记下每次 initialize / render；render 由测试决定什么时候、怎么结束 */
function fakeEngine(): MermaidEngine & {
  log: string[]
  site: Record<string, unknown>
  pending: { id: string; text: string; resolve(svg: string): void; reject(e: unknown): void }[]
} {
  const log: string[] = []
  const pending: { id: string; text: string; resolve(svg: string): void; reject(e: unknown): void }[] = []
  const engine = {
    log,
    pending,
    site: {} as Record<string, unknown>,
    initialize(config: Record<string, unknown>) {
      engine.site = { ...config }
      log.push(`init ${config.securityLevel} ${config.theme}`)
    },
    render(id: string, text: string) {
      log.push(`render ${text}`)
      return new Promise<{ svg: string }>((resolve, reject) => pending.push({ id, text, resolve: (svg) => resolve({ svg }), reject }))
    },
    mermaidAPI: { getSiteConfig: () => engine.site }
  }
  return engine
}

const microtasks = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
/** 等排着的 promise 都走完（渲染队列每张图之前让出一次主线程：也等一个 setTimeout） */
const flush = async (): Promise<void> => {
  await microtasks()
  await new Promise((r) => setTimeout(r))
  await microtasks()
}

function deps(engine: MermaidEngine, over: Partial<RendererDeps> = {}): RendererDeps & { revoked: string[]; images: number } {
  const d = {
    revoked: [] as string[],
    images: 0,
    load: () => Promise.resolve(engine),
    toImage: (svg: string): MermaidImage => {
      d.images++
      if (svg === 'bad') throw new Error('不是 SVG')
      return { url: `blob:${svg}`, width: 10, height: 20 }
    },
    cleanup: () => {},
    revoke: (url: string) => void d.revoked.push(url),
    inUse: () => false,
    ...over
  }
  return d
}

describe('设置', () => {
  it('strict、不自己在页面上画、出错不画报错图；图里的 %%{init}%% 改不了安全设置和 HTML 过滤规则', () => {
    const c = mermaidConfig('dark')
    expect(c).toMatchObject({ securityLevel: 'strict', startOnLoad: false, suppressErrorRendering: true, theme: 'dark' })
    expect(c.secure).toEqual(expect.arrayContaining(['securityLevel', 'secure', 'dompurifyConfig', 'startOnLoad', 'maxTextSize', 'maxEdges']))
    expect(mermaidConfig('default').theme).toBe('default')
    // 上限每次都写上：自己的内容是 mermaid 默认的，不受信任的更严（initialize 是全局的，不留给下一张）
    expect(c).toMatchObject({ maxTextSize: TRUSTED.text, maxEdges: TRUSTED.edges })
    expect(mermaidConfig('dark', true)).toMatchObject({ securityLevel: 'strict', maxTextSize: UNTRUSTED.text, maxEdges: UNTRUSTED.edges })
    expect(UNTRUSTED.text).toBeLessThan(TRUSTED.text)
    expect(UNTRUSTED.edges).toBeLessThan(TRUSTED.edges)
    // 标签里的 HTML：会去加载东西的元素、属性都去掉
    const purify = c.dompurifyConfig as { FORBID_TAGS: string[]; FORBID_ATTR: string[] }
    expect(purify.FORBID_TAGS).toEqual(expect.arrayContaining(['img', 'image', 'style', 'iframe', 'video', 'svg']))
    expect(purify.FORBID_ATTR).toEqual(expect.arrayContaining(['src', 'srcset']))
  })

  it('画图的 frame 什么都加载不了（只能加载同源的脚本、data: 图片）', () => {
    const p = new Map(SANDBOX_CSP.split(';').map((d) => d.trim().split(/\s+/) as [string, ...string[]]).map(([k, ...v]) => [k, v]))
    expect(p.get('default-src')).toEqual(["'none'"])
    expect(p.get('script-src')).toEqual(["'self'"])
    for (const k of ['font-src', 'media-src', 'connect-src', 'frame-src', 'object-src']) expect(p.get(k)).toEqual(["'none'"])
    // 图片只能是写在图里的 data:（不联网）
    expect(p.get('img-src')).toEqual(['data:'])
    expect(p.get('style-src')).toEqual(["'unsafe-inline'"])
  })
})

describe('报错一句话（只当文字显示）', () => {
  it('语法错误写第几行；认不出图的类型时说第一行写什么', () => {
    expect(errorLine(new Error('Parse error on line 7:\n...url(https://x\n----^\nExpecting SEMI'))).toBe('Mermaid 语法有误（第 7 行）')
    expect(errorLine(new Error('Lexical error on line 2. Unrecognized text.\n...'))).toBe('Mermaid 语法有误（第 2 行）')
    // 写到最后没写完：mermaid 说的是最后一行的下一行
    expect(errorLine(new Error("Parse error on line 3:\n...got 'EOF'"), 'graph TD\n  A -->')).toBe('Mermaid 语法有误（第 2 行）')
    // mermaid 数行之前去掉了 %% 注释：换回代码块里的第几行
    expect(errorLine(new Error('Parse error on line 2:\n...'), '%% 受力分析\ngraph TD\n  A -->\n  B --> C')).toBe('Mermaid 语法有误（第 3 行）')
    expect(errorLine(new Error('No diagram type detected matching given configuration for text: grph TD'))).toMatch(/^认不出是哪种图/)
  })

  it('别的报错取第一行，太长截断；里面的 HTML 原样是字（放进属性、textContent，不进 innerHTML）', () => {
    const html = '<img src=x onerror="alert(1)"><b>粗</b>'
    expect(errorLine(new Error(`\n${html}\nsecond line`))).toBe(`Mermaid 画不出来：${html}`)
    expect(errorLine({ message: 'plain object' })).toBe('Mermaid 画不出来：plain object')
    expect(errorLine('x'.repeat(500)).length).toBeLessThanOrEqual('Mermaid 画不出来：'.length + 120)
    expect(errorLine(new Error(''))).toBe('Mermaid 画不出来')
  })
})

describe('mermaid 说的第几行 → 代码块里的第几行', () => {
  it('没有被 mermaid 去掉的行：一样', () => {
    expect(sourceLine('graph TD\n  A --> B\n  B -->', 2)).toBe(2)
    expect(sourceLine('graph TD\n  A --> B', 1)).toBe(1)
  })
  it('%% 注释行（开头、中间、连着几行）、开头的空行、front matter、%%{init}%% 都算行', () => {
    expect(sourceLine('%% 受力分析\ngraph TD\n  A -->', 2)).toBe(3)
    expect(sourceLine('graph TD\n  %% 中间的注释\n  A -->\n  B', 2)).toBe(3)
    expect(sourceLine('graph TD\n%% 一\n%% 二\n\n  A -->', 3)).toBe(5)
    expect(sourceLine('\n\ngraph TD\n  A', 2)).toBe(4)
    expect(sourceLine('---\ntitle: 受力\n---\ngraph TD\n  A -->', 2)).toBe(5)
    expect(sourceLine('%%{init: {"theme": "dark"}}%%\ngraph TD\n  A -->', 2)).toBe(3)
  })
  it('说的是最后一行的下一行（没写完）：最后一行有字的那一行；后面的注释不算', () => {
    expect(sourceLine('graph TD\n  A -->', 3)).toBe(2)
    expect(sourceLine('graph TD\n  A -->\n%% 最后的注释', 3)).toBe(2)
    expect(sourceLine('%% 只有注释', 1)).toBe(1)
  })
})

describe('viewBox 的大小', () => {
  it('取宽高、向上取整；不对的是 null', () => {
    expect(viewBoxSize('0 0 238 354')).toEqual({ width: 238, height: 354 })
    expect(viewBoxSize('-8 -8 100.2,50.5')).toEqual({ width: 101, height: 51 })
    expect(viewBoxSize(null)).toBeNull()
    expect(viewBoxSize('0 0 0 10')).toBeNull()
    expect(viewBoxSize('0 0 a b')).toBeNull()
  })
})

describe('渲染器：strict、一个一个画、缓存', () => {
  it('每次画之前都设回 strict（前一张图之后有人改成 loose 也一样）', async () => {
    const engine = fakeEngine()
    const r = createRenderer(deps(engine))
    const a = r.render('graph TD\n  A-->B', 'default')
    await flush()
    engine.pending[0].resolve('svg-a')
    await a
    // 别的什么把全局设置改成了 loose
    engine.initialize({ securityLevel: 'loose' })
    const b = r.render('graph TD\n  click A call bridge.invoke("x")', 'dark')
    await flush()
    engine.pending[1].resolve('svg-b')
    expect(await b).toEqual({ image: { url: 'blob:svg-b', width: 10, height: 20 } })
    expect(engine.log).toEqual(['init strict default', 'render graph TD\n  A-->B', 'init loose undefined', 'init strict dark', 'render graph TD\n  click A call bridge.invoke("x")'])
  })

  it('设了 strict 之后读回来不是 strict（mermaid 不认这个设置）：不画', async () => {
    const engine = fakeEngine()
    engine.initialize = (config) => {
      engine.site = { ...config, securityLevel: 'loose' }
    }
    const r = createRenderer(deps(engine))
    expect(await r.render('graph TD', 'default')).toEqual({ error: expect.stringMatching(/安全设置/) })
    expect(engine.pending).toHaveLength(0)
  })

  it('每张开画之前先让出主线程：一张画完到下一张之间不只是微任务（点「关闭」、打字能在中间处理），让出之后不要了的不画', async () => {
    const engine = fakeEngine()
    const r = createRenderer(deps(engine))
    const a = r.render('a', 'default')
    await microtasks()
    // 还没开画：先让出了一次
    expect(engine.log).toEqual([])
    await flush()
    expect(engine.log).toEqual(['init strict default', 'render a'])
    let want = true
    const b = r.render('b', 'default', () => want)
    engine.pending[0].resolve('A')
    await a
    await microtasks()
    expect(engine.log.filter((l) => l.startsWith('render'))).toEqual(['render a'])
    // 让出的这一下里关掉了（这块不在了）：不画
    want = false
    expect(await b).toBeNull()
    expect(engine.log.filter((l) => l.startsWith('render'))).toEqual(['render a'])
  })

  it('不受信任的内容：原文太长不交给 mermaid；上限更严的设置；和自己的内容分开缓存', async () => {
    const engine = fakeEngine()
    const r = createRenderer(deps(engine))
    const long = 'graph TD\n' + 'A-->B\n'.repeat(Math.ceil(UNTRUSTED.text / 6))
    expect(await r.render(long, 'default', undefined, true)).toEqual({ error: `Mermaid 图太大了，不画（最多 ${UNTRUSTED.text} 个字）` })
    expect(engine.log).toEqual([])
    // 同样长的放在自己的文件里照样画
    const own = r.render(long, 'default')
    await flush()
    expect(engine.site).toMatchObject({ securityLevel: 'strict', maxTextSize: TRUSTED.text, maxEdges: TRUSTED.edges })
    engine.pending[0].resolve('OWN')
    expect((await own)?.image?.url).toBe('blob:OWN')
    const small = r.render('graph TD', 'default', undefined, true)
    await flush()
    expect(engine.site).toMatchObject({ securityLevel: 'strict', maxTextSize: UNTRUSTED.text, maxEdges: UNTRUSTED.edges })
    engine.pending[1].resolve('U')
    expect((await small)?.image?.url).toBe('blob:U')
    expect(r.cached('graph TD', 'default', true)?.image?.url).toBe('blob:U')
    expect(r.cached('graph TD', 'default')).toBeUndefined()
  })

  it('一个一个画：前一张没画完，后一张不 initialize（initialize 是全局的）', async () => {
    const engine = fakeEngine()
    const r = createRenderer(deps(engine))
    const a = r.render('a', 'default')
    const b = r.render('b', 'dark')
    await flush()
    expect(engine.log).toEqual(['init strict default', 'render a'])
    engine.pending[0].resolve('A')
    await a
    await flush()
    expect(engine.log).toEqual(['init strict default', 'render a', 'init strict dark', 'render b'])
    engine.pending[1].resolve('B')
    expect((await b)?.image?.url).toBe('blob:B')
  })

  it('同样的原文 + 配色只画一次（画着的一起等，画好的直接给）；换了配色要再画', async () => {
    const engine = fakeEngine()
    const d = deps(engine)
    const r = createRenderer(d)
    const a1 = r.render('a', 'default')
    const a2 = r.render('a', 'default')
    await flush()
    engine.pending[0].resolve('A')
    expect(await a1).toBe(await a2)
    expect(r.cached('a', 'default')).toEqual({ image: { url: 'blob:A', width: 10, height: 20 } })
    expect(await r.render('a', 'default')).toEqual(await a1)
    expect(r.cached('a', 'dark')).toBeUndefined()
    const dark = r.render('a', 'dark')
    await flush()
    engine.pending[1].resolve('A-dark')
    expect((await dark)?.image?.url).toBe('blob:A-dark')
    expect(engine.log.filter((l) => l.startsWith('render'))).toHaveLength(2)
  })

  it('轮到它时已经不要了（接着打了字）：不画，给 null；有一个还要就画', async () => {
    const engine = fakeEngine()
    const r = createRenderer(deps(engine))
    const first = r.render('x', 'default')
    let want = true
    const typed = r.render('gr', 'default', () => want)
    const typed2 = r.render('gra', 'default', () => false)
    const shared = r.render('graph', 'default', () => false)
    const shared2 = r.render('graph', 'default', () => true)
    want = false
    await flush()
    engine.pending[0].resolve('X')
    await first
    expect(await typed).toBeNull()
    expect(await typed2).toBeNull()
    await flush()
    engine.pending[1].resolve('G')
    expect((await shared)?.image?.url).toBe('blob:G')
    expect(await shared2).toBe(await shared)
    expect(engine.log.filter((l) => l.startsWith('render'))).toEqual(['render x', 'render graph'])
  })

  it('画不出来、写不成图片：给原因（也缓存），之后的照样画', async () => {
    const engine = fakeEngine()
    let cleaned = 0
    const r = createRenderer(deps(engine, { cleanup: () => void cleaned++ }))
    const a = r.render('grph', 'default')
    const b = r.render('bad', 'default')
    const c = r.render('ok', 'default')
    await flush()
    engine.pending[0].reject(new Error('No diagram type detected matching given configuration for text: grph'))
    await flush()
    engine.pending[1].resolve('bad')
    await flush()
    engine.pending[2].resolve('C')
    expect(await a).toEqual({ error: expect.stringMatching(/^认不出是哪种图/) })
    expect(await b).toEqual({ error: 'Mermaid 画不出来：不是 SVG' })
    expect((await c)?.image?.url).toBe('blob:C')
    expect(r.cached('grph', 'default')).toEqual(await a)
    expect(cleaned).toBe(3)
  })

  it('加载不了：都说加载不了，不进缓存', async () => {
    const r = createRenderer(deps(fakeEngine(), { load: () => Promise.reject(new Error('404')) }))
    expect(await r.render('a', 'default')).toEqual({ error: 'Mermaid 没加载出来，图画不了' })
    expect(await r.render('b', 'dark')).toEqual({ error: 'Mermaid 没加载出来，图画不了' })
    expect(r.cached('a', 'default')).toBeUndefined()
  })

  it('缓存满了：扔掉最久没用的并 revoke；页面里还显示着的留着', async () => {
    const engine = fakeEngine()
    const d = deps(engine, { cacheSize: 2, inUse: (url) => url === 'blob:A' })
    const r = createRenderer(d)
    for (const s of ['a', 'b', 'c', 'd']) {
      const p = r.render(s, 'default')
      await flush()
      engine.pending.at(-1)!.resolve(s.toUpperCase())
      await p
    }
    // a 还显示着（留着），b、c 扔掉
    expect(d.revoked).toEqual(['blob:B', 'blob:C'])
    expect(r.cached('a', 'default')?.image?.url).toBe('blob:A')
    expect(r.cached('b', 'default')).toBeUndefined()
    expect(r.cached('d', 'default')?.image?.url).toBe('blob:D')
  })
})

describe('编辑区的 HTML 里去掉图（保存、记撤销都不带它）', () => {
  const code = '<div data-block="0" data-type="code-block" class="vditor-ir__node"><pre class="vditor-ir__marker--pre"><code class="language-mermaid">graph TD\n</code></pre>'
  const host = (attrs: string, img = '<img alt="Mermaid 图" draggable="false" src="blob:file:///a-b" width="10" height="20">'): string =>
    `<div class="${HOST}" contenteditable="false" ${attrs}>${img}</div>`

  it('去掉放图的元素（有图、没图、报错里有引号和尖括号），别的一个字不动', () => {
    const tail = '<span data-type="code-block-close-marker">```</span></div><p data-block="0">ss-mermaid 是 class="ss-mermaid" 的字</p>'
    for (const h of [host('data-state="ok"'), host('data-state="loading"', ''), host('data-state="failed" data-error="第 1 行 &quot;x&quot; &lt;img&gt; > <b>" style=""')])
      expect(stripMermaid(code + h + tail)).toBe(code + tail)
    // 预览里的原文（ss-mermaid-source）、没有图的 HTML 原样
    const preview = '<div class="language-mermaid"><code class="ss-mermaid-source">graph TD</code></div>'
    expect(stripMermaid(preview)).toBe(preview)
    expect(stripMermaid('<p>x</p>')).toBe('<p>x</p>')
  })

  it('正在离开的图（包了一层 LEAVING）连外面这一层一起去掉', () => {
    const tail = '<span data-type="code-block-close-marker">```</span></div>'
    const out = `<div class="${LEAVING}" contenteditable="false">${host('data-state="ok"')}</div>`
    expect(stripMermaid(code + out + tail)).toBe(code + tail)
    expect(stripMermaid(code + `<div class="${LEAVING}" contenteditable="false"></div>` + host('data-state="loading"', '') + tail)).toBe(code + tail)
  })

  it('Vditor 记撤销时（addCaret）也去掉', () => {
    const undo = { addCaret: (_v: unknown, focus: boolean) => `${code}${host('data-state="ok"')}<wbr>${focus}` }
    keepMermaidOutOfUndo(undo)
    expect(undo.addCaret({}, true)).toBe(`${code}<wbr>true`)
    keepMermaidOutOfUndo(null)
  })
})

describe('光标在画成图的 Mermaid 代码块里按方向键', () => {
  const src = 'graph TD\n  A-->B\n'
  it('代码最后一行按 ↓、最后按 → 到后面；↑ ← 照旧（到 ```mermaid 那一行）', () => {
    expect(diagramSide('ArrowDown', false, src, src.indexOf('A'))).toBe('after')
    expect(diagramSide('ArrowDown', false, src, 2)).toBeNull()
    expect(diagramSide('ArrowRight', false, src, src.length - 1)).toBe('after')
    expect(diagramSide('ArrowRight', false, src, 3)).toBeNull()
    expect(diagramSide('ArrowUp', false, src, 0)).toBeNull()
    expect(diagramSide('ArrowLeft', false, src, 0)).toBeNull()
  })
  it('```mermaid 那一行：↑、最开头（零宽空格后面）按 ← 到前面；↓ → 照旧', () => {
    const info = '​mermaid'
    expect(diagramSide('ArrowUp', true, info, 4)).toBe('before')
    expect(diagramSide('ArrowLeft', true, info, 1)).toBe('before')
    expect(diagramSide('ArrowLeft', true, info, 0)).toBe('before')
    expect(diagramSide('ArrowLeft', true, info, 2)).toBeNull()
    expect(diagramSide('ArrowDown', true, info, 1)).toBeNull()
    expect(diagramSide('ArrowRight', true, info, 8)).toBeNull()
  })
  it('从别的行进来：往下、往右进来的放到代码开头，往上、往左的放到最后', () => {
    expect(diagramEntered('ArrowDown')).toBe(true)
    expect(diagramEntered('ArrowRight')).toBe(true)
    expect(diagramEntered('ArrowUp')).toBe(false)
    expect(diagramEntered('ArrowLeft')).toBe(false)
    expect(diagramEntered('Enter')).toBeNull()
  })
})

// ---- 查找：用 Lute 画出编辑区，再在 Mermaid 代码块里放上图（和 watchMermaidEditor 放的一样），交给 collectBlocks ----

interface LuteEngine {
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  Md2VditorIRDOM(md: string): string
}
const LUTE_PATH = '../../node_modules/vditor/dist/js/lute/lute.min.js'
let lute: LuteEngine

beforeAll(async () => {
  await import(/* @vite-ignore */ LUTE_PATH)
  lute = (globalThis as unknown as { Lute: { New(): LuteEngine } }).Lute.New()
  lute.SetVditorCodeBlockPreview(false)
  lute.SetSanitize(true)
})

class FakeText {
  readonly nodeType = 3
  constructor(public data: string) {}
}
class FakeEl {
  readonly nodeType = 1
  childNodes: (FakeEl | FakeText)[] = []
  constructor(
    readonly tagName: string,
    readonly attrs: Record<string, string>
  ) {}
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null
  }
}
const VOID = new Set(['br', 'img', 'input', 'hr', 'wbr'])
const unescape = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
/** 够 Lute 画出来的 HTML 用的解析（属性值不带 >） */
function parse(html: string): FakeEl {
  const root = new FakeEl('PRE', { class: 'vditor-reset' })
  const stack = [root]
  for (const m of html.matchAll(/<(\/?)([a-zA-Z]+)([^>]*)>|([^<]+)/g)) {
    const top = stack[stack.length - 1]
    if (m[4] !== undefined) top.childNodes.push(new FakeText(unescape(m[4])))
    else if (m[1]) stack.pop()
    else {
      const el = new FakeEl(m[2].toUpperCase(), Object.fromEntries(Array.from(m[3].matchAll(/([\w-]+)="([^"]*)"/g), (a) => [a[1], unescape(a[2])])))
      top.childNodes.push(el)
      if (!VOID.has(m[2].toLowerCase())) stack.push(el)
    }
  }
  return root
}

describe('查找替换：画成图的 Mermaid 代码块', () => {
  const md = '开始写\n\n```mermaid\ngraph TD\n  A[开始] --> B\n```\n\n```js\nlet 开始 = 1\n```\n'
  const withHost = (html: string, state: string, img: boolean): string =>
    html.replace('</pre>', `</pre><div class="${HOST}" contenteditable="false" data-state="${state}" data-error="开始 有误">${img ? '<img alt="Mermaid 图" src="blob:x">' : ''}</div>`)

  it('原文照样找得到，平时藏着（当前匹配在这里时展开它）；图里没有字；别的代码块的原文一直看得见', () => {
    const blocks = collectBlocks(parse(withHost(lute.Md2VditorIRDOM(md), 'ok', true)) as never) as unknown as { text: string; hidden: FakeEl | null }[][]
    const texts = blocks.map((b) => textOf(b))
    expect(texts).toEqual(['开始写', 'graph TD\n  A[开始] --> B\n', 'let 开始 = 1\n'])
    const hiddenOf = (text: string): string | null | undefined => blocks.find((b) => textOf(b) === text)?.[0].hidden?.getAttribute('data-type')
    expect(hiddenOf('graph TD\n  A[开始] --> B\n')).toBe('code-block')
    expect(hiddenOf('let 开始 = 1\n')).toBeUndefined()
  })

  it('还在第一次画（原文也藏着）：一样；画不出来、没有图（原文看得见）：不展开', () => {
    const hiddenIn = (state: string, img: boolean): string | null | undefined =>
      (collectBlocks(parse(withHost(lute.Md2VditorIRDOM(md), state, img)) as never) as unknown as { text: string; hidden: FakeEl | null }[][])[1][0].hidden?.getAttribute('data-type')
    expect(hiddenIn('loading', false)).toBe('code-block')
    expect(hiddenIn('failed', true)).toBe('code-block')
    expect(hiddenIn('failed', false)).toBeUndefined()
  })
})
