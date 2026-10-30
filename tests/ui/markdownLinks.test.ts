// Markdown 里的链接点了去哪（#26）：解析成网页 / 锚点 / 仓库里的文件 / 打不开，GitHub 式的标题锚点；主进程和渲染进程共用的外部链接检查
import { describe, expect, it } from 'vitest'
import { externalUrl } from '@shared/externalUrl'
import { toFileUrl } from '@shared/fileUrl'
import { headingSlug, linkLabel, linkRefDest, resolveLink, slugger } from '../../src/renderer/src/components/workspace/markdownLinks'

const docPath = 'assignment-06/README.md'
// 只读预览里 Lute 给相对链接加的前缀（课程 id 里有空格时也要能去掉）
const base = `${toFileUrl('c id', 'assignment-06')}/`

describe('externalUrl', () => {
  it('http / https / mailto 返回规范化的地址', () => {
    expect(externalUrl('https://github.com/settings/tokens')).toBe('https://github.com/settings/tokens')
    expect(externalUrl('  HTTPS://Example.com ')).toBe('https://example.com/')
    expect(externalUrl('http://www.example.com/a?b=1#c')).toBe('http://www.example.com/a?b=1#c')
    expect(externalUrl('mailto:t@example.com')).toBe('mailto:t@example.com')
  })

  it('别的协议、没写 // 的、不是字符串的、太长的都不行', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'hwfile://repo/c/a.md', 'data:text/html,<b>', 'ftp://example.com', 'http:foo', 'https:/x', '//evil.com/x', 'example.com', '', 42, null, `https://example.com/${'a'.repeat(9000)}`])
      expect(externalUrl(bad), String(bad).slice(0, 40)).toBeNull()
  })
})

describe('resolveLink', () => {
  const r = (href: string | null, b?: string): ReturnType<typeof resolveLink> => resolveLink(href, { base: b, docPath })

  it('PHY1 作业 README 里的同目录文件：预览里加了前缀的、编辑器里的原文（Lute 转成了 %XX）', () => {
    const file = { kind: 'file', path: 'assignment-06/20261029_测试1.md', anchor: null }
    expect(r(`${base}20261029_%E6%B5%8B%E8%AF%951.md`, base)).toEqual(file)
    expect(r('20261029_%E6%B5%8B%E8%AF%951.md')).toEqual(file)
    expect(r('20261029_测试1.md')).toEqual(file)
    expect(r('./20261029_测试1.md')).toEqual(file)
  })

  it('中文名、空格写成 %20、子文件夹、文件夹（写成 / 结尾的保留结尾的 /）', () => {
    expect(r('数学提示.md')).toEqual({ kind: 'file', path: 'assignment-06/数学提示.md', anchor: null })
    expect(r('my%20file.md')).toEqual({ kind: 'file', path: 'assignment-06/my file.md', anchor: null })
    expect(r(`${base}assets/a%20b.py`, base)).toEqual({ kind: 'file', path: 'assignment-06/assets/a b.py', anchor: null })
    expect(r('./assets/')).toEqual({ kind: 'file', path: 'assignment-06/assets/', anchor: null })
    expect(r('assets')).toEqual({ kind: 'file', path: 'assignment-06/assets', anchor: null })
    expect(r('results//x.csv')).toEqual({ kind: 'file', path: 'assignment-06/results/x.csv', anchor: null })
  })

  it('去掉 ?参数，# 后面的是锚点；只有 ?参数 / 指向自己的 # 是这个文档里的锚点', () => {
    expect(r('./a.md?x=1#sec')).toEqual({ kind: 'file', path: 'assignment-06/a.md', anchor: 'sec' })
    expect(r(`${base}?x=1`, base)).toEqual({ kind: 'file', path: docPath, anchor: null })
    expect(r('README.md#%E7%AC%AC%E4%BA%8C%E8%8A%82')).toEqual({ kind: 'anchor', id: '第二节' })
  })

  it('#锚点（脚注、GitHub 式标题锚点，预览里也加了前缀）', () => {
    expect(r(`${base}#footnotes-def-1`, base)).toEqual({ kind: 'anchor', id: 'footnotes-def-1' })
    expect(r('#footnotes-ref-1', base)).toEqual({ kind: 'anchor', id: 'footnotes-ref-1' })
    expect(r(`${base}#3-%E9%99%80%E8%9E%BA%E4%BB%AA-%E5%8E%9F%E7%90%86-q1`, base)).toEqual({ kind: 'anchor', id: '3-陀螺仪-原理-q1' })
    expect(r('#100%')).toEqual({ kind: 'anchor', id: '100%' })
  })

  it('别的作业文件夹、仓库根目录（/ 开头，和 GitHub 一样）', () => {
    expect(r('../assignment-03/assignment-03.md')).toEqual({ kind: 'file', path: 'assignment-03/assignment-03.md', anchor: null })
    expect(r(`${base}../assignment-03/assignment-03.md`, base)).toEqual({ kind: 'file', path: 'assignment-03/assignment-03.md', anchor: null })
    expect(r('/assignment-02/a.md')).toEqual({ kind: 'file', path: 'assignment-02/a.md', anchor: null })
    expect(r('../assignment-05/')).toEqual({ kind: 'file', path: 'assignment-05/', anchor: null })
    expect(r(`${base}../assignment-05/?x=1#y`, base)).toEqual({ kind: 'file', path: 'assignment-05/', anchor: 'y' })
    expect(resolveLink('a.md', { docPath: 'README.md' })).toEqual({ kind: 'file', path: 'a.md', anchor: null })
  })

  it('网页和邮件', () => {
    expect(r('HTTPS://Example.com')).toEqual({ kind: 'external', url: 'https://example.com/' })
    expect(r('http://example.com/a', base)).toEqual({ kind: 'external', url: 'http://example.com/a' })
    expect(r('mailto:t@example.com')).toEqual({ kind: 'external', url: 'mailto:t@example.com' })
  })

  it('跑出仓库、.git、//别的网站、反斜杠、别的协议、空链接都打不开', () => {
    for (const href of [
      '../../../etc/passwd',
      '../../x.md',
      'a/%2e%2e/%2e%2e/%2e%2e/x',
      'a%2F..%2F..%2F..%2Fx',
      '.git/config',
      '../.GIT/config',
      '/',
      '//evil.com/x',
      'C:%5Cx.md',
      'a\\b.md',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'hwfile://repo/other/x.md',
      'http:foo',
      '',
      '   '
    ])
      expect(r(href)?.kind, href).toBe('blocked')
    // Lute 把 javascript: 这类链接清成了空的 href
    expect(r('', base)).toEqual({ kind: 'blocked', href: '' })
    expect(r(null)).toBeNull()
  })

  it('鼠标停在链接上时显示它指向哪里', () => {
    expect(linkLabel({ kind: 'external', url: 'https://example.com/' })).toBe('https://example.com/')
    expect(linkLabel({ kind: 'file', path: 'assignment-06/a.md', anchor: 'sec' })).toBe('assignment-06/a.md#sec')
    expect(linkLabel({ kind: 'file', path: 'assignment-06/a.md', anchor: null })).toBe('assignment-06/a.md')
    expect(linkLabel({ kind: 'anchor', id: '第二节' })).toBe('#第二节')
    expect(linkLabel({ kind: 'blocked', href: 'javascript:alert(1)' })).toBe('javascript:alert(1)')
  })
})

describe('引用式链接 [文字][标签]', () => {
  const defs = '[ref]: notes.md\n[My  Label]: <my file.md>\n[ref]: other.md\n  [x]: https://example.com/x "标题"'
  it('在「[标签]: 地址」里找，标签不分大小写、连续的空白算一个，同名的用第一个', () => {
    expect(linkRefDest('[ref]', defs)).toBe('notes.md')
    expect(linkRefDest('[REF]', defs)).toBe('notes.md')
    expect(linkRefDest('[my label]', defs)).toBe('my file.md')
    expect(linkRefDest('[x]', defs)).toBe('https://example.com/x')
    expect(linkRefDest('ref', defs)).toBe('notes.md')
  })

  it('找不到返回 null', () => {
    expect(linkRefDest('[nope]', defs)).toBeNull()
    expect(linkRefDest('[ref]', '')).toBeNull()
    expect(linkRefDest('[]', defs)).toBeNull()
  })
})

describe('标题锚点（和 GitHub 一样）', () => {
  it('小写、去掉标点、空格换成 -', () => {
    expect(headingSlug('3. 陀螺仪 原理 (Q1)')).toBe('3-陀螺仪-原理-q1')
    expect(headingSlug('What should I do?')).toBe('what-should-i-do')
    expect(headingSlug('  Hello World Intro ')).toBe('hello-world-intro')
    expect(headingSlug('第二节：受力分析')).toBe('第二节受力分析')
    expect(headingSlug('snake_case & kebab-case')).toBe('snake_case--kebab-case')
  })

  it('重名的依次加 -1、-2', () => {
    const slug = slugger()
    expect(['小结', '小结', 'Intro', '小结', '小结-1'].map(slug)).toEqual(['小结', '小结-1', 'intro', '小结-2', '小结-1-1'])
  })
})
