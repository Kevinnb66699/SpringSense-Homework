// 外观壁纸 →「自定义 CSS」的渲染层部分：点变量插进编辑器的字；搜索变量；
// store（打字停下 300 ms 才生效、保存，太大的不用不存，开关、按住 ⌥ 启动、恢复默认 / 撤销）。api 换成假的
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CUSTOM_CSS_MAX_BYTES } from '../../src/shared/customCss'
import { braceDepth, declaration, declarationInsert, themed, variableMatches, wrapperFor } from '../../src/renderer/src/theme/cssVariables'

describe('点变量插进编辑器', () => {
  const decl = declaration('--ss-primary', '#3355C8')

  it('一行声明带 !important；没有值时写 initial；动画时长不带（减少动态效果时 tokens.css 的 0 照样盖过它）', () => {
    expect(decl).toBe('--ss-primary: #3355C8 !important;')
    expect(declaration('--x', '')).toBe('--x: initial !important;')
    expect(declaration('--ss-motion', '200ms')).toBe('--ss-motion: 200ms;')
    expect(declaration('--ss-motion-fast', '150ms')).toBe('--ss-motion-fast: 150ms;')
    expect(declaration('--ss-ease', 'ease')).toBe('--ss-ease: ease !important;')
  })

  it('随深浅变的变量套在现在的 :root[data-theme] 里；字体、圆角、动画、课程实心色、玻璃的模糊 / 圆角 / 边框套在 :root 里', () => {
    for (const name of ['--ss-surface', '--ss-text', '--ss-course-csf-tint', '--glass-rail-bg', '--glass-cards-liquid-bg']) expect(themed(name), name).toBe(true)
    for (const name of ['--ss-font', '--ss-radius-card', '--ss-motion', '--ss-ease', '--ss-course-csf', '--glass-rail-blur', '--glass-rail-liquid-blur', '--glass-header-liquid-bg-dark', '--glass-content-filter', '--liquid-gap'])
      expect(themed(name), name).toBe(false)
    expect(wrapperFor('--ss-surface', 'light')).toBe(':root[data-theme="light"]')
    expect(wrapperFor('--ss-surface', 'dark')).toBe(':root[data-theme="dark"]')
    expect(wrapperFor('--ss-surface', '')).toBe(':root[data-theme="light"]')
    expect(wrapperFor('--ss-radius-card', 'dark')).toBe(':root')
  })

  it('有几层没关上的 { }：注释、字符串里的括号不算', () => {
    expect(braceDepth('', 0)).toBe(0)
    expect(braceDepth(':root { ', 8)).toBe(1)
    expect(braceDepth(':root { a: b; } ', 16)).toBe(0)
    expect(braceDepth('@media (x) { a { ', 17)).toBe(2)
    const s = '/* { */ a[title="{"] { content: \'}\'; '
    expect(braceDepth(s, s.length)).toBe(1)
    // 注释还没写完：后面的都在注释里
    expect(braceDepth('a { /* } ', 9)).toBe(1)
  })

  it('空的编辑器：连同 :root { } 一起插，光标在声明后面；接着点的插在同一个 :root 里的新一行', () => {
    const first = declarationInsert('', 0, decl)
    expect(first).toEqual({ from: 0, insert: `:root {\n  ${decl}\n}\n`, cursor: 10 + decl.length })
    const text = first.insert
    const second = declarationInsert(text, first.cursor, '--b: 1 !important;')
    const after = text.slice(0, second.from) + second.insert + text.slice(second.from)
    expect(after).toBe(`:root {\n  ${decl}\n  --b: 1 !important;\n}\n`)
    expect(after.slice(0, second.cursor).endsWith('--b: 1 !important;')).toBe(true)
  })

  it('光标在 { } 里的空行：按层数缩进；后面还有字时换到下一行', () => {
    const text = 'a {\n\n}'
    expect(declarationInsert(text, 4, decl)).toEqual({ from: 4, insert: `  ${decl}`, cursor: 6 + decl.length })
    expect(declarationInsert('a {\n   \n}', 7, decl).insert).toBe(decl)
    expect(declarationInsert('a { color: red; }', 4, decl).insert).toBe(`\n  ${decl}\n`)
    expect(declarationInsert('@media print { a {\n\n} }', 19, decl).insert).toBe(`    ${decl}`)
  })

  it('套上的是给的选择器；光标在另一种自动套的块里：插在那一块后面、套上自己的；同一种、自己写的块里照样插在光标处', () => {
    const light = ':root[data-theme="light"]'
    const first = declarationInsert('', 0, decl, light)
    expect(first.insert).toBe(`${light} {\n  ${decl}\n}\n`)
    // 先点了 :root 的（圆角），再点随深浅变的（主色）：不插进 :root 里
    const text = `:root {\n  --ss-radius-card: 12px !important;\n}\n`
    const pos = text.indexOf(';') + 1
    const next = declarationInsert(text, pos, decl, light)
    const after = text.slice(0, next.from) + next.insert + text.slice(next.from)
    expect(after).toBe(`:root {\n  --ss-radius-card: 12px !important;\n}\n\n${light} {\n  ${decl}\n}\n`)
    expect(after.slice(0, next.cursor).endsWith(decl)).toBe(true)
    // 接着点随深浅变的：插在同一块里
    const third = declarationInsert(after, next.cursor, '--b: 1 !important;', light)
    expect(third.from).toBe(next.cursor)
    expect(third.insert).toBe('\n  --b: 1 !important;')
    // 自己写的块（不是自动套的那几种）、注释后面的 :root：照样插在光标处 / 认得出
    expect(declarationInsert('a {\n\n}', 4, decl, light)).toEqual({ from: 4, insert: `  ${decl}`, cursor: 6 + decl.length })
    expect(declarationInsert('/* x */ :root[data-theme="dark"] {\n\n}', 35, decl, light).from).toBe(37)
  })

  it('光标在规则外面、这一行有字：空一行再插 :root { }；后面还有字时先换行', () => {
    expect(declarationInsert('a {}', 4, decl).insert).toBe(`\n\n:root {\n  ${decl}\n}\n`)
    expect(declarationInsert('a {}\nb {}', 0, decl).insert).toBe(`:root {\n  ${decl}\n}\n`)
    expect(declarationInsert('a {}\n\nb {}', 5, decl).insert).toBe(`:root {\n  ${decl}\n}`)
  })
})

describe('搜索变量', () => {
  it('名字或说明里有（不分大小写）；空的是全部', () => {
    expect(variableMatches('', '--ss-primary', '主色')).toBe(true)
    expect(variableMatches('  ', '--ss-primary', '主色')).toBe(true)
    expect(variableMatches('PRIMARY', '--ss-primary', '主色')).toBe(true)
    expect(variableMatches('主色', '--ss-primary', '主色：自带组件的按钮')).toBe(true)
    expect(variableMatches('圆角', '--ss-primary', '主色')).toBe(false)
  })
})

describe('store', () => {
  const R = '../../src/renderer/src/'
  let api: { customCss: Record<'get' | 'save' | 'importFile' | 'exportFile', ReturnType<typeof vi.fn>> }
  /** 关窗口 / 退出前的「全部保存」：登记了的处理函数；setUnsaved 最近一次告诉主进程的 */
  let saveAll: Set<() => Promise<boolean>>
  let unsaved: ReturnType<typeof vi.fn>

  beforeEach(() => {
    saveAll = new Set()
    unsaved = vi.fn()
    vi.resetModules()
    vi.useFakeTimers()
    api = {
      customCss: {
        get: vi.fn(async () => ({ css: 'a{}', enabled: true, skipped: false })),
        save: vi.fn(async () => ({})),
        importFile: vi.fn(async () => null),
        exportFile: vi.fn(async () => true)
      }
    }
    vi.doMock(R + 'lib/api', () => ({
      api,
      setUnsaved: unsaved,
      onSaveAllRequest: (handler: () => Promise<boolean>) => {
        saveAll.add(handler)
        return () => saveAll.delete(handler)
      }
    }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock(R + 'lib/api')
  })

  const load = async () => {
    const m = await import('../../src/renderer/src/store/customCss')
    await m.useCustomCss.getState().load()
    return m
  }

  it('读进来就用上；打字停下 300 ms 后才用上、保存（停之前再打的字只存最后的）；开关关掉就不用', async () => {
    const { useCustomCss, activeCss, APPLY_DELAY } = await load()
    const s = () => useCustomCss.getState()
    expect(APPLY_DELAY).toBe(300)
    expect(activeCss(s())).toBe('a{}')
    s().edit('b{}')
    await vi.advanceTimersByTimeAsync(200)
    s().edit('c{}')
    await vi.advanceTimersByTimeAsync(299)
    expect(activeCss(s())).toBe('a{}')
    expect(api.customCss.save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(activeCss(s())).toBe('c{}')
    expect(api.customCss.save).toHaveBeenCalledTimes(1)
    expect(api.customCss.save).toHaveBeenCalledWith({ css: 'c{}' })
    await s().setEnabled(false)
    expect(api.customCss.save).toHaveBeenLastCalledWith({ enabled: false })
    expect(activeCss(s())).toBe('')
    // 没改的不再存
    await s().flush()
    expect(api.customCss.save).toHaveBeenCalledTimes(2)
  })

  it('超过 200 KB：显示说明，不用上、不存；改小了说明消失', async () => {
    const { useCustomCss, activeCss } = await load()
    const s = () => useCustomCss.getState()
    s().edit('a'.repeat(CUSTOM_CSS_MAX_BYTES + 1))
    await vi.advanceTimersByTimeAsync(1000)
    expect(s().error).toContain('自定义 CSS 太大了')
    expect(activeCss(s())).toBe('a{}')
    expect(api.customCss.save).not.toHaveBeenCalled()
    await expect(s().flush()).rejects.toThrow('太大了')
    s().edit('d{}')
    await vi.advanceTimersByTimeAsync(300)
    expect(s().error).toBe('')
    expect(activeCss(s())).toBe('d{}')
  })

  it('按住 ⌥ 启动：有要加载的才算跳过（不用上），「这次也加载」后用上；没有要加载的（空的、关着）不算', async () => {
    api.customCss.get.mockResolvedValueOnce({ css: 'a{}', enabled: true, skipped: true })
    const { useCustomCss, activeCss } = await load()
    expect(useCustomCss.getState().skipped).toBe(true)
    expect(activeCss(useCustomCss.getState())).toBe('')
    useCustomCss.getState().resume()
    expect(activeCss(useCustomCss.getState())).toBe('a{}')
    for (const stored of [
      { css: '  \n', enabled: true },
      { css: 'a{}', enabled: false }
    ]) {
      vi.resetModules()
      api.customCss.get.mockResolvedValueOnce({ ...stored, skipped: true })
      expect((await load()).useCustomCss.getState().skipped).toBe(false)
    }
  })

  it('恢复默认：清空、开关打开、马上存，返回原来的；撤销（restore）放回去', async () => {
    api.customCss.get.mockResolvedValueOnce({ css: 'a{}', enabled: false, skipped: false })
    const { useCustomCss, activeCss } = await load()
    const s = () => useCustomCss.getState()
    s().edit('typing{}')
    const previous = await s().reset()
    expect(previous).toEqual({ css: 'typing{}', enabled: false })
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: '', enabled: true })
    expect({ css: s().css, enabled: s().enabled, active: activeCss(s()) }).toEqual({ css: '', enabled: true, active: '' })
    // 打字的计时器已经取消：不会过一会儿又存回去
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.customCss.save).toHaveBeenCalledTimes(1)
    await s().restore(previous)
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: 'typing{}', enabled: false })
    expect({ css: s().css, enabled: s().enabled }).toEqual({ css: 'typing{}', enabled: false })
  })

  it('导入：先存好打着的；取消是 null；导入了换掉、用上，带回原来的（撤销用）；导出前先存', async () => {
    const { useCustomCss, activeCss } = await load()
    const s = () => useCustomCss.getState()
    s().edit('typing{}')
    expect(await s().importFile()).toBeNull()
    expect(api.customCss.save).toHaveBeenCalledWith({ css: 'typing{}' })
    api.customCss.importFile.mockResolvedValueOnce({ state: { css: 'file{}', enabled: true, skipped: false }, name: 'x.css' })
    expect(await s().importFile()).toEqual({ name: 'x.css', previous: { css: 'typing{}', enabled: true } })
    expect(activeCss(s())).toBe('file{}')
    s().edit('more{}')
    expect(await s().exportFile()).toBe(true)
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: 'more{}' })
    expect(api.customCss.exportFile).toHaveBeenCalledTimes(1)
  })

  it('打字停下前退出（⌘Q）：告诉主进程有没存的，「全部保存」等到存好；存好了就不算了', async () => {
    const { useCustomCss } = await load()
    const s = () => useCustomCss.getState()
    expect(unsaved).not.toHaveBeenCalledWith(true)
    s().edit('b{}')
    s().edit('c{}')
    expect(unsaved).toHaveBeenLastCalledWith(true)
    expect(saveAll.size).toBe(1)
    let done: boolean | undefined
    void Promise.all([...saveAll].map((h) => h())).then((r) => (done = r.every(Boolean)))
    await vi.advanceTimersByTimeAsync(299)
    expect(done).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.customCss.save).toHaveBeenCalledWith({ css: 'c{}' })
    expect(done).toBe(true)
    expect(unsaved).toHaveBeenLastCalledWith(false)
    expect(saveAll.size).toBe(0)
    // 存失败：「全部保存」得到 false（主进程不退出、说保存失败）
    api.customCss.save.mockRejectedValueOnce(new Error('磁盘满了'))
    s().edit('d{}')
    const failed = [...saveAll][0]()
    await vi.advanceTimersByTimeAsync(300)
    expect(await failed).toBe(false)
    // 恢复默认换掉了打着的字：不再等
    s().edit('e{}')
    expect(unsaved).toHaveBeenLastCalledWith(true)
    await s().reset()
    expect(unsaved).toHaveBeenLastCalledWith(false)
    // 不能用的字（太大）存不了：不算没存的
    s().edit('a'.repeat(CUSTOM_CSS_MAX_BYTES + 1))
    expect(saveAll.size).toBe(0)
  })

  it('引用了网上的地址：显示说明，不用上、不存；存着的这种也不用上', async () => {
    const { useCustomCss, activeCss } = await load()
    const s = () => useCustomCss.getState()
    s().edit('body { background: url(https://example.com/a.png) }')
    await vi.advanceTimersByTimeAsync(1000)
    expect(s().error).toBe('自定义 CSS 不能引用网上的地址：https://example.com/a.png。图片请换成 data: 地址。')
    expect(activeCss(s())).toBe('a{}')
    expect(api.customCss.save).not.toHaveBeenCalled()
    await expect(s().flush()).rejects.toThrow('不能引用网上的地址')
    vi.resetModules()
    api.customCss.get.mockResolvedValueOnce({ css: 'a { background: url(//example.com/x) }', enabled: true, skipped: false })
    const again = (await load()).useCustomCss.getState()
    expect(again.css).toBe('a { background: url(//example.com/x) }')
    expect(again.applied).toBe('')
    expect(again.error).toContain('不能引用网上的地址：//example.com/x')
  })

  it('存着的文件太大、没读进来：记下大小；存了新的 CSS 后清掉（开关不算）', async () => {
    api.customCss.get.mockResolvedValueOnce({ css: '', enabled: true, skipped: false, tooLarge: 250_000 })
    const { useCustomCss } = await load()
    const s = () => useCustomCss.getState()
    expect(s().fileTooLarge).toBe(250_000)
    await s().setEnabled(false)
    expect(s().fileTooLarge).toBe(250_000)
    s().edit('b{}')
    await vi.advanceTimersByTimeAsync(300)
    expect(s().fileTooLarge).toBe(0)
  })

  it('套用内置主题：马上用上、存好（开关打开），返回原来的；不能用的（网上的地址）报错、什么都不改', async () => {
    api.customCss.get.mockResolvedValueOnce({ css: 'a{}', enabled: false, skipped: false })
    const { useCustomCss, activeCss } = await load()
    const s = () => useCustomCss.getState()
    expect(await s().applyTheme('theme{}')).toEqual({ css: 'a{}', enabled: false })
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: 'theme{}', enabled: true })
    expect(activeCss(s())).toBe('theme{}')
    expect(s().trial).toBeNull()
    await expect(s().applyTheme('a { background: url(https://x.example/a.png) }')).rejects.toThrow('不能引用网上的地址')
    expect(s().css).toBe('theme{}')
  })

  it('试用主题工坊的主题：马上用上但不存；15 秒内不「保留」就自动撤销（放回原来的、存好，再告诉界面），这次按住 ⌥ 跳过的照样不加载', async () => {
    api.customCss.get.mockResolvedValueOnce({ css: 'a{}', enabled: false, skipped: false })
    const { useCustomCss, activeCss, TRIAL_SECONDS } = await load()
    const s = () => useCustomCss.getState()
    expect(TRIAL_SECONDS).toBe(15)
    const onTimeout = vi.fn()
    const start = Date.now()
    expect(await s().applyTheme('stranger{}', { name: '夜航', onTimeout })).toEqual({ css: 'a{}', enabled: false })
    expect({ css: s().css, enabled: s().enabled, active: activeCss(s()) }).toEqual({ css: 'stranger{}', enabled: true, active: 'stranger{}' })
    expect(s().trial).toEqual({ name: '夜航', until: start + 15_000 })
    // 试用时退出、崩溃：存着的还是原来的
    expect(api.customCss.save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(14_999)
    expect(s().trial).not.toBeNull()
    expect(onTimeout).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(s().trial).toBeNull()
    expect({ css: s().css, enabled: s().enabled, active: activeCss(s()) }).toEqual({ css: 'a{}', enabled: false, active: '' })
    expect(api.customCss.save).toHaveBeenCalledWith({ css: 'a{}', enabled: false })
    expect(onTimeout).toHaveBeenCalledTimes(1)

    // 按住 ⌥ 启动（原来的可能就是写坏了的）：套用时用上新的，自动撤销后原来的照样不加载
    vi.resetModules()
    api.customCss.get.mockResolvedValueOnce({ css: 'broken{}', enabled: true, skipped: true })
    const again = await load()
    const t = () => again.useCustomCss.getState()
    await t().applyTheme('stranger{}', { name: '夜航' })
    expect(again.activeCss(t())).toBe('stranger{}')
    await vi.advanceTimersByTimeAsync(15_000)
    expect({ css: t().css, skipped: t().skipped, active: again.activeCss(t()) }).toEqual({ css: 'broken{}', skipped: true, active: '' })
  })

  it('试用时点「保留」：存下来（开关一起），不再自动撤销；点「撤销」：马上放回去；又打字、套用别的：当作保留', async () => {
    const { useCustomCss, activeCss } = await load()
    const s = () => useCustomCss.getState()
    await s().applyTheme('stranger{}', { name: '夜航' })
    await s().keepTrial()
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: 'stranger{}', enabled: true })
    expect(s().trial).toBeNull()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(activeCss(s())).toBe('stranger{}')
    expect(api.customCss.save).toHaveBeenCalledTimes(1)
    // 撤销
    await s().applyTheme('other{}', { name: '薄荷' })
    await s().revertTrial()
    expect({ css: s().css, trial: s().trial }).toEqual({ css: 'stranger{}', trial: null })
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: 'stranger{}', enabled: true })
    // 试用时在编辑器里打字：能打字说明没弄坏，先存下试用的，再存打的字；不会过一会儿又撤销
    await s().applyTheme('third{}', { name: '晨光' })
    const n = api.customCss.save.mock.calls.length
    s().edit('third{} b{}')
    expect(s().trial).toBeNull()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(api.customCss.save.mock.calls.slice(n)).toEqual([[{ css: 'third{}', enabled: true }], [{ css: 'third{} b{}' }]])
    expect(activeCss(s())).toBe('third{} b{}')
    // 试用时又套用一个：前一个当作保留，新的照样试用，撤销回到前一个
    await s().applyTheme('fourth{}', { name: 'A' })
    expect(await s().applyTheme('fifth{}', { name: 'B' })).toEqual({ css: 'fourth{}', enabled: true })
    expect(api.customCss.save).toHaveBeenLastCalledWith({ css: 'fourth{}', enabled: true })
    expect(s().trial?.name).toBe('B')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(s().css).toBe('fourth{}')
  })

  it('保存失败：显示说明', async () => {
    const { useCustomCss } = await load()
    api.customCss.save.mockRejectedValueOnce(new Error('磁盘满了'))
    useCustomCss.getState().edit('b{}')
    await vi.advanceTimersByTimeAsync(300)
    expect(useCustomCss.getState().error).toBe('自定义 CSS 没保存：磁盘满了')
  })
})
