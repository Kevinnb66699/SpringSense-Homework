// AI 一键订正（渲染进程）：应用一处订正（编辑器里 / 磁盘上、在当时的内容里重新找、换行、出错、同一个文件的一处一处来）、按文件分组和计数、原来那一段里改掉的字、一键订正这一节的各个状态
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConfigProvider } from 'antd'
import type { FileContent } from '@shared/types'
import AiFixSection, { type AiFixSectionProps } from '../../src/renderer/src/components/workspace/AiFixSection'
import { applyFixChange, fixCounts, groupChanges, removedSegments, serially, type FixTarget } from '../../src/renderer/src/hooks/aiFixChanges'
import type { FixChange } from '../../src/renderer/src/store/aiFix'
import { lightTheme } from '../../src/renderer/src/theme'

/** 假的编辑器和磁盘：editor 里有的文件算开着编辑器（null = 开着、编辑器还没准备好又有没保存的修改） */
function target(disk: Record<string, string | Uint8Array>, editor: Record<string, string | null> = {}) {
  const writes: { path: string; content: string }[] = []
  const t: FixTarget = {
    inEditor(path, find, replace) {
      if (!(path in editor)) return 'closed'
      const cur = editor[path]
      if (cur === null) return 'busy'
      const i = cur.indexOf(find)
      if (i < 0 || cur.indexOf(find, i + 1) >= 0) return 'stale'
      editor[path] = cur.slice(0, i) + replace + cur.slice(i + find.length)
      return 'ok'
    },
    async read(path): Promise<FileContent> {
      const c = disk[path]
      if (c === undefined) throw new Error('文件不存在或已被删除')
      return typeof c === 'string' ? { kind: 'text', content: c } : { kind: 'binary', size: c.length }
    },
    async write(path, content) {
      if (path.includes('readonly')) throw new Error('EACCES: permission denied')
      writes.push({ path, content })
      disk[path] = content
    }
  }
  return { t, disk, editor, writes }
}

const change = (p: Partial<FixChange> & Pick<FixChange, 'id' | 'file' | 'find' | 'text'>): FixChange => ({
  replace: p.text,
  reason: '',
  before: '',
  after: '',
  status: 'pending',
  error: null,
  inEditor: false,
  ...p
})

describe('应用一处订正', () => {
  it('开着编辑器：改到编辑器里，不碰磁盘；编辑器里找不到原文时是「内容已经变了」；编辑器还没准备好时说一声', async () => {
    const { t, editor, writes } = target({ 'a/x.md': '第一段。\n' }, { 'a/x.md': '第一段。\n刚打的字\n', 'a/y.md': null })
    expect(await applyFixChange(t, { file: 'a/x.md', find: '第一段。', text: '第一段（订正）。' })).toEqual({ kind: 'applied', inEditor: true })
    expect(editor['a/x.md']).toBe('第一段（订正）。\n刚打的字\n')
    expect(await applyFixChange(t, { file: 'a/x.md', find: '第一段。', text: 'x' })).toEqual({ kind: 'stale' })
    expect(await applyFixChange(t, { file: 'a/y.md', find: 'a', text: 'b' })).toEqual({ kind: 'failed', message: '编辑器还没准备好，稍等一下再点「应用」' })
    expect(writes).toEqual([])
  })

  it('没开着：读出磁盘上的文件，在现在的内容里找（前面应用过的挪动了位置也行），\\r\\n 的文件照样是 \\r\\n；找不到、不止一处、不是文本时不写', async () => {
    const { t, disk, writes } = target({ 'a/notes.txt': 'line one\r\nline two\r\nline two b\r\n', 'a/pic.png': new Uint8Array([0]) })
    expect(await applyFixChange(t, { file: 'a/notes.txt', find: 'line one\n', text: '第 0 行\nline one\n' })).toEqual({ kind: 'applied', inEditor: false })
    expect(await applyFixChange(t, { file: 'a/notes.txt', find: 'line two b', text: 'line 2b' })).toEqual({ kind: 'applied', inEditor: false })
    expect(disk['a/notes.txt']).toBe('第 0 行\r\nline one\r\nline two\r\nline 2b\r\n')
    expect(await applyFixChange(t, { file: 'a/notes.txt', find: 'line', text: 'x' })).toEqual({ kind: 'stale' })
    expect(await applyFixChange(t, { file: 'a/notes.txt', find: 'line two b', text: 'x' })).toEqual({ kind: 'stale' })
    expect(await applyFixChange(t, { file: 'a/pic.png', find: 'a', text: 'b' })).toEqual({ kind: 'stale' })
    expect(writes).toHaveLength(2)
  })

  it('读不了、写不了：说为什么（可以再点一次）', async () => {
    const { t } = target({ 'a/readonly.md': 'abc' })
    expect(await applyFixChange(t, { file: 'a/gone.md', find: 'a', text: 'b' })).toEqual({ kind: 'failed', message: '文件不存在或已被删除' })
    expect(await applyFixChange(t, { file: 'a/readonly.md', find: 'b', text: 'B' })).toEqual({ kind: 'failed', message: '没能保存：EACCES: permission denied' })
  })

  it('同一个文件的几处很快地接连应用：一处一处来，后一处在前一处写完之后才读，都改上了；别的文件不用等；前一处失败了也接着来', async () => {
    const { t, disk } = target({ 'a/x.md': '一。二。三。', 'a/y.md': '四。' })
    // 写文件要等一会儿（主进程里排队等工作区锁）；读马上就好
    const order: string[] = []
    const slow: FixTarget = {
      ...t,
      async read(path) {
        order.push(`读 ${path}`)
        return t.read(path)
      },
      async write(path, content) {
        await new Promise((r) => setTimeout(r, path === 'a/x.md' ? 30 : 0))
        order.push(`写 ${path}`)
        return t.write(path, content)
      }
    }
    const queues = new Map<string, Promise<void>>()
    const apply = (file: string, find: string, text: string) => serially(queues, file, () => applyFixChange(slow, { file, find, text }))
    const all = Promise.all([apply('a/x.md', '一。', '1。'), apply('a/x.md', '二。', '2。'), apply('a/y.md', '四。', '4。'), apply('a/x.md', '没有的', 'x'), apply('a/x.md', '三。', '3。')])
    expect(await all).toEqual([
      { kind: 'applied', inEditor: false },
      { kind: 'applied', inEditor: false },
      { kind: 'applied', inEditor: false },
      { kind: 'stale' },
      { kind: 'applied', inEditor: false }
    ])
    expect(disk['a/x.md']).toBe('1。2。3。')
    expect(disk['a/y.md']).toBe('4。')
    expect(order.filter((o) => o.endsWith('x.md'))).toEqual(['读 a/x.md', '写 a/x.md', '读 a/x.md', '写 a/x.md', '读 a/x.md', '读 a/x.md', '写 a/x.md'])
    // y.md 没有等 x.md 写完
    expect(order.indexOf('写 a/y.md')).toBeLessThan(order.indexOf('写 a/x.md'))
    expect(queues.size).toBe(0)
    // 出错（抛出来的）也不会卡住后面的
    const failed = serially(queues, 'a/z.md', async () => Promise.reject(new Error('坏了')))
    await expect(failed).rejects.toThrow('坏了')
    expect(await serially(queues, 'a/z.md', async () => 'ok')).toBe('ok')
  })
})

describe('分组、计数、改掉的字', () => {
  const list = [
    change({ id: '1', file: 'a/x.md', find: 'a', text: 'b', status: 'applied', inEditor: true }),
    change({ id: '2', file: 'a/x.md', find: 'c', text: 'd', status: 'stale' }),
    change({ id: '3', file: 'a/y.py', find: 'e', text: 'f', status: 'skipped' }),
    change({ id: '4', file: 'a/x.md', find: 'g', text: 'h', status: 'applied' }),
    change({ id: '5', file: 'a/y.py', find: 'i', text: 'j' })
  ]

  it('按文件分组，顺序不变；应用了、跳过了的也在组里（收起时要用）；还剩的包括应用不了的', () => {
    expect(groupChanges(list).map((g) => [g.file, g.changes.map((c) => c.id)])).toEqual([
      ['a/x.md', ['1', '2', '4']],
      ['a/y.py', ['3', '5']]
    ])
    expect(fixCounts(list, () => true)).toEqual({ left: 2, applied: 2, skipped: 1, inEditor: 1 })
    expect(fixCounts([], () => true)).toEqual({ left: 0, applied: 0, skipped: 0, inEditor: 0 })
  })

  it('改在编辑器里的只在那个文件还没保存时算（存好了、撤回到和文件里一样、标签关了就不算）', () => {
    expect(fixCounts(list, (path) => path === 'a/x.md').inEditor).toBe(1)
    expect(fixCounts(list, () => false).inEditor).toBe(0)
    // 没保存的是别的文件：不算
    expect(fixCounts(list, (path) => path === 'a/y.py').inEditor).toBe(0)
  })

  it('原来那一段里订正后没有了的字标出来：汉字一个一个比，emoji 不拆开', () => {
    expect(removedSegments('第二题：答案是 41。', '第二题：答案是 42。')).toEqual([
      { text: '第二题：答案是 4', removed: false },
      { text: '1', removed: true },
      { text: '。', removed: false }
    ])
    expect(removedSegments('只是补充', '只是补充：更多内容')).toEqual([{ text: '只是补充', removed: false }])
    expect(removedSegments('整段删掉', '')).toEqual([{ text: '整段删掉', removed: true }])
    const emoji = removedSegments('好😀了', '好😃了')
    expect(emoji.map((s) => s.text).join('')).toBe('好😀了')
    expect(emoji.find((s) => s.removed)?.text).toBe('😀')
  })
})

const html = (node: React.ReactNode): string => renderToStaticMarkup(<ConfigProvider theme={lightTheme}>{node}</ConfigProvider>)
const noop = (): void => {}
const props = (p: Partial<AiFixSectionProps> = {}): AiFixSectionProps => ({
  dir: 'assignment-04',
  canStart: true,
  needsConsent: false,
  provider: 'DeepSeek（api.deepseek.com）',
  running: false,
  error: null,
  result: null,
  groups: [],
  counts: { left: 0, applied: 0, skipped: 0, inEditor: 0 },
  onStart: noop,
  onCancel: noop,
  onEdit: noop,
  onApply: noop,
  onSkip: noop,
  onOpenFile: noop,
  ...p
})

describe('AiFixSection', () => {
  it('还没订正：说明 AI 不直接改文件，按钮是「一键订正」；没同意过时是「同意并一键订正」并说清楚发给谁；不能开始时按钮不能点', () => {
    const idle = html(<AiFixSection {...props()} />)
    expect(idle).toContain('AI 不会直接改你的文件')
    expect(idle).toContain('一键订正</button>')
    const consent = html(<AiFixSection {...props({ needsConsent: true })} />)
    expect(consent).toContain('同意并一键订正')
    expect(consent).toContain('会把下面列出的作业要求和文件内容发送给 DeepSeek（api.deepseek.com）')
    expect(html(<AiFixSection {...props({ canStart: false })} />)).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*一键订正/)
  })

  it('订正中：可以取消；出错：说清楚，有技术详情时可以查看', () => {
    const running = html(<AiFixSection {...props({ running: true })} />)
    expect(running).toContain('AI 正在写订正')
    expect(running).toContain('取消订正')
    expect(running).not.toContain('一键订正</button>')
    const failed = html(<AiFixSection {...props({ error: 'DeepSeek 请求过于频繁', onShowErrorDetail: noop })} />)
    expect(failed).toContain('订正没有完成')
    expect(failed).toContain('DeepSeek 请求过于频繁')
    expect(failed).toContain('查看详情')
  })

  it('结果：只列出要改的地方，按文件分组；每处是为什么、原来（改掉的字标出来）→ 订正后（可以改）、应用 / 跳过；去掉了几处、应用不了的说清楚', () => {
    const changes = [
      change({ id: '1', file: 'assignment-04/答案.md', find: '答案是 41。', text: '答案是 42。', reason: '算错了' }),
      change({ id: '2', file: 'assignment-04/答案.md', find: '第三题', text: '第三题：', status: 'stale' }),
      change({ id: '3', file: 'assignment-04/calc.py', find: 'x = 1', text: 'x = 2', status: 'applied' })
    ]
    const out = html(
      <AiFixSection
        {...props({ result: { skipped: 2, usedCheck: true }, groups: groupChanges(changes), counts: fixCounts(changes, () => true) })}
      />
    )
    expect(out).toContain('AI 列出了 3 处订正（参考了上一次 AI 检查的结果）')
    // 去掉的原因不止「找不到」：都说到
    expect(out).toContain('另外有 2 处没有用上，已经去掉了（原文在文件里找不到或不止一处、和别的订正重叠、没有改动、不是能订正的文件，或者超过了 30 处）。')
    expect(out).toContain('还剩 2 处')
    expect(out).toContain('答案.md')
    expect(out).toContain('算错了')
    expect(out).toContain('原来')
    expect(out).toContain('订正后')
    expect(out).toMatch(/<textarea[^>]*aria-label="订正后"[^>]*>答案是 42。<\/textarea>/)
    expect(out).toContain('内容已经变了，没法应用')
    expect(out).toContain('重新订正')
    // 应用了的那一处（和它那个文件）收起来了，不再列出
    expect(out).not.toContain('x = 1')
    expect(out).not.toContain('calc.py')
    expect(out.match(/aria-label="第 \d 处订正"/g)).toEqual(['aria-label="第 1 处订正"', 'aria-label="第 2 处订正"'])
  })

  it('都处理完了：应用了几处、跳过了几处；改在编辑器里的、那个文件还没保存时提醒；AI 没找到要订正的地方时说一声', () => {
    const done = [change({ id: '1', file: 'a/x.md', find: 'a', text: 'b', status: 'applied', inEditor: true }), change({ id: '2', file: 'a/x.md', find: 'c', text: 'd', status: 'skipped' })]
    const out = html(<AiFixSection {...props({ result: { skipped: 0, usedCheck: false }, groups: groupChanges(done), counts: fixCounts(done, () => true) })} />)
    expect(out).toContain('都处理完了')
    expect(out).toContain('应用了 1 处，跳过了 1 处')
    expect(out).toContain('订正改到了打开着的文件里，文件还没保存')
    expect(html(<AiFixSection {...props({ result: { skipped: 0, usedCheck: false }, groups: groupChanges(done), counts: fixCounts(done, () => false) })} />)).not.toContain('还没保存')
    expect(html(<AiFixSection {...props({ result: { skipped: 1, usedCheck: false } })} />)).toContain('AI 没有找到需要订正的地方')
  })

  it('原来、订正后都显示整行：原文所在那一行里前后的字（灰的，不能改）连着要改的那一段；输入框里只有要改的那一段', () => {
    const c = change({ id: '1', file: 'assignment-04/答案.md', find: 'T² ∝ a³', text: 'T² ∝ r³', before: '1. 推出 ', after: '（开普勒）' })
    const out = html(<AiFixSection {...props({ result: { skipped: 0, usedCheck: false }, groups: groupChanges([c]), counts: fixCounts([c], () => false) })} />)
    const old = out.match(/<pre[^>]*aria-label="原来"[^>]*>([\s\S]*?)<\/pre>/)?.[1] ?? ''
    expect(old.replace(/<[^>]+>/g, '')).toBe('1. 推出 T² ∝ a³（开普勒）')
    expect(old).toMatch(/<span class="[^"]*context[^"]*">1\. 推出 <\/span>/)
    expect(out).toMatch(/<span class="[^"]*context[^"]*">1\. 推出 <\/span><textarea[^>]*aria-label="订正后"[^>]*>T² ∝ r³<\/textarea><span class="[^"]*context[^"]*">（开普勒）<\/span>/)
  })
})
