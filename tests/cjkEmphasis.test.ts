// 中文标点旁边的加粗、斜体、删除线（#35）。
// 1. 构建时给 Lute 打的补丁（scripts/lute-cjk.mjs）：找不到要改的代码就报错；中日韩的字旁边 `这是**「重点」**内容` 这种显示成加粗（预览 Md2HTML、
//    编辑器 Md2VditorIRDOM、打字时重画 SpinVditorIRDOM）；别的文字和 CommonMark 一样（和 Vditor 自带的 Lute 一个字都不差）；_ 不放宽；
//    打开再保存原样不变、改一段别的段一个字节都不变（markdownBlocks、markdownBreaks 换上的函数照常）
// 2. ⌘B / ⌘I / ⌘D、「加粗」加在哪（markdownEmphasis.ts）：用 Vditor 自带的 Lute（和 GitHub 一样是 CommonMark 的规则）检查写出来的都显示成加粗等
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectFiles } from '../scripts/hot-bundle.mjs'
import { LUTE_LICENSE, LUTE_OUT, LUTE_SRC, patchLute, writePatchedLute } from '../scripts/lute-cjk.mjs'

interface LuteEngine {
  SetInlineMathAllowDigitAfterOpenMarker(allow: boolean): void
  SetVditorCodeBlockPreview(enable: boolean): void
  SetSanitize(enable: boolean): void
  Md2HTML(md: string): string
  Md2VditorIRDOM(md: string): string
  VditorIRDOM2Md(html: string): string
  SpinVditorIRDOM(html: string): string
}
interface LuteGlobal {
  New(): LuteEngine
  Sanitize(html: string): string
}
type LineCell = { ch: string; fixed: boolean } | null

const ROOT = join(__dirname, '..')
const STOCK_SOURCE = readFileSync(join(ROOT, LUTE_SRC), 'utf8')

/** lute.min.js 不是模块：在单独的上下文里执行，取出它挂上的 Lute（两份互不影响） */
function run(source: string): LuteGlobal {
  const ctx = createContext({ console, TextDecoder, TextEncoder, setTimeout, clearTimeout })
  runInContext(source, ctx)
  return (ctx as unknown as { Lute: LuteGlobal }).Lute
}

/** 和编辑器、预览一样的设置（markdownBreaks.test.ts 同款） */
function engine(L: LuteGlobal): LuteEngine {
  const lute = L.New()
  lute.SetInlineMathAllowDigitAfterOpenMarker(true)
  lute.SetVditorCodeBlockPreview(false)
  lute.SetSanitize(true)
  return lute
}

const R = '../src/renderer/src/components/workspace/'
/** 动态导入渲染层模块（路径不是字面量：渲染层文件不属于 tsconfig.node.json 的类型检查范围） */
const load = async (path: string): Promise<any> => import(R + path)

let Stock: LuteGlobal
let Patched: LuteGlobal
let stock: LuteEngine
let patched: LuteEngine
let emphasisSpan: (cells: readonly LineCell[], start: number, end: number) => { start: number; end: number } | null

beforeAll(async () => {
  Stock = run(STOCK_SOURCE)
  Patched = run(patchLute(STOCK_SOURCE))
  stock = engine(Stock)
  patched = engine(Patched)
  ;({ emphasisSpan } = await load('markdownEmphasis'))
})

const EMPHASIS = /<(strong|em|del|s)>/

describe('构建时打补丁（scripts/lute-cjk.mjs）', () => {
  const FLANKING = 'ag=!aa&&(!ab||ac||ad);ah=!ac&&(!ad||aa||ab);'

  it('只改 scanDelims 的那一句，别的一个字都不动', () => {
    const out = patchLute(STOCK_SOURCE)
    expect(out).not.toContain(FLANKING)
    expect(out).toContain('ag=!aa&&(!ab||ac||ad||((42===d||126===d)&&(m>=4352&&m<=4607||')
    const at = STOCK_SOURCE.indexOf(FLANKING)
    const body = out.slice(out.indexOf('\n') + 1)
    expect(body.slice(0, at)).toBe(STOCK_SOURCE.slice(0, at))
    expect(body.slice(-(STOCK_SOURCE.length - at - FLANKING.length))).toBe(STOCK_SOURCE.slice(at + FLANKING.length))
  })

  it('升级 Vditor 后找不到要改的代码、不止一处、不在 scanDelims 里：报错', () => {
    expect(() => patchLute(STOCK_SOURCE.replace(FLANKING, FLANKING.replace('ag=', 'ag =')))).toThrow(/scanDelims/)
    expect(() => patchLute(STOCK_SOURCE + FLANKING)).toThrow(/出现了 2 次/)
    expect(() => patchLute(STOCK_SOURCE.replace('ac=F.IsUnicodeWhitespace(m);', 'ac=F.IsUnicodeWhitespace(n);'))).toThrow(/scanDelims/)
    expect(() => patchLute('')).toThrow(/scanDelims/)
  })

  it('writePatchedLute 写到 public/lute/（不是 public/vditor/），许可证一起复制过去，内容没变不重写；node_modules 里的那份坏了就报错', () => {
    expect(LUTE_OUT).toBe('src/renderer/public/lute/lute.min.js')
    // 木兰宽松许可证（第 4 条：分发时附上许可证）
    expect(readFileSync(join(ROOT, LUTE_LICENSE), 'utf8')).toContain('Mulan Permissive Software License，Version 2')
    const root = mkdtempSync(join(tmpdir(), 'lute-cjk-'))
    try {
      const src = join(root, LUTE_SRC)
      mkdirSync(dirname(src), { recursive: true })
      mkdirSync(dirname(join(root, LUTE_LICENSE)), { recursive: true })
      writeFileSync(join(root, LUTE_LICENSE), 'license text')
      const fake = `x.prototype.scanDelims=function KO(b,c,d,e){aa=F.IsUnicodeWhitespace(n);ab=K.IsPunct(n)||K.IsSymbol(n);ac=F.IsUnicodeWhitespace(m);ad=K.IsPunct(m)||K.IsSymbol(m);${FLANKING}}`
      writeFileSync(src, fake)
      const out = writePatchedLute(root)
      expect(out).toBe(join(root, LUTE_OUT))
      expect(readFileSync(out, 'utf8')).toBe(patchLute(fake))
      expect(readFileSync(join(dirname(out), 'LICENSE'), 'utf8')).toBe('license text')
      writeFileSync(src, 'function nothing(){}')
      expect(() => writePatchedLute(root)).toThrow(/scanDelims/)
      // 报错时不动已经生成的
      expect(readFileSync(out, 'utf8')).toBe(patchLute(fake))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('构建出来的 out/renderer/lute/ 进热更新包（out/renderer/vditor/ 不进）', () => {
    const out = mkdtempSync(join(tmpdir(), 'lute-cjk-out-'))
    try {
      for (const f of ['main/index.js', 'preload/index.js', 'renderer/index.html', 'renderer/lute/LICENSE', 'renderer/lute/lute.min.js', 'renderer/vditor/dist/js/lute/lute.min.js']) {
        mkdirSync(dirname(join(out, f)), { recursive: true })
        writeFileSync(join(out, f), f)
      }
      expect(collectFiles(out).map((f) => f.path)).toEqual(['main/index.js', 'preload/index.js', 'renderer/index.html', 'renderer/lute/LICENSE', 'renderer/lute/lute.min.js'])
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

// 中日韩的字旁边，CommonMark（Vditor 自带的 Lute、GitHub）显示成星号的
const CJK_CASES: [md: string, tag: 'strong' | 'em' | 's', inner: string][] = [
  ['这是**「重点」**内容', 'strong', '「重点」'],
  ['**「重点」**内容', 'strong', '「重点」'],
  ['**重点：**说明', 'strong', '重点：'],
  ['这是**（注）**', 'strong', '（注）'],
  ['*斜体，*后文', 'em', '斜体，'],
  ['~~删除。~~后文', 's', '删除。'],
  ['他说**“你好”**然后', 'strong', '“你好”'],
  ['这是**"引号"**内容', 'strong', '"引号"'],
  ['***重点：***说明', 'strong', '重点：'],
  ['**重点：**說明', 'strong', '重点：'],
  ['**重点：**カタカナ', 'strong', '重点：'],
  ['**重点：**한국어', 'strong', '重点：'],
  ['**重点：**𠀀', 'strong', '重点：'],
  ['**重点：**Ａ全角', 'strong', '重点：'],
  ['**$x$**内容', 'strong', ''],
  ['**`code`**内容', 'strong', '']
]

describe('打过补丁的 Lute：中日韩的字旁边的标点不打断加粗等', () => {
  it('Vditor 自带的显示成星号；打过补丁的预览（Md2HTML）里是加粗、斜体、删除线', () => {
    for (const [md, tag] of CJK_CASES) {
      expect(stock.Md2HTML(md), md).not.toMatch(EMPHASIS)
      expect(patched.Md2HTML(md), md).toContain(`<${tag === 's' ? 'del' : tag}>`)
    }
  })

  it('编辑器里（Md2VditorIRDOM）也是，转回 Markdown 原样不变', () => {
    for (const [md, tag, inner] of CJK_CASES) {
      const ir = patched.Md2VditorIRDOM(md)
      expect(ir, md).toContain(`data-type="${tag}"`)
      if (inner) expect(ir, md).toContain(`>${inner.replace(/"/g, '&quot;')}</${tag}>`)
      expect(patched.VditorIRDOM2Md(ir), md).toBe(`${md}\n`)
    }
  })

  it('打字时（SpinVditorIRDOM）：打完 **重点：** 接着打字，加粗不会变回星号', () => {
    const node = (inner: string, close = '**'): string =>
      `<span data-type="strong" class="vditor-ir__node"><span class="vditor-ir__marker vditor-ir__marker--bi">**</span><strong data-newline="1">${inner}</strong><span class="vditor-ir__marker vditor-ir__marker--bi">${close}</span></span>`
    // 浏览器把接着打的字放进结尾的 ** 里
    const typed = [
      `<p data-block="0">最后一段${node('重点：', '**说<wbr>')}</p>`,
      `<p data-block="0">最后一段${node('重点：')}说<wbr></p>`,
      // 在加粗前面打字
      `<p data-block="0">这是<wbr>${node('「重点」')}后</p>`
    ]
    for (const html of typed) {
      expect(stock.SpinVditorIRDOM(html), html).not.toContain('data-type="strong"')
      const out = patched.SpinVditorIRDOM(html)
      expect(out, html).toContain('data-type="strong"')
      expect(out).toContain('<wbr>')
    }
    expect(patched.VditorIRDOM2Md(patched.SpinVditorIRDOM(typed[0]))).toBe('最后一段**重点：**说\n')
  })

  it('_ 不放宽，英文等别的文字照 CommonMark', () => {
    for (const md of ['这是__「重点」__内容', '这是_「重点」_内容', '变量my_var：值', 'English **"quoted"**text', 'a**"b"**c', '这是**"quoted"**text', 'а**«б»**в']) {
      expect(patched.Md2HTML(md), md).toBe(stock.Md2HTML(md))
      expect(patched.Md2HTML(md), md).not.toMatch(EMPHASIS)
    }
  })

  it('全局的 Lute.Sanitize（markdownBlocks.ts 用）照常', () => {
    const html = '<div onclick="x()">a</div><script>x()</script><details open>b</details>'
    expect(Patched.Sanitize(html)).toBe(Stock.Sanitize(html))
  })
})

// CommonMark 规范「强调」一节和 GFM 删除线的例子（英文等），加上中日韩旁边不是标点、两边有空格的：打过补丁的和自带的一个字都不差
const SAME = [
  '*foo bar*', 'a * foo bar*', 'a*"foo"*', '* a *', 'foo*bar*', '5*6*78', '_foo bar_', '_ foo bar_', 'a_"foo"_', 'foo_bar_', '5_6_78',
  'пристаням_стремятся_', 'aa_"bb"_cc', 'foo-_(bar)_', '_foo*', '*foo bar *', '*foo bar\n*', '*(*foo)', '*(*foo*)*', '*foo*bar', '_foo bar _',
  '_(_foo)', '_(_foo_)_', '_foo_bar', '_пристаням_стремятся', '_foo_bar_baz_', '_(bar)_.', '**foo bar**', '** foo bar**', 'a**"foo"**',
  'foo**bar**', '__foo bar__', '__ foo bar__', '__\nfoo bar__', 'a__"foo"__', 'foo__bar__', '5__6__78', 'пристаням__стремятся__',
  '__foo, __bar__, baz__', 'foo-__(bar)__', '**foo bar **', '**(**foo)', '*(**foo**)*',
  '**Gomphocarpus (*Gomphocarpus physocarpus*, syn.\n*Asclepias physocarpa*)**', '**foo "*bar*" foo**', '**foo**bar', '__foo bar __',
  '__(__foo)', '_(__foo__)_', '__foo__bar', '__пристаням__стремятся', '__foo__bar__baz__', '__(bar)__.', '*foo [bar](/url)*', '*foo\nbar*',
  '_foo __bar__ baz_', '_foo _bar_ baz_', '__foo_ bar_', '*foo *bar**', '*foo **bar** baz*', '*foo**bar**baz*', '*foo**bar*', '***foo** bar*',
  '*foo **bar***', '*foo**bar***', 'foo***bar***baz', 'foo******bar*********baz', '*foo **bar *baz* bim** bop*', '*foo [*bar*](/url)*',
  '** is not an empty emphasis', '**** is not an empty strong emphasis', '**foo [bar](/url)**', '**foo\nbar**', '__foo _bar_ baz__',
  '__foo __bar__ baz__', '____foo__ bar__', '**foo **bar****', '**foo *bar* baz**', '**foo*bar*baz**', '***foo* bar**', '**foo *bar***',
  '**foo *bar **baz**\nbim* bop**', '**foo [*bar*](/url)**', '__ is not an empty emphasis', '____ is not an empty strong emphasis', 'foo ***',
  'foo *\\**', 'foo *_*', 'foo *****', 'foo **\\***', 'foo **_**', '**foo*', '*foo**', '***foo**', '****foo*', '**foo***', '*foo****', 'foo ___',
  'foo _\\__', 'foo _*_', 'foo _____', 'foo __\\___', 'foo __*__', '__foo_', '_foo__', '___foo__', '____foo_', '__foo___', '_foo____', '**foo**',
  '*_foo_*', '__foo__', '_*foo*_', '****foo****', '____foo____', '******foo******', '***foo***', '_____foo_____', '*foo _bar* baz_',
  '*foo __bar *baz bim__ bam*', '**foo **bar baz**', '*foo *bar baz*', '*[bar*](/url)', '_foo [bar_](/url)', '*<img src="foo" title="*"/>',
  '**<a href="**">', '__<a href="__">', '*a `*`*', '_a `_`_', '**a<http://foo.bar/?q=**>', '__a<http://foo.bar/?q=__>',
  '~~Hi~~ Hello, ~there~ world!', 'This ~~has a\n\nnew paragraph~~.', 'This will ~~~not~~~ strike.', 'a~~b~~c', 'a ~~"b"~~c', '**Note:** text',
  '中文**加粗**中文', '**加粗**中文', '中文*斜体*中文', '中文~~删除~~中文', '中文 **「重点」** 中文', '前文**重点。**', '「**重点**」内容', '**重点**：说明',
  '这是（**注**）', '*斜体*，后文', '~~删除~~。后文', '——**重点**——', '1. **第一步：**\n2. 第二步', '> **注意：** 说明', '| **表头：** |\n| - |\n| x |'
]

describe('别的文字和 Vditor 自带的一样', () => {
  it('预览（Md2HTML）、编辑器（Md2VditorIRDOM）一个字都不差', () => {
    for (const md of SAME) {
      expect(patched.Md2HTML(md), md).toBe(stock.Md2HTML(md))
      expect(patched.Md2VditorIRDOM(md), md).toBe(stock.Md2VditorIRDOM(md))
    }
  })
})

describe('打开再保存（markdownBlocks、markdownBreaks 换上的函数，打过补丁的 Lute）', () => {
  const DOC = [
    '# 第三次作业',
    '',
    '这是**「重点」**内容，**重点：**说明。',
    '第二行（两个空格的硬换行）  ',
    '第三行*斜体，*后文',
    '',
    '- **第一项：**内容',
    '- ~~删除。~~后文',
    '',
    '| 题号 | **答案：**说明 |',
    '|---|---|',
    '| 1 | 这是**（注）** |',
    '',
    'English **"quoted"**text 还是星号。',
    '',
    '最后一段。',
    ''
  ].join('\n')

  let open: (md: string, html?: string) => { ir: string; save: (html: string) => string }
  let topBlocks: (html: string) => string[]
  beforeAll(async () => {
    const { keepSourceBlocks, topBlocks: blocks } = await load('markdownBlocks')
    const { keepHardBreaks } = await load('markdownBreaks')
    topBlocks = blocks
    // html：打开时的编辑区（传了别的就不走「没改」的捷径）
    open = (md, html) => {
      const lute = engine(Patched)
      keepHardBreaks(lute, md)
      const ir = lute.Md2VditorIRDOM(md).replace(/<br \/>/g, '<br>')
      return { ir, save: keepSourceBlocks(lute, md, html ?? ir) }
    }
  })

  it('编辑器里显示成加粗等，没改就原样保存（文件里的字一个都不改）', () => {
    const { ir, save } = open(DOC)
    expect(ir.match(/data-type="(strong|em|s)"/g)).toHaveLength(7)
    expect(save(ir)).toBe(DOC)
    // 不走「没改」的捷径，一块一块拼出来也一样
    expect(open(DOC, '<p data-block="0">别的</p>').save(ir)).toBe(DOC)
  })

  it('改了一段：只有这一段变了，别的块一个字节都不变', () => {
    const { ir, save } = open(DOC)
    const blocks = topBlocks(ir)
    const k = blocks.findIndex((b) => b.includes('最后一段'))
    const edited = blocks.map((b, i) => (i === k ? b.replace('最后一段', '最后一段，改了') : b)).join('')
    expect(save(edited)).toBe(DOC.replace('最后一段', '最后一段，改了'))
    const j = blocks.findIndex((b) => b.includes('这是'))
    const first = blocks.map((b, i) => (i === j ? b.replace('说明。', '说明，改了。') : b)).join('')
    expect(save(first)).toBe(DOC.replace('说明。', '说明，改了。'))
  })
})

/** 这一行的字（每个码位一格；fixed 的是 ** 等标记） */
/** Vditor 放在编辑区里的零宽空格 */
const Z = String.fromCharCode(0x200b)
const cells = (line: string, fixed = ''): LineCell[] => [...line].map((ch, i) => ({ ch, fixed: fixed[i] === '#' }))

/** 选中 line 里的 sel（第一处），按 ⌘B 等用 marker 包上：返回写出的这一行，加不上时返回 null */
function apply(line: string, sel: string, marker: string, fixed = ''): string | null {
  const chars = [...line]
  const start = [...line.slice(0, line.indexOf(sel))].length
  const end = start + [...sel].length
  const span = emphasisSpan(cells(line, fixed), start, end)
  if (!span) return null
  return chars.slice(0, span.start).join('') + marker + chars.slice(span.start, span.end).join('') + marker + chars.slice(span.end).join('')
}

describe('⌘B 等加在哪（markdownEmphasis.ts）', () => {
  // [这一行, 选中的, 标记, 写出的]
  const MOVED: [string, string, string, string][] = [
    ['这是「重点」内容', '「重点」', '**', '这是「**重点**」内容'],
    ['「重点」内容', '「重点」', '**', '「**重点**」内容'],
    ['内容「重点」内容', '「重点」', '**', '内容「**重点**」内容'],
    ['重点：说明', '重点：', '**', '**重点**：说明'],
    ['这是（注）', '（注）', '**', '这是（**注**）'],
    ['这是（注）后文', '（注）', '**', '这是（**注**）后文'],
    ['斜体，后文', '斜体，', '*', '*斜体*，后文'],
    ['删除。后文', '删除。', '~~', '~~删除~~。后文'],
    ['他说“你好”然后', '“你好”', '**', '他说“**你好**”然后'],
    ['English "quoted"text', '"quoted"', '**', 'English "**quoted**"text'],
    ['温度℃后文', '温度℃', '**', '**温度**℃后文'],
    ['这是「重点」。', '「重点」', '**', '这是「**重点**」。'],
    ['值为-1的数', '-1', '**', '值为-**1**的数'],
    ['这是「「重点」」内容', '「「重点」」', '**', '这是「「**重点**」」内容']
  ]
  // 本来就能显示的：不动
  const KEPT: [string, string, string][] = [
    ['前文重点。', '重点。', '**'],
    ['Note: text', 'Note:', '**'],
    ['a 「重点」 b', '「重点」', '**'],
    ['注意：说明', '注意：说明', '**'],
    ['🎉完成了', '🎉完成', '**'],
    ['这是重点内容', '重点', '**'],
    ['「重点」', '「重点」', '**'],
    ['（「重点」）', '「重点」', '*'],
    ['用 ✓ 表示', '✓', '**'],
    ['a ？！ b', '？！', '~~']
  ]

  it('会显示成星号时两头的标点都挪到外面，写出来的哪里都是加粗等（CommonMark）', () => {
    for (const [line, sel, marker, want] of MOVED) {
      const naive = line.replace(sel, `${marker}${sel}${marker}`)
      expect(stock.Md2HTML(naive), naive).not.toMatch(EMPHASIS)
      expect(apply(line, sel, marker), line).toBe(want)
      expect(stock.Md2HTML(want), want).toMatch(EMPHASIS)
    }
  })

  it('本来就能显示的不动', () => {
    for (const [line, sel, marker] of KEPT) {
      const naive = line.replace(sel, `${marker}${sel}${marker}`)
      expect(apply(line, sel, marker), line).toBe(naive)
      expect(stock.Md2HTML(naive), naive).toMatch(EMPHASIS)
    }
  })

  it('只选中了标点、挪出去就空了：加不上（给提示）', () => {
    for (const [line, sel] of [['用✓表示', '✓'], ['？！后文', '？！'], ['这是「」内容', '「」'], ['前文：后文', '：'], ['这是「 」内容', '「 」'], ['前文？ 后文', '？ ']])
      expect(apply(line, sel, '**'), line).toBeNull()
  })

  it('旁边是加粗等的标记（* _ ~）：和新加的连成一串、Lute 不当标点，不算能显示的一边，标点挪到外面', () => {
    // [这一行, 标记（# 是 fixed 的字）, 选中的, 标记, 写出的, 选中的那几个字显示成]
    const NEAR: [string, string, string, string, string, string][] = [
      ['**粗**「重点」', '## ##', '「重点」', '**', '**粗**「**重点**」', '<strong>重点</strong>'],
      ['~~删~~「重点」', '## ##', '「重点」', '**', '~~删~~「**重点**」', '<strong>重点</strong>'],
      ['**粗**「重点」', '## ##', '「重点」', '~~', '**粗**「~~重点~~」', '<del>重点</del>'],
      ['~~删~~「重点」', '## ##', '「重点」', '~~', '~~删~~「~~重点~~」', '<del>重点</del>'],
      ['*斜*「重点」', '# #', '「重点」', '**', '*斜*「**重点**」', '<strong>重点</strong>'],
      ['__粗__「重点」', '## ##', '「重点」', '**', '__粗__「**重点**」', '<strong>重点</strong>'],
      ['「重点」**粗**', '    ## ##', '「重点」', '**', '「**重点**」**粗**', '<strong>重点</strong>'],
      // 文字里的 *（不是标记）也一样
      ['x*「重点」', '', '「重点」', '**', 'x*「**重点**」', '<strong>重点</strong>']
    ]
    for (const [line, fixed, sel, marker, want, html] of NEAR) {
      expect(apply(line, sel, marker, fixed), line).toBe(want)
      expect(stock.Md2HTML(want), want).toContain(html)
      expect(patched.Md2HTML(want), want).toContain(html)
    }
    // 挪之前 GitHub（Vditor 自带的 Lute）、应用里都显示不出来的
    for (const naive of ['**粗****「重点」**', '~~删~~**「重点」**', '**粗**~~「重点」~~', '*斜***「重点」**', 'x***「重点」**']) {
      expect(stock.Md2HTML(naive), naive).not.toContain('<strong>「重点」</strong>')
      expect(stock.Md2HTML(naive), naive).not.toContain('<del>「重点」</del>')
    }
  })

  it('两头选中的空白不加进去：标记加在空白里面（`这是**重点 **内容` 哪里都显示成星号）', () => {
    // [这一行, 选中的, 标记, 写出的]
    const TRIMMED: [string, string, string, string][] = [
      ['这是「重点」 内容', '「重点」 ', '**', '这是「**重点**」 内容'],
      ['这是 「重点」内容', ' 「重点」', '**', '这是 「**重点**」内容'],
      ['这是「 重点」内容', '「 重点」', '**', '这是「 **重点**」内容'],
      ['这是重点 内容', '重点 ', '**', '这是**重点** 内容'],
      ['这是 重点 内容', ' 重点 ', '~~', '这是 ~~重点~~ 内容'],
      ['这是重点　内容', '重点　', '*', '这是*重点*　内容'],
      ['a 「重点」 b', ' 「重点」 ', '**', 'a **「重点」** b']
    ]
    for (const [line, sel, marker, want] of TRIMMED) {
      const naive = line.replace(sel, `${marker}${sel}${marker}`)
      expect(stock.Md2HTML(naive), naive).not.toMatch(EMPHASIS)
      expect(apply(line, sel, marker), line).toBe(want)
      expect(stock.Md2HTML(want), want).toMatch(EMPHASIS)
    }
    // 只选中了空白：照旧交给 Vditor
    expect(emphasisSpan(cells('a  b'), 1, 3)).toEqual({ start: 1, end: 3 })
  })

  it('零宽空格不算字；换行（<br>）、行首行尾算能显示的一边', () => {
    // Vditor 放在编辑区里的零宽空格
    expect(apply(`这是${Z}「重点」${Z}内容`, '「重点」', '**')).toBe(`这是${Z}「**重点**」${Z}内容`)
    expect(apply(`这是「重点」${Z}`, '「重点」', '**')).toBe(`这是「**重点**」${Z}`)
    expect(apply(`${Z}「重点」内容`, '「重点」', '**')).toBe(`${Z}「**重点**」内容`)
    expect(apply(`${Z}「重点」`, '「重点」', '**')).toBe(`${Z}**「重点」**`)
    const br: LineCell[] = [...cells('第一行'), null, ...cells('「重点」'), null, ...cells('后文')]
    expect(emphasisSpan(br, 4, 8)).toEqual({ start: 4, end: 8 })
    expect(emphasisSpan(cells('「重点」'), 0, 4)).toEqual({ start: 0, end: 4 })
  })

  it('** 等标记、行内代码里的字挪不出去：挪到它们那里为止', () => {
    // 选中 「**重点**」 再 ⌘I：「 」挪出去，** 留着（# 是 fixed 的字）
    expect(apply('这是「**重点**」内容', '「**重点**」', '*', '   ##  ##')).toBe('这是「***重点***」内容')
    // 只有标记：不挪
    expect(apply('这是**重点**内容', '**重点**', '*', '  ##  ##')).toBe('这是***重点***内容')
  })

  it('码位不是 UTF-16 的一个单位（𠀀、🎉）', () => {
    expect(apply('𠀀「重点」𠀀', '「重点」', '**')).toBe('𠀀「**重点**」𠀀')
    expect(apply('完成🎉后文', '完成🎉', '**')).toBe('**完成**🎉后文')
  })
})

describe('加载 Lute（lute.ts）：先加载打过补丁的，加载不了用 Vditor 自带的，用 Vditor 之前都等它', () => {
  interface FakeScript {
    src: string
    id: string
    onload?: () => void
    onerror?: () => void
    remove(): void
  }
  /** 'lute'：加载好、挂上了 Lute；'empty'：加载了但没有 Lute（执行出错）；'error'：加载失败（文件没有） */
  type Result = 'lute' | 'empty' | 'error'

  /** 假的 document：加进 <head> 的 <script> 过一会儿按 result(src) 加载好或失败 */
  async function setup(result: (src: string) => Result): Promise<{ scripts: FakeScript[]; mod: any; md2html: ReturnType<typeof vi.fn>; seen: (string | null)[] }> {
    const scripts: FakeScript[] = []
    const win: { Lute?: unknown } = {}
    const byId = (id: string): FakeScript | null => scripts.find((s) => s.id === id) ?? null
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', {
      getElementById: byId,
      createElement: (): FakeScript => {
        const s: FakeScript = { src: '', id: '', remove: () => void scripts.splice(scripts.indexOf(s), 1) }
        return s
      },
      head: {
        appendChild: (s: FakeScript) => {
          scripts.push(s)
          setTimeout(() => {
            const r = result(s.src)
            if (r === 'error') return s.onerror?.()
            if (r === 'lute') win.Lute = { New: () => ({}) }
            s.onload?.()
          }, 5)
        }
      }
    })
    // Vditor.md2html 被调用时带 vditorLuteScript 这个 id 的是哪个脚本（Vditor 看到它就不再加载、直接用 Lute）
    const seen: (string | null)[] = []
    const md2html = vi.fn(async (md: string) => {
      seen.push(byId('vditorLuteScript')?.src ?? null)
      return `<p>${md}</p>`
    })
    vi.doMock('vditor', () => ({ default: { md2html } }))
    vi.doMock('react', () => ({ useEffect: () => {}, useState: (v: unknown) => [v, () => {}] }))
    return { scripts, mod: await load('lute'), md2html, seen }
  }

  beforeEach(() => {
    vi.resetModules()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('vditor')
    vi.doUnmock('react')
    vi.restoreAllMocks()
  })

  it('打过补丁的加载好了才调 Vditor.md2html；同时要几次也只加载一次', async () => {
    const { scripts, mod, md2html, seen } = await setup(() => 'lute')
    expect(await Promise.all([mod.md2html('一', {}), mod.md2html('二', {})])).toEqual(['<p>一</p>', '<p>二</p>'])
    expect(md2html).toHaveBeenCalledTimes(2)
    expect(seen).toEqual(['./lute/lute.min.js', './lute/lute.min.js'])
    expect(scripts.map((s) => [s.id, s.src])).toEqual([['vditorLuteScript', './lute/lute.min.js']])
    expect(console.warn).not.toHaveBeenCalled()
  })

  for (const broken of ['error', 'empty'] as const)
    it(`打过补丁的那份${broken === 'error' ? '没有（加载失败）' : '执行了却没有 Lute'}：改用 Vditor 自带的，编辑器照样能打开`, async () => {
      const { scripts, mod, seen } = await setup((src) => (src.startsWith('./lute/') ? broken : 'lute'))
      await mod.md2html('一', {})
      expect(seen).toEqual(['./vditor/dist/js/lute/lute.min.js'])
      expect(scripts.map((s) => [s.id, s.src])).toEqual([['vditorLuteScript', './vditor/dist/js/lute/lute.min.js']])
      expect(console.warn).toHaveBeenCalled()
    })

  it('两份都加载不了：照样往下走（交给 Vditor 自己加载、报错），不留下没加载好的 <script>', async () => {
    const { scripts, mod, md2html } = await setup(() => 'error')
    await expect(mod.loadLute()).resolves.toBeUndefined()
    expect(scripts).toEqual([])
    await mod.md2html('一', {})
    expect(md2html).toHaveBeenCalledTimes(1)
  })

  it('Vditor 已经加载过（有这个 id 了）：不再加载', async () => {
    const { scripts, mod } = await setup(() => 'lute')
    scripts.push({ src: './vditor/dist/js/lute/lute.min.js', id: 'vditorLuteScript', remove: () => {} })
    await mod.loadLute()
    expect(scripts).toHaveLength(1)
  })
})
