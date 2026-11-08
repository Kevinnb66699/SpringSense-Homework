// ⌘B / ⌘I 光标在词中间时加在哪个词上、⌘K 选中的是不是网址（markdownFormat.ts，即时渲染和「源码 + 预览」共用）
import { describe, expect, it } from 'vitest'
import { linkUrl, wordAt } from '../../src/renderer/src/components/workspace/markdownFormat'

/** 原文里的 | 是光标：返回光标所在的词（没有是 null） */
function word(marked: string): string | null {
  const at = marked.indexOf('|')
  const text = marked.replace('|', '')
  const w = wordAt(text, at)
  return w && text.slice(w[0], w[1])
}

describe('光标所在的词', () => {
  it('字母、数字、下划线连着的是一个词（别的语言的字母也算）', () => {
    expect(word('one t|wo three')).toBe('two')
    expect(word('snake_c|ase()')).toBe('snake_case')
    expect(word('v2|0 版本')).toBe('v20')
    expect(word('caf|é au lait')).toBe('café')
  })
  it('连着的汉字是一个词，标点、空格、字母把它分开', () => {
    expect(word('这是重|点内容，后面')).toBe('这是重点内容')
    expect(word('「重|点」')).toBe('重点')
    expect(word('中文a|bc')).toBe('abc')
    // 扩展区的汉字（两个 UTF-16）
    expect(word('𠀀|𠀁字')).toBe('𠀀𠀁字')
  })
  it('在词的开头、结尾、空格或标点旁边、汉字和字母之间：不算在词里', () => {
    for (const marked of ['|one', 'one|', 'one | two', 'one|, two', '中文|abc', '「|重点」', '|', '**|**', 'a|​b']) expect(word(marked)).toBeNull()
  })
})

describe('选中的是不是网址', () => {
  it('http://、https://、mailto: 开头、中间没有空格的是（两头的空白去掉）', () => {
    expect(linkUrl('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c')
    expect(linkUrl(' http://x.cn ')).toBe('http://x.cn')
    expect(linkUrl('mailto:me@example.com')).toBe('mailto:me@example.com')
  })
  it('别的不是：普通的字、只有 https://、中间有空格、没有协议的', () => {
    for (const text of ['two', 'https://', 'https://a b', 'example.com', 'www.example.com', 'ftp://x']) expect(linkUrl(text)).toBeNull()
  })
})
