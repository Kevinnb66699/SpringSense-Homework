// 外观壁纸 →「自定义 CSS」的渲染层部分：点变量插进编辑器的字；搜索变量；
// store（打字停下 300 ms 才生效、保存，太大的不用不存，开关、按住 ⌥ 启动、恢复默认 / 撤销）。api 换成假的
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CUSTOM_CSS_MAX_BYTES } from '../../src/shared/customCss'
import { braceDepth, declaration, declarationInsert, variableMatches } from '../../src/renderer/src/theme/cssVariables'

describe('点变量插进编辑器', () => {
  const decl = declaration('--ss-primary', '#3355C8')

  it('一行声明带 !important；没有值时写 initial', () => {
    expect(decl).toBe('--ss-primary: #3355C8 !important;')
    expect(declaration('--x', '')).toBe('--x: initial !important;')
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

  beforeEach(() => {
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
    vi.doMock(R + 'lib/api', () => ({ api }))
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

  it('保存失败：显示说明', async () => {
    const { useCustomCss } = await load()
    api.customCss.save.mockRejectedValueOnce(new Error('磁盘满了'))
    useCustomCss.getState().edit('b{}')
    await vi.advanceTimersByTimeAsync(300)
    expect(useCustomCss.getState().error).toBe('自定义 CSS 没保存：磁盘满了')
  })
})
