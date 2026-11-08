// 长文档里打字的速度（不是测试，不进 E2E 套件）。跑法：先 npx electron-vite build，再 npx playwright test --config e2e/perf/playwright.config.ts
// （量另一份构建：E2E_MAIN=<那份的 out/main/index.js>）。
// 5000 多行、186 节的混合文档（标题、行内 / 块公式、列表、代码、表格、引用），光标放到中间那一节，按 120ms 一个键打 30 个字，停 2 秒，再打 30 个：
// 每个键从按下到下一帧画完（requestAnimationFrame 之后的 setTimeout）的时间取中位数 / 90%，记长任务（> 50ms）；停下来那 2 秒里的长任务单独记
// （Vditor 停顿 800ms 后把整篇转回 Markdown、我们拼出要保存的内容）。第一段和停顿之后不一样：Vditor 在记下第一步撤销之前，每个键都把整个编辑区复制一遍。
// 打完 ⌘S，存下来的文件必须正好是原文在光标处多了这些字（改快了不能改变存的内容）。
// PERF_PROFILE=1：再录 CPU 分析，按函数列出包含子调用的时间（构建出来的 renderer 没压缩，函数名就是源码里的；行号从 0 数）；
// PERF_TRACE=1：录性能跟踪，统计排版、样式、绘制用了多久，是谁的 JS 逼着马上排版的（行号从 1 数）；PERF_CSS：先加一段样式再量
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from '../../tests/helpers/fixtures'
import { launchApp, type LaunchedApp } from '../app'

function chunk(i: number): string {
  return [
    `## Section ${i}`,
    '',
    `Paragraph ${i} with **bold**, *italic*, \`code\`, a [link](https://example.com/${i}) and inline math $x_{${i}}^2$.`,
    `Second line of paragraph ${i} continues here with more words to make it realistic.`,
    '',
    `- item one ${i}`,
    `- item two ${i}`,
    `  - nested ${i}`,
    '',
    `1. first ${i}`,
    `2. second ${i}`,
    '',
    `> quote ${i}`,
    '',
    '```py',
    `def f${i}(x):`,
    `    return x * ${i}`,
    '```',
    '',
    '| a | b |',
    '| - | - |',
    `| ${i} | ${i * 2} |`,
    '',
    '$$',
    '\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}',
    '$$',
    ''
  ].join('\n')
}
let DOC = ''
for (let i = 0; DOC.split('\n').length < 5000; i++) DOC += chunk(i) + '\n'
const SECTIONS = (DOC.match(/^## Section/gm) ?? []).length
const MID = `Second line of paragraph ${Math.floor((SECTIONS - 1) / 2)} continues`
const FIRST = 'abcdefghijklmnopqrstuvwxyz0123'
const AGAIN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ4567'
const KEYS = FIRST.length + AGAIN.length

const root = makeTempDir('perf-long-')
let launched: LaunchedApp
let page: Page
let localPath = ''

test.beforeAll(async () => {
  const ctx = testContext(root)
  const fixture = await createCourseFixture(root, { 'assignment-01/README.md': '# 长文档\n\n截止时间：2099 年 1 月 1 日 21:00\n' })
  const course = await cloneFixtureCourse(ctx, fixture)
  localPath = course.localPath
  writeLocal(course, { 'assignment-01/long.md': DOC })
  launched = await launchApp({ userData: ctx.paths.userData, env: { SPRINGSENSE_NO_AUTO_REFRESH: '1', SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9' } })
  page = launched.page
  await page.getByText('assignment-01').first().click()
})

test.afterAll(async () => {
  await launched?.app.close()
  removeDir(root)
})

test.setTimeout(300_000)

interface Burst {
  keys: number
  p50: number
  p90: number
  max: number
  longTasks: number
  longest: number[]
}

/** 打一段字，量每个键的延迟和这期间的长任务；之后停 pauseMs，返回这期间的长任务 */
async function burst(text: string, pauseMs: number): Promise<{ typing: Burst; pause: number[] }> {
  await page.evaluate(() => {
    const w = window as unknown as { __lat: number[]; __long: number[]; __armed?: boolean }
    w.__lat = []
    w.__long = []
    if (w.__armed) return
    w.__armed = true
    document.addEventListener(
      'keydown',
      () => {
        const t = performance.now()
        requestAnimationFrame(() => setTimeout(() => w.__lat.push(performance.now() - t), 0))
      },
      true
    )
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration)
    }).observe({ type: 'longtask' })
  })
  await page.keyboard.type(text, { delay: 120 })
  await page.waitForTimeout(150)
  const typing = await page.evaluate(() => {
    const w = window as unknown as { __lat: number[]; __long: number[] }
    const s = w.__lat.slice().sort((a, b) => a - b)
    const q = (p: number): number => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? -1)
    const long = w.__long.slice().sort((a, b) => b - a)
    w.__long = []
    return { keys: s.length, p50: q(0.5), p90: q(0.9), max: Math.round(s[s.length - 1] ?? -1), longTasks: long.length, longest: long.slice(0, 5).map(Math.round) }
  })
  await page.waitForTimeout(pauseMs)
  const pause = await page.evaluate(() => (window as unknown as { __long: number[] }).__long.map(Math.round).sort((a, b) => b - a))
  return { typing, pause }
}

async function startProfile(): Promise<CDPSession | null> {
  if (!process.env.PERF_PROFILE) return null
  const s = await page.context().newCDPSession(page)
  await s.send('Profiler.enable')
  await s.send('Profiler.setSamplingInterval', { interval: 200 })
  await s.send('Profiler.start')
  return s
}

async function stopProfile(s: CDPSession, keys: number): Promise<string[]> {
  const { profile: p } = (await s.send('Profiler.stop')) as {
    profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]; samples: number[]; timeDeltas: number[] }
  }
  await s.detach()
  const byId = new Map(p.nodes.map((n) => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const time = new Map<number, number>()
  p.samples.forEach((id, i) => time.set(id, (time.get(id) ?? 0) + (p.timeDeltas[i] ?? 0)))
  const incl = new Map<string, number>()
  for (const [id, us] of time) {
    const seen = new Set<string>()
    for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
      const f = byId.get(cur)!.callFrame
      const key = `${f.functionName || '(anon)'} @ ${f.url.split('/').pop()}:${f.lineNumber}`
      if (seen.has(key)) continue
      seen.add(key)
      incl.set(key, (incl.get(key) ?? 0) + us)
    }
  }
  return [...incl.entries()]
    .filter(([k]) => !/^\((root|program|idle)\)/.test(k))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([k, us]) => `${(us / 1000 / keys).toFixed(1)}ms/key ${k}`)
}

type TraceEvent = { name: string; ph: string; dur?: number; args?: { beginData?: { stackTrace?: { functionName: string; lineNumber: number; url: string }[] } } }

async function startTrace(): Promise<{ s: CDPSession; events: TraceEvent[] } | null> {
  if (!process.env.PERF_TRACE) return null
  const s = await page.context().newCDPSession(page)
  const events: TraceEvent[] = []
  s.on('Tracing.dataCollected', (e) => events.push(...(e.value as unknown as TraceEvent[])))
  await s.send('Tracing.start', {
    categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack',
    transferMode: 'ReportEvents'
  })
  return { s, events }
}

async function stopTrace({ s, events }: { s: CDPSession; events: TraceEvent[] }): Promise<string[]> {
  const done = new Promise<void>((resolve) => s.once('Tracing.tracingComplete', () => resolve()))
  await s.send('Tracing.end')
  await done
  await s.detach()
  const by = new Map<string, { ms: number; n: number }>()
  for (const e of events) {
    if (e.ph !== 'X' || !['Layout', 'UpdateLayoutTree', 'Paint', 'PrePaint', 'Layerize'].includes(e.name)) continue
    const top = e.args?.beginData?.stackTrace?.[0]
    const key = `${e.name} ← ${top ? `${top.functionName || '(anon)'} @ ${top.url.split('/').pop()}:${top.lineNumber}` : '(frame)'}`
    const cur = by.get(key) ?? { ms: 0, n: 0 }
    cur.ms += (e.dur ?? 0) / 1000
    cur.n++
    by.set(key, cur)
  }
  return [...by.entries()]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 20)
    .map(([k, v]) => `${(v.ms / KEYS).toFixed(1)}ms/key ×${(v.n / KEYS).toFixed(1)} ${k}`)
}

test('5000 行的混合文档：在中间打字', async () => {
  const t0 = Date.now()
  await page.getByRole('tree').getByText('long.md', { exact: true }).click()
  const editor = page.locator('.vditor-ir .vditor-reset').filter({ visible: true }).first()
  await editor.getByText(`quote ${SECTIONS - 1}`).first().waitFor({ state: 'attached', timeout: 90_000 })
  const openMs = Date.now() - t0
  // PERF_CSS='…'：先加一段样式再量（试改法用，比如 content-visibility）
  if (process.env.PERF_CSS) await page.addStyleTag({ content: process.env.PERF_CSS })
  await page.waitForTimeout(3000)
  // 光标放到中间那一节第二行的「continues」后面，滚到看得见
  await editor.evaluate((el, text) => {
    ;(el as HTMLElement).focus()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf(text) ?? -1
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i + text.length)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      n.parentElement?.scrollIntoView({ block: 'center' })
      return
    }
    throw new Error(`找不到 ${text}`)
  }, MID)
  await page.waitForTimeout(500)

  // PERF_PROFILE=again：只录停顿之后那 30 个键（不含停顿里的整篇转换）
  const only = process.env.PERF_PROFILE === 'again'
  let profile = only ? null : await startProfile()
  const trace = await startTrace()
  const first = await burst(FIRST, 2000)
  if (only) profile = await startProfile()
  const again = await burst(AGAIN, only ? 0 : 2000)
  const top = profile ? await stopProfile(profile, only ? AGAIN.length : KEYS) : []
  if (only) await page.waitForTimeout(2000)
  const rendering = trace ? await stopTrace(trace) : []

  await page.keyboard.press('Meta+S')
  const expected = DOC.replace(MID, MID + FIRST + AGAIN)
  await expect.poll(() => readFileSync(join(localPath, 'assignment-01', 'long.md'), 'utf8'), { timeout: 20_000 }).toBe(expected)
  console.log('[perf]', JSON.stringify({ lines: DOC.split('\n').length, bytes: DOC.length, sections: SECTIONS, openMs }))
  console.log('[perf] first burst ', JSON.stringify(first))
  console.log('[perf] after pause ', JSON.stringify(again))
  if (top.length) console.log('[perf] profile (inclusive, per key)\n  ' + top.join('\n  '))
  if (rendering.length) console.log('[perf] rendering (per key)\n  ' + rendering.join('\n  '))
})
