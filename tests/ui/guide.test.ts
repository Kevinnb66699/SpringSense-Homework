// 使用指南的纯逻辑：搜索（guide/search.ts）、引导的状态机和摆放（guide/tour.ts）、顶栏「?」按路径挑帮助（guide/pageHelp.ts），
// 以及内容本身（content.ts、hints.ts、tourSteps.ts）的格式：id 不重复、反引号成对、每一页都有帮助
import { describe, expect, it } from 'vitest'
import { GUIDE_MODULES, SHORTCUTS } from '../../src/renderer/src/guide/content'
import { HINTS } from '../../src/renderer/src/guide/hints'
import { helpPageOf, PAGE_HELP, type HelpPage } from '../../src/renderer/src/guide/pageHelp'
import { highlightParts, inlineParts, keyHit, normalize, plainText, searchGuide, searchTerms } from '../../src/renderer/src/guide/search'
import {
  findStep,
  placeCard,
  scrollNeed,
  shouldAutoStart,
  shouldManualStart,
  spotlightRect,
  tourProgress,
  tourReducer,
  type TourStatus
} from '../../src/renderer/src/guide/tour'
import { TOUR_STEPS } from '../../src/renderer/src/guide/tourSteps'
import type { TourStep } from '../../src/renderer/src/guide/types'
import { useTourStore } from '../../src/renderer/src/store/tour'

describe('按键写法和搜索词', () => {
  it('反引号括起来的是按键；两个反引号括起来的按键里可以有反引号；没配对的当普通的字', () => {
    expect(inlineParts('按 `⌘F` 查找')).toEqual([
      { text: '按 ', key: false },
      { text: '⌘F', key: true },
      { text: ' 查找', key: false }
    ])
    expect(inlineParts('`⌘J`（或 ``⌃` ``）')).toEqual([
      { text: '⌘J', key: true },
      { text: '（或 ', key: false },
      { text: '⌃`', key: true },
      { text: '）', key: false }
    ])
    expect(inlineParts('单个 ` 不算')).toEqual([{ text: '单个 ` 不算', key: false }])
    expect(plainText('`⌘B` 加粗')).toBe('⌘B 加粗')
  })

  it('按键符号换成英文名，英文别名统一', () => {
    expect(normalize('⇧⌘Z')).toBe('shift+cmd+z')
    expect(normalize('⌥⌘F')).toBe('option+cmd+f')
    expect(normalize('⇧↵')).toBe('shift+enter')
    expect(searchTerms('  ⌘F  ')).toEqual(['cmd+f'])
    expect(searchTerms('Command Z')).toEqual(['cmd', 'z'])
    expect(searchTerms('alt+cmd+f')).toEqual(['option+cmd+f'])
    expect(searchTerms('control return')).toEqual(['ctrl', 'enter'])
    expect(searchTerms('')).toEqual([])
  })
})

describe('搜索整份指南', () => {
  const all = GUIDE_MODULES.flatMap((m) => m.sections.map((s) => s.id))

  it('没输入：全部都在', () => {
    const r = searchGuide(GUIDE_MODULES, SHORTCUTS, '   ')
    expect(r.terms).toEqual([])
    expect([...r.sections]).toEqual(all)
    expect(r.shortcuts.size).toBe(SHORTCUTS.length)
    expect(r.count).toBe(all.length + SHORTCUTS.length)
  })

  it('中文按字串找，每个词都要有；小节所在的模块名也算', () => {
    const submit = searchGuide(GUIDE_MODULES, SHORTCUTS, '提交并推送')
    expect(submit.sections.has('ws-submit')).toBe(true)
    expect(submit.modules.has('workspace')).toBe(true)
    // 「备忘录」是模块名，「图片」只在备注、图片那一节
    const memo = searchGuide(GUIDE_MODULES, SHORTCUTS, '备忘录 图片')
    expect([...memo.sections]).toEqual(['memo-details'])
    expect([...memo.modules]).toEqual(['memos'])
  })

  it('关键词（不显示的同义词）也能找到', () => {
    expect(searchGuide(GUIDE_MODULES, SHORTCUTS, 'ddl').sections.has('board-deadline')).toBe(true)
    expect(searchGuide(GUIDE_MODULES, SHORTCUTS, 'Terminal').sections.has('ws-terminal')).toBe(true)
  })

  it('按键：⌘F 只找 ⌘F 这个组合（⌥⌘F 里也有），不会把所有带 F 的都找出来；cmd z、shift+enter 也认', () => {
    const f = searchGuide(GUIDE_MODULES, SHORTCUTS, '⌘F')
    expect(f.sections.has('ws-find')).toBe(true)
    expect(f.sections.has('ws-files')).toBe(false)
    // 表格的「上方插入行」⇧⌘F 里也有 ⌘F
    expect([...f.shortcuts].map((i) => SHORTCUTS[i].keys)).toEqual(['`⌘F`', '`⌥⌘F`', '`⌘=` / `⇧⌘F`'])
    const z = searchGuide(GUIDE_MODULES, SHORTCUTS, 'cmd+z')
    expect(z.sections.has('ws-tree')).toBe(true)
    expect(z.shortcuts.size).toBeGreaterThanOrEqual(2)
    const br = searchGuide(GUIDE_MODULES, SHORTCUTS, 'shift enter')
    expect(br.sections.has('ws-markdown')).toBe(true)
  })

  it('按键本身是反引号（⌃`）：快捷键表里终端那一行也找得到', () => {
    const terminal = SHORTCUTS.findIndex((s) => s.action === '打开 / 收起终端')
    expect(terminal).toBeGreaterThanOrEqual(0)
    for (const q of ['⌃`', 'ctrl+`', 'control+`']) {
      const r = searchGuide(GUIDE_MODULES, SHORTCUTS, q)
      expect(r.shortcuts.has(terminal), q).toBe(true)
      expect(r.sections.has('ws-terminal'), q).toBe(true)
    }
  })

  it('什么都没找到：count 是 0', () => {
    const r = searchGuide(GUIDE_MODULES, SHORTCUTS, '这个词不会出现在指南里')
    expect(r.count).toBe(0)
    expect(r.sections.size).toBe(0)
    expect(r.modules.size).toBe(0)
  })

  it('标出搜到的字：不分大小写，长的词优先；按键写法的词标在键帽上', () => {
    expect(highlightParts('用 AI 检查', ['ai'])).toEqual([
      { text: '用 ', hit: false },
      { text: 'AI', hit: true },
      { text: ' 检查', hit: false }
    ])
    expect(highlightParts('提交并推送', ['提交', '提交并'])).toEqual([
      { text: '提交并', hit: true },
      { text: '推送', hit: false }
    ])
    expect(highlightParts('按 cmd 键', ['cmd'])).toEqual([{ text: '按 cmd 键', hit: false }])
    expect(keyHit('⌘F', ['cmd+f'])).toBe(true)
    expect(keyHit('⌥⌘F', ['cmd+f'])).toBe(true)
    expect(keyHit('⌘B', ['cmd+f'])).toBe(false)
    expect(keyHit('⌘B', ['cmd'])).toBe(true)
    expect(keyHit('Tab', ['tab'])).toBe(true)
    expect(keyHit('⌘F', ['f'])).toBe(false)
  })
})

describe('引导的状态机', () => {
  const step = (id: string, target: string | null = id): TourStep => ({ id, target: target === null ? null : { selector: `#${target}` }, title: id, body: '' })
  const steps = [step('welcome', null), step('a'), step('b'), step('c'), step('d')]
  const only =
    (...ids: string[]) =>
    (s: TourStep): boolean =>
      !s.target || ids.includes(s.id)
  const at = (index: number): TourStatus => ({ running: true, index })

  it('从第一个能放的开始；一个都不能放就不放', () => {
    expect(tourReducer({ running: false }, 'start', steps, only('a'))).toEqual(at(0))
    const noWelcome = steps.slice(1)
    expect(tourReducer({ running: false }, 'start', noWelcome, only('b', 'c'))).toEqual(at(1))
    expect(tourReducer({ running: false }, 'start', noWelcome, only())).toEqual({ running: false })
  })

  it('下一步、上一步跳过目标不在页面上的；最后一步再下一步就结束；第一步按上一步不动', () => {
    const avail = only('b', 'd')
    expect(tourReducer(at(0), 'next', steps, avail)).toEqual(at(2))
    expect(tourReducer(at(2), 'next', steps, avail)).toEqual(at(4))
    expect(tourReducer(at(4), 'next', steps, avail)).toEqual({ running: false })
    expect(tourReducer(at(4), 'prev', steps, avail)).toEqual(at(2))
    expect(tourReducer(at(2), 'prev', steps, avail)).toEqual(at(0))
    expect(tourReducer(at(0), 'prev', steps, avail)).toEqual(at(0))
  })

  it('跳过 / Esc：结束；没在放时按什么都还是没在放', () => {
    expect(tourReducer(at(2), 'close', steps, only('a', 'b'))).toEqual({ running: false })
    expect(tourReducer({ running: false }, 'next', steps, only('a'))).toEqual({ running: false })
    expect(tourReducer({ running: false }, 'prev', steps, only('a'))).toEqual({ running: false })
  })

  it('这一步的目标不见了：往后找能放的，后面没有就往前，都没有就结束；目标还在就不动', () => {
    expect(tourReducer(at(2), 'recheck', steps, only('b'))).toEqual(at(2))
    expect(tourReducer(at(2), 'recheck', steps, only('d'))).toEqual(at(4))
    expect(tourReducer(at(3), 'recheck', steps, only('a'))).toEqual(at(1))
    expect(tourReducer(at(3), 'recheck', steps.slice(1), only())).toEqual({ running: false })
  })

  it('被弹窗打断后接着放（start 带 from）：从那一步开始；那一步不能放了往后找，后面没有就往前', () => {
    expect(tourReducer({ running: false }, 'start', steps, only('a', 'b', 'c', 'd'), 3)).toEqual(at(3))
    expect(tourReducer({ running: false }, 'start', steps, only('b', 'd'), 3)).toEqual(at(4))
    expect(tourReducer({ running: false }, 'start', steps, only('b'), 3)).toEqual(at(2))
    expect(tourReducer({ running: false }, 'start', steps.slice(1), only(), 2)).toEqual({ running: false })
  })

  it('store：放着的时候弹出了弹窗（pause）就停下、等着接着放，开始时从那一步放；没在放时 pause 不动；「重新看一遍」从头放', () => {
    const all = (): boolean => true
    useTourStore.setState({ status: { running: false }, pending: null, from: 0 })
    const store = useTourStore.getState()
    store.act('start', all)
    store.act('next', all)
    store.act('next', all)
    expect(useTourStore.getState().status).toEqual(at(2))
    store.pause()
    expect(useTourStore.getState()).toMatchObject({ status: { running: false }, pending: 'manual', from: 2 })
    store.act('start', all)
    expect(useTourStore.getState()).toMatchObject({ status: at(2), pending: null, from: 0 })
    store.act('close', all)
    store.pause()
    expect(useTourStore.getState()).toMatchObject({ status: { running: false }, pending: null, from: 0 })
    // 打断之后又点了「重新看一遍引导」：从头放
    store.act('start', all)
    store.act('next', all)
    store.pause()
    store.request('manual')
    expect(useTourStore.getState()).toMatchObject({ pending: 'manual', from: 0 })
    store.act('start', all)
    expect(useTourStore.getState().status).toEqual(at(0))
  })

  it('「第几步，共几步」只数能放的；前面、后面还有没有', () => {
    const avail = only('b', 'd')
    expect(tourProgress(steps, 0, avail)).toEqual({ pos: 1, total: 3, isFirst: true, isLast: false })
    expect(tourProgress(steps, 2, avail)).toEqual({ pos: 2, total: 3, isFirst: false, isLast: false })
    expect(tourProgress(steps, 4, avail)).toEqual({ pos: 3, total: 3, isFirst: false, isLast: true })
    expect(findStep(steps, 1, 1, avail)).toBe(2)
    expect(findStep(steps, 3, -1, avail)).toBe(2)
    expect(findStep(steps, 5, 1, avail)).toBe(-1)
  })

  it('自动开始：还没放过、在看板上、看板画好了、没有弹窗、没在放', () => {
    const ok = { autoTour: true, running: false, onBoard: true, boardReady: true, modalOpen: false }
    expect(shouldAutoStart(ok)).toBe(true)
    expect(shouldAutoStart({ ...ok, autoTour: false })).toBe(false)
    expect(shouldAutoStart({ ...ok, running: true })).toBe(false)
    expect(shouldAutoStart({ ...ok, onBoard: false })).toBe(false)
    // 没有课程：看板是首次使用的引导清单，先让它做完
    expect(shouldAutoStart({ ...ok, boardReady: false })).toBe(false)
    expect(shouldAutoStart({ ...ok, modalOpen: true })).toBe(false)
  })

  it('重新看一遍：回到看板后看板画好了就开始，没有课程时等一会儿也开始', () => {
    const base = { onBoard: true, boardReady: false, modalOpen: false, waitedMs: 0 }
    expect(shouldManualStart(base)).toBe(false)
    expect(shouldManualStart({ ...base, waitedMs: 1500 })).toBe(true)
    expect(shouldManualStart({ ...base, boardReady: true })).toBe(true)
    expect(shouldManualStart({ ...base, boardReady: true, onBoard: false })).toBe(false)
    expect(shouldManualStart({ ...base, boardReady: true, modalOpen: true })).toBe(false)
  })
})

describe('引导的框和卡片放在哪', () => {
  const view = { width: 1280, height: 800 }
  const card = { width: 320, height: 160 }

  it('目标没有完整露出来先滚进来：被顶栏下面的内容区挡住一截的滚到刚好露出来，完全看不见的滚到中间', () => {
    // 内容区在 56px 高的顶栏下面
    const box = { top: 56, bottom: 800 }
    expect(scrollNeed({ top: 80, bottom: 112 }, box)).toBeNull()
    // 看板往下滚了 40px：「进行中 / 历史作业」那一行还在窗口里，但被顶栏挡住了一半
    expect(scrollNeed({ top: 40, bottom: 72 }, box)).toBe('nearest')
    expect(scrollNeed({ top: 10, bottom: 50 }, box)).toBe('center')
    expect(scrollNeed({ top: 900, bottom: 940 }, box)).toBe('center')
    // 比看得见的范围还高：露出来一部分就不滚
    expect(scrollNeed({ top: 0, bottom: 1200 }, box)).toBeNull()
  })

  it('没有目标：卡片在窗口正中', () => {
    expect(placeCard(null, card, view)).toEqual({ left: 480, top: 320, side: 'center' })
  })

  it('放在想要的那一边，沿着边和目标的中间对齐', () => {
    const nav = { left: 4, top: 100, width: 64, height: 50 }
    expect(placeCard(nav, card, view, 'right')).toEqual({ left: 82, top: 45, side: 'right' })
    const filter = { left: 400, top: 80, width: 200, height: 32 }
    expect(placeCard(filter, card, view, 'bottom')).toEqual({ left: 340, top: 126, side: 'bottom' })
  })

  it('那一边放不下：换对面；都放不下：放在空间最大的一边，挤进窗口（四周留 16）', () => {
    // 顶栏最右边的按钮：右边放不下 → 左边
    const help = { left: 1230, top: 12, width: 32, height: 32 }
    expect(placeCard(help, card, view, 'right').side).toBe('left')
    // 下面放得下：卡片右边不出窗口
    const below = placeCard(help, card, view, 'bottom')
    expect(below).toEqual({ left: 1280 - 320 - 16, top: 58, side: 'bottom' })
    // 几乎占满窗口的目标：哪边都放不下，挤在窗口里
    const huge = placeCard({ left: 10, top: 10, width: 1260, height: 780 }, card, view, 'bottom')
    expect(huge.left).toBeGreaterThanOrEqual(16)
    expect(huge.top).toBeGreaterThanOrEqual(16)
    expect(huge.top + card.height).toBeLessThanOrEqual(800 - 16)
  })

  it('亮出来的框：四周留 6px，不超出窗口', () => {
    expect(spotlightRect({ left: 100, top: 100, width: 50, height: 20 }, view)).toEqual({ left: 94, top: 94, width: 62, height: 32 })
    expect(spotlightRect({ left: 0, top: 0, width: 72, height: 800 }, view)).toEqual({ left: 2, top: 2, width: 76, height: 796 })
  })
})

describe('顶栏「?」：按路径挑这一页的帮助', () => {
  it('每个页面', () => {
    const cases: [string, HelpPage][] = [
      ['/', 'board'],
      ['/assignment/c/assignment-01', 'workspace'],
      ['/conflicts/c', 'conflicts'],
      ['/memos', 'memos'],
      ['/courses', 'courses'],
      ['/plaza', 'plaza'],
      ['/appearance', 'appearance'],
      ['/settings', 'settings'],
      ['/guide', 'guide'],
      ['/whatever', 'board']
    ]
    for (const [path, page] of cases) expect(helpPageOf(path), path).toBe(page)
  })

  it('每一页的帮助都指着指南里有的模块或小节；冲突页指着「解决冲突」那一节', () => {
    const ids = new Set([...GUIDE_MODULES.map((m) => m.id), ...GUIDE_MODULES.flatMap((m) => m.sections.map((s) => s.id))])
    for (const [page, help] of Object.entries(PAGE_HELP)) {
      expect(ids.has(help.anchor), page).toBe(true)
      expect(help.items.length, page).toBeGreaterThan(0)
    }
    expect(PAGE_HELP.conflicts.anchor).toBe('ws-conflict')
  })
})

describe('内容的格式', () => {
  /** 反引号都配对了：拆完以后普通的字里不剩反引号 */
  const balanced = (text: string): boolean => inlineParts(text).every((p) => p.key || !p.text.includes('`'))

  it('模块、小节的 id 不重复，按键的反引号都配对', () => {
    const ids = [...GUIDE_MODULES.map((m) => m.id), ...GUIDE_MODULES.flatMap((m) => m.sections.map((s) => s.id))]
    expect(new Set(ids).size).toBe(ids.length)
    for (const m of GUIDE_MODULES)
      for (const s of m.sections) {
        expect(s.body.length, s.id).toBeGreaterThan(0)
        for (const p of [s.title, ...s.body]) expect(balanced(p), `${s.id}: ${p}`).toBe(true)
      }
    for (const s of SHORTCUTS) for (const p of [s.keys, s.action, s.where]) expect(balanced(p), p).toBe(true)
    for (const h of Object.values(PAGE_HELP)) for (const p of [...h.items, ...h.shortcuts.map((x) => x.keys)]) expect(balanced(p), p).toBe(true)
    for (const h of Object.values(HINTS)) for (const p of h.body) expect(balanced(p), p).toBe(true)
  })

  it('两个一起做的功能也在指南里：作业广场、AI 一键订正', () => {
    expect(searchGuide(GUIDE_MODULES, SHORTCUTS, '作业广场 异议').count).toBeGreaterThan(0)
    expect(searchGuide(GUIDE_MODULES, SHORTCUTS, 'AI 一键订正 应用 跳过').count).toBeGreaterThan(0)
  })

  it('引导：第一步是欢迎（不指着什么），id 不重复，有目标的都有选择器', () => {
    expect(TOUR_STEPS[0].target).toBeNull()
    expect(new Set(TOUR_STEPS.map((s) => s.id)).size).toBe(TOUR_STEPS.length)
    for (const s of TOUR_STEPS.slice(1)) expect(s.target?.selector, s.id).toBeTruthy()
  })
})
