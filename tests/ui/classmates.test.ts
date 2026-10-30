// 看板上同学提交情况的小工具：按作业取数据、卡片显示什么、先打开哪个文件、怎么预览
import { describe, expect, it } from 'vitest'
import type { ClassmateFolder, CourseClassmates } from '@shared/types'
import { CLASSMATE_PREVIEW_MAX, CLASSMATE_TEXT_MAX, fromClassmateFileUrl, toClassmateFileUrl } from '@shared/fileUrl'
import { isLocalSource, styleLoads } from '../../src/renderer/src/components/workspace/untrustedHtml'
import { classmatePreviewKind, firstFileOf } from '../../src/renderer/src/hooks/useClassmateViewer'
import { cardClassmates, classmatesFor } from '../../src/renderer/src/store/classmates'

const view = (patch: Partial<CourseClassmates> = {}): CourseClassmates => ({
  courseId: 'me__2026-PHY1',
  unavailable: null,
  total: 5,
  unknown: 1,
  unchecked: 0,
  submitted: { 'assignment-01': ['alice', 'bob'] },
  checkedAt: '2026-10-20T02:00:00.000Z',
  checking: false,
  error: null,
  ...patch
})

describe('classmatesFor / cardClassmates', () => {
  it('按作业文件夹（区分大小写）取已提交的同学', () => {
    expect(classmatesFor(view(), 'assignment-01')?.submitted).toEqual(['alice', 'bob'])
    expect(classmatesFor(view(), 'Assignment-01')?.submitted).toEqual([])
    // 原型链上的名字不算
    expect(classmatesFor(view(), 'constructor')?.submitted).toEqual([])
    expect(classmatesFor(undefined, 'assignment-01')).toBeNull()
    expect(cardClassmates(classmatesFor(view(), 'assignment-01'))).toEqual({ submitted: 2, total: 5, unavailable: false, checking: false, unchecked: 0 })
  })

  it('有同学这次没查到（网络、限流）：卡片知道数字可能偏少', () => {
    expect(cardClassmates(classmatesFor(view({ unchecked: 2 }), 'assignment-01'))).toMatchObject({ submitted: 2, total: 5, unchecked: 2 })
  })

  it('Token 失效（查过但失败）：不是"查不了"，卡片照常显示，弹窗给「去设置」', () => {
    const c = classmatesFor(view({ total: null, submitted: {}, needsToken: true, error: 'GitHub Token 无效或已过期，请在设置中重新设置' }), 'assignment-01')
    expect(c).toMatchObject({ needsToken: true, unavailable: null })
    expect(cardClassmates(c)).toEqual({ submitted: 0, total: null, unavailable: false, checking: false, unchecked: 0 })
  })

  it('缺 Token 显示入口；课程库不在 GitHub 上、没有课程库时不显示', () => {
    expect(cardClassmates(classmatesFor(view({ unavailable: '需要 GitHub Token', needsToken: true, total: null }), 'a'))).toEqual({
      submitted: 0,
      total: null,
      unavailable: true,
      checking: false,
      unchecked: 0
    })
    expect(cardClassmates(classmatesFor(view({ unavailable: '课程库不在 GitHub 上', total: null }), 'a'))).toBeNull()
  })

  it('第一次查询中：总数未知', () => {
    expect(cardClassmates(classmatesFor(view({ total: null, submitted: {}, checking: true }), 'assignment-01'))).toEqual({
      submitted: 0,
      total: null,
      unavailable: false,
      checking: true,
      unchecked: 0
    })
  })
})

describe('同学文件的查看', () => {
  /** 路径前加 * 表示同学改过的文件；sizes：文件大小（默认 1 字节） */
  const folder = (paths: string[], sizes: Record<string, number> = {}): ClassmateFolder => ({
    login: 'alice',
    dir: 'a1',
    repo: 'alice/2026-PHY1',
    branch: 'main',
    webUrl: '',
    exists: true,
    files: paths.map((p) => ({ path: p.replace(/^\*/, ''), size: sizes[p.replace(/^\*/, '')] ?? 1, changed: p.startsWith('*') })),
    truncated: false
  })

  it('先打开他改过的 Markdown，其次他改过的代码，再其次他改过的其它文件；老师放的 Markdown 不当成他的作业', () => {
    // 他改过的排在前面（主进程排好的）
    expect(firstFileOf(folder(['*a1/fig.png', '*a1/answer.md', 'a1/Q1_word_tokenizer.md', 'a1/README.md']))).toBe('a1/answer.md')
    expect(firstFileOf(folder(['*a1/fig.png', '*a1/main.py', 'a1/Q1_word_tokenizer.md', 'a1/README.md']))).toBe('a1/main.py')
    expect(firstFileOf(folder(['*a1/fig.png', 'a1/Q1_word_tokenizer.md', 'a1/README.md']))).toBe('a1/fig.png')
    // 他直接把答案写在 README 里
    expect(firstFileOf(folder(['*a1/README.md', 'a1/Q1_word_tokenizer.md']))).toBe('a1/README.md')
  })

  it('他改过的数据文件（csv、json 等）排在代码后面；太大（超过 5 MB）、不能预览的不自动打开', () => {
    const big = { 'a2/AB_NYC_2019.csv': 6.9 * 1024 * 1024 }
    expect(firstFileOf(folder(['*a2/AB_NYC_2019.csv', '*a2/analysis_raw.py'], big))).toBe('a2/analysis_raw.py')
    expect(firstFileOf(folder(['*a2/data.csv', '*a2/results.json', '*a2/main.py', '*a2/fig.png']))).toBe('a2/main.py')
    expect(firstFileOf(folder(['*a2/data.csv', '*a2/fig.png']))).toBe('a2/data.csv')
    expect(firstFileOf(folder(['*a2/AB_NYC_2019.csv', '*a2/demo.mp4', '*a2/fig.png', 'a2/README.md'], big))).toBe('a2/fig.png')
    expect(firstFileOf(folder(['*a2/AB_NYC_2019.csv', 'a2/README.md'], big))).toBe('a2/README.md')
    expect(firstFileOf(folder(['*a2/AB_NYC_2019.csv', '*a2/demo.mp4'], big))).toBeNull()
  })

  it('Office 文档、压缩包、模型文件等（按扩展名看不出是二进制）不当成代码，也不自动打开', () => {
    expect(firstFileOf(folder(['*a2/model.pkl', '*a2/results.csv', '*a2/train.py']))).toBe('a2/train.py')
    expect(firstFileOf(folder(['*a2/data.csv', '*a2/fig.png', '*a2/report.docx']))).toBe('a2/data.csv')
    expect(firstFileOf(folder(['*a2/archive.zip', '*a2/weights.npz', '*a2/fig.png']))).toBe('a2/fig.png')
    expect(firstFileOf(folder(['*a2/slides.pptx', 'a2/README.md']))).toBe('a2/README.md')
    expect(firstFileOf(folder(['*a2/archive.zip']))).toBeNull()
    // 不认识的扩展名照样当成代码（课上的 Lean、MATLAB 等）
    expect(firstFileOf(folder(['*a2/fig.png', '*a2/S01_Calculating.lean']))).toBe('a2/S01_Calculating.lean')
  })

  it('查不到他改了什么：先看 README，再其次第一个文件（不挑老师放的 Markdown）', () => {
    expect(firstFileOf(folder(['a1/Q1_word_tokenizer.md', 'a1/README.md', 'a1/x.png']))).toBe('a1/README.md')
    expect(firstFileOf(folder(['a1/data.csv', 'a1/Q1.md']))).toBe('a1/data.csv')
    expect(firstFileOf(folder([]))).toBeNull()
  })

  it('同学的 Markdown 只加载他作业库里的文件和内嵌图片，外部地址一律不加载', () => {
    expect(isLocalSource('hwfile://classmate/me__2026-PHY1/alice/a1/fig.png')).toBe(true)
    expect(isLocalSource('data:image/png;base64,AAAA')).toBe(true)
    expect(isLocalSource('https://tracker.example/pixel.png?viewer=1')).toBe(false)
    expect(isLocalSource('//tracker.example/pixel.png')).toBe(false)
    expect(isLocalSource('http://127.0.0.1:1/x.png')).toBe(false)
    // 自己的作业库（hwfile://repo/）也不让同学的内容引用
    expect(isLocalSource('hwfile://repo/me__2026-PHY1/secret.png')).toBe(false)
    expect(styleLoads('background-image:url(https://tracker.example/bg.png)')).toBe(true)
    expect(styleLoads('background: -webkit-image-set("https://tracker.example/a.png" 1x)')).toBe(true)
    expect(styleLoads('background:\\75 rl(https://tracker.example/a.png)')).toBe(true)
    expect(styleLoads('color: red; text-align: center')).toBe(false)
  })

  it('文本读内容；图片、PDF 用地址显示；太大（文本 5 MB、图片 / PDF 25 MB）、视频等去 GitHub 看', () => {
    expect(classmatePreviewKind('a1/answer.md', 10)).toBe('text')
    expect(classmatePreviewKind('a1/main.py', 10)).toBe('text')
    expect(classmatePreviewKind('a1/fig.PNG', 10)).toBe('image')
    expect(classmatePreviewKind('a1/report.pdf', 10)).toBe('pdf')
    expect(classmatePreviewKind('a1/report.pdf', CLASSMATE_PREVIEW_MAX)).toBe('pdf')
    expect(classmatePreviewKind('a1/report.pdf', CLASSMATE_PREVIEW_MAX + 1)).toBe('large')
    expect(classmatePreviewKind('a1/demo.mp4', 10)).toBe('external')
    // 文本超过 5 MB（常见的是数据集）：不读，说明太大
    expect(classmatePreviewKind('a2/AB_NYC_2019.csv', CLASSMATE_TEXT_MAX)).toBe('text')
    expect(classmatePreviewKind('a2/AB_NYC_2019.csv', 6.9 * 1024 * 1024)).toBe('large')
  })

  it('hwfile://classmate/ 地址可以解析回来（中文、空格、# 都编码）', () => {
    const url = toClassmateFileUrl('me__2026-PHY1', 'alice', 'a1/图 1 #2.png')
    expect(url).toBe('hwfile://classmate/me__2026-PHY1/alice/a1/%E5%9B%BE%201%20%232.png')
    expect(fromClassmateFileUrl(url)).toEqual({ courseId: 'me__2026-PHY1', login: 'alice', path: 'a1/图 1 #2.png' })
    expect(fromClassmateFileUrl('hwfile://repo/me__2026-PHY1/a1/x.png')).toBeNull()
    expect(fromClassmateFileUrl('hwfile://classmate/only-course')).toBeNull()
  })
})
