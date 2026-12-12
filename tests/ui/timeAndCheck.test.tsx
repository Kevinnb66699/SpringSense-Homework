// 实际用时的算法、用时的显示、AI 检查面板的各个状态
declare const process: { env: Record<string, string | undefined> }
process.env.TZ = 'Asia/Shanghai'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConfigProvider } from 'antd'
import type { AiCheckPreview, AiCheckResult } from '@shared/types'
import AiCheckPanel, { type AiCheckPanelProps } from '../../src/renderer/src/components/workspace/AiCheckPanel'
import { sendList } from '../../src/renderer/src/hooks/aiCheckFiles'
import { ActiveTime, IDLE_MS } from '../../src/renderer/src/lib/activeTime'
import { lightTheme } from '../../src/renderer/src/theme'
import { formatDuration, formatSpent, timeSummary } from '../../src/renderer/src/ui/format'

const MIN = 60e3

describe('ActiveTime', () => {
  it('两次操作隔得不超过 5 分钟才算；最后一次操作之后的时间在窗口到后台时补上', () => {
    const t = new ActiveTime()
    t.activity(0)
    t.activity(2 * MIN)
    t.activity(4 * MIN)
    expect(t.take()).toBe(4 * MIN)
    expect(t.take()).toBe(0)
    // 走开了 20 分钟：这一段不算
    t.activity(24 * MIN)
    t.activity(25 * MIN)
    expect(t.take()).toBe(MIN)
    // 刚好 5 分钟还算
    t.activity(25 * MIN + IDLE_MS)
    expect(t.take()).toBe(IDLE_MS)
  })

  it('到后台（pause）之后的时间不算，回来后的第一次操作重新开始；时钟往回跳不算', () => {
    const t = new ActiveTime()
    t.activity(0)
    t.pause(MIN)
    expect(t.take()).toBe(MIN)
    t.activity(3 * MIN)
    expect(t.take()).toBe(0)
    t.activity(2 * MIN)
    expect(t.take()).toBe(0)
    // 停了 10 分钟后才到后台：这一段不算
    t.pause(12 * MIN)
    expect(t.take()).toBe(0)
  })

  it('事后才知道的操作（PDF 预览里，按系统空闲时间推算）：比上一次操作早的不用；不知道什么时候离开的（stop）那段不算', () => {
    const t = new ActiveTime()
    t.activity(0)
    t.pastActivity(3 * MIN)
    expect(t.take()).toBe(3 * MIN)
    // 一分钟后再看，最后一次操作还是那时：不往回算、不重复算
    t.pastActivity(2 * MIN)
    t.pastActivity(3 * MIN)
    t.activity(4 * MIN)
    expect(t.take()).toBe(MIN)
    t.stop()
    t.activity(6 * MIN)
    expect(t.take()).toBe(0)
    // stop 之后，事后知道的操作也只是重新开始
    t.stop()
    t.pastActivity(7 * MIN)
    t.activity(8 * MIN)
    expect(t.take()).toBe(MIN)
  })

  it('报给主进程失败时放回去，下次一起报', () => {
    const t = new ActiveTime()
    t.activity(0)
    t.activity(MIN)
    const ms = t.take()
    t.restore(ms)
    t.activity(2 * MIN)
    expect(t.take()).toBe(2 * MIN)
  })
})

describe('用时的写法', () => {
  it('formatDuration：AI 的取整到 5 分钟 / 半小时，自己填的保留一位小数', () => {
    expect(formatDuration(42, true)).toBe('40 分钟')
    expect(formatDuration(2, true)).toBe('5 分钟')
    expect(formatDuration(58, true)).toBe('1 小时')
    expect(formatDuration(100, true)).toBe('1.5 小时')
    expect(formatDuration(125, true)).toBe('2 小时')
    expect(formatDuration(42)).toBe('42 分钟')
    expect(formatDuration(138)).toBe('2.3 小时')
    expect(formatDuration(180)).toBe('3 小时')
  })

  it('formatSpent：不到 1 分钟不显示', () => {
    expect(formatSpent(59e3)).toBeNull()
    expect(formatSpent(45 * MIN + 59e3)).toBe('45 分钟')
    expect(formatSpent(80 * MIN)).toBe('1 小时 20 分钟')
    expect(formatSpent(180 * MIN)).toBe('3 小时')
  })

  it('timeSummary：自己的预计优先于 AI 的；都没有为 null', () => {
    const base = { aiMinutes: null, aiBasis: null, ai: 'skipped' as const, manualMinutes: null, spentMs: 0 }
    expect(timeSummary(base)).toBeNull()
    expect(timeSummary({ ...base, aiMinutes: 120 })).toBe('预计约 2 小时')
    expect(timeSummary({ ...base, aiMinutes: 120, manualMinutes: 90, spentMs: 30 * MIN })).toBe('预计 1.5 小时（你的估计） · 已花 30 分钟')
    expect(timeSummary({ ...base, spentMs: 5 * MIN })).toBe('已花 5 分钟')
  })
})

const html = (node: React.ReactNode): string => renderToStaticMarkup(<ConfigProvider theme={lightTheme}>{node}</ConfigProvider>)
const noop = (): void => {}

const PREVIEW: AiCheckPreview = {
  provider: { name: 'DeepSeek', host: 'api.deepseek.com', model: 'deepseek-chat' },
  hasKey: true,
  needsConsent: true,
  readme: 'assignment-04/README.md',
  files: [
    { path: 'assignment-04/answer.md', size: 120, send: 'full' },
    { path: 'assignment-04/long.md', size: 90000, send: 'truncated' },
    { path: 'assignment-04/assets/pic.png', size: 3000, send: 'binary' }
  ],
  moreFiles: 0,
  totalChars: 12345,
  exclude: []
}

const RESULT: AiCheckResult = {
  verdict: 'needs_work',
  summary: '第 2 题缺少推导过程。',
  checklist: [
    { requirement: '推导开普勒第三定律', status: 'met', note: null },
    { requirement: '计算同步卫星轨道半径', status: 'partly', note: '只有结果' },
    { requirement: '提交 answer.md', status: 'missing', note: null },
    { requirement: '图片放在 assets/', status: 'unknown', note: '图片没有发送，看不到' }
  ],
  suggestions: [{ text: '补上推导步骤。', file: 'assignment-04/answer.md' }, { text: '图片加上说明。', file: null }],
  files: ['assignment-04/answer.md', 'assignment-04/long.md'],
  provider: 'DeepSeek · deepseek-chat',
  checkedAt: '2026-10-16T10:32:00+08:00'
}

const props = (p: Partial<AiCheckPanelProps> = {}): AiCheckPanelProps => ({
  dir: 'assignment-04',
  preview: PREVIEW,
  list: sendList(p.preview === undefined ? PREVIEW : p.preview, 'assignment-04'),
  previewLoading: false,
  previewError: null,
  running: false,
  result: null,
  error: null,
  now: new Date('2026-10-16T11:00:00+08:00'),
  onStart: noop,
  onCancel: noop,
  onFileChecked: noop,
  onFolderChecked: noop,
  onOpenFile: noop,
  onConfigureAi: noop,
  ...p
})

describe('AiCheckPanel', () => {
  it('第一次：列出会发送的内容和供应商，按钮是「同意并开始检查」', () => {
    const out = html(<AiCheckPanel {...props()} />)
    expect(out).toContain('会发送给 DeepSeek（api.deepseek.com）')
    expect(out).toContain('约 12,345 字')
    expect(out).toContain('README.md')
    expect(out).toContain('作业要求')
    expect(out).toContain('long.md')
    expect(out).toContain('太长，只发送前面一部分')
    expect(out).toContain('不是文本，不发送')
    expect(out).toContain('第一次使用')
    expect(out).toContain('同意并开始检查')
    expect(out).not.toContain('<span>开始检查</span>')
  })

  it('同意过：「开始检查」；没有能发送的文件时不能点；没配置 Key 时提示去设置', () => {
    expect(html(<AiCheckPanel {...props({ preview: { ...PREVIEW, needsConsent: false } })} />)).toContain('<span>开始检查</span>')
    const empty = html(<AiCheckPanel {...props({ preview: { ...PREVIEW, needsConsent: false, files: [] } })} />)
    expect(empty).toContain('作业文件夹里还没有你改过或新建的文件')
    expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*开始检查/)
    const noKey = html(<AiCheckPanel {...props({ preview: { ...PREVIEW, hasKey: false } })} />)
    expect(noKey).toContain('还没有配置 AI 供应商')
    expect(noKey).toContain('去设置')
    expect(noKey).not.toContain('同意并开始检查')
  })

  it('每个文件、每个子文件夹都能勾选；子文件夹一组一行（收着）；勾上的有超出上限没发的，最上面说一句；主进程没列出的给个数', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ path: `assignment-04/node_modules/m${i}.js`, size: 1, send: 'over' as const }))
    const files = [...PREVIEW.files, { path: 'assignment-04/z.md', size: 5, send: 'count' as const }, ...many]
    const out = html(<AiCheckPanel {...props({ preview: { ...PREVIEW, files, moreFiles: 4950 } })} />)
    expect(out).toContain('aria-label="发送 answer.md"')
    expect(out).toContain('aria-label="发送 node_modules/ 里的文件"')
    expect(out.indexOf('z.md')).toBeLessThan(out.indexOf('node_modules/'))
    expect(out).toContain('超出文件数上限，不发送')
    expect(out).toContain('60 个文件，超出上限，不发送')
    expect(out).toContain('1 个文件，不是文本，不发送')
    expect(out).toContain('aria-expanded="false"')
    expect(out).not.toContain('m0.js')
    expect(out).toContain('勾选的文件里有 61 个超出了发送上限，没有发送')
    expect(out).toContain('另外还有 4950 个文件，都不发送')
    // 取消勾选的：不再算超出
    const off = html(<AiCheckPanel {...props({ preview: { ...PREVIEW, files, exclude: ['assignment-04/node_modules/', 'assignment-04/z.md'] } })} />)
    expect(off).toContain('60 个文件，不发送')
    expect(off).not.toContain('超出了发送上限')
    expect(off).not.toContain('超出文件数上限')
  })

  it('检查中：可以取消，不显示旧结果', () => {
    const out = html(<AiCheckPanel {...props({ running: true, result: RESULT })} />)
    expect(out).toContain('AI 正在对照作业要求检查')
    expect(out).toContain('取消检查')
    expect(out).not.toContain('逐条对照作业要求')
  })

  it('结果：结论、逐条状态、带文件的建议、出错时的说明', () => {
    const out = html(<AiCheckPanel {...props({ result: RESULT, preview: { ...PREVIEW, needsConsent: false } })} />)
    expect(out).toContain('大部分完成了，还有地方要改')
    expect(out).toContain('第 2 题缺少推导过程。')
    expect(out).toContain('10:32 · DeepSeek · deepseek-chat · 检查了 2 个文件')
    expect(out).toContain('已满足')
    expect(out).toContain('部分满足')
    expect(out).toContain('未满足')
    expect(out).toContain('无法确认')
    expect(out).toContain('status_unknown')
    expect(out).toContain('只有结果')
    expect(out).toContain('title="打开 assignment-04/answer.md"')
    expect(out).toContain('重新检查')
    const failed = html(<AiCheckPanel {...props({ error: 'DeepSeek 请求过于频繁', onShowErrorDetail: noop })} />)
    expect(failed).toContain('检查没有完成')
    expect(failed).toContain('DeepSeek 请求过于频繁')
    expect(failed).toContain('查看详情')
  })
})
