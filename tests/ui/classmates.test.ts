// 看板上同学提交情况的小工具：按作业取数据、卡片显示什么、先打开哪个文件、怎么预览
import { describe, expect, it } from 'vitest'
import type { ClassmateFolder, CourseClassmates } from '@shared/types'
import { CLASSMATE_PREVIEW_MAX, fromClassmateFileUrl, toClassmateFileUrl } from '@shared/fileUrl'
import { classmatePreviewKind, firstFileOf } from '../../src/renderer/src/hooks/useClassmateViewer'
import { cardClassmates, classmatesFor } from '../../src/renderer/src/store/classmates'

const view = (patch: Partial<CourseClassmates> = {}): CourseClassmates => ({
  courseId: 'me__2026-PHY1',
  unavailable: null,
  total: 5,
  unknown: 1,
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
    expect(cardClassmates(classmatesFor(view(), 'assignment-01'))).toEqual({ submitted: 2, total: 5, unavailable: false, checking: false })
  })

  it('缺 Token 显示入口；课程库不在 GitHub 上、没有课程库时不显示', () => {
    expect(cardClassmates(classmatesFor(view({ unavailable: '需要 GitHub Token', needsToken: true, total: null }), 'a'))).toEqual({
      submitted: 0,
      total: null,
      unavailable: true,
      checking: false
    })
    expect(cardClassmates(classmatesFor(view({ unavailable: '课程库不在 GitHub 上', total: null }), 'a'))).toBeNull()
  })

  it('第一次查询中：总数未知', () => {
    expect(cardClassmates(classmatesFor(view({ total: null, submitted: {}, checking: true }), 'assignment-01'))).toEqual({
      submitted: 0,
      total: null,
      unavailable: false,
      checking: true
    })
  })
})

describe('同学文件的查看', () => {
  const folder = (paths: string[]): ClassmateFolder => ({
    login: 'alice',
    dir: 'a1',
    repo: 'alice/2026-PHY1',
    branch: 'main',
    webUrl: '',
    exists: true,
    files: paths.map((path) => ({ path, size: 1 })),
    truncated: false
  })

  it('先打开他自己写的 Markdown，其次 README，再其次第一个文件', () => {
    expect(firstFileOf(folder(['a1/README.md', 'a1/answer.md', 'a1/x.png']))).toBe('a1/answer.md')
    expect(firstFileOf(folder(['a1/data.csv', 'a1/README.md']))).toBe('a1/README.md')
    expect(firstFileOf(folder(['a1/data.csv']))).toBe('a1/data.csv')
    expect(firstFileOf(folder([]))).toBeNull()
  })

  it('文本读内容；图片、PDF 用地址显示（太大就去 GitHub 看）；视频等去 GitHub 看', () => {
    expect(classmatePreviewKind('a1/answer.md', 10)).toBe('text')
    expect(classmatePreviewKind('a1/main.py', 10)).toBe('text')
    expect(classmatePreviewKind('a1/fig.PNG', 10)).toBe('image')
    expect(classmatePreviewKind('a1/report.pdf', 10)).toBe('pdf')
    expect(classmatePreviewKind('a1/report.pdf', CLASSMATE_PREVIEW_MAX + 1)).toBe('external')
    expect(classmatePreviewKind('a1/demo.mp4', 10)).toBe('external')
  })

  it('hwfile://classmate/ 地址可以解析回来（中文、空格、# 都编码）', () => {
    const url = toClassmateFileUrl('me__2026-PHY1', 'alice', 'a1/图 1 #2.png')
    expect(url).toBe('hwfile://classmate/me__2026-PHY1/alice/a1/%E5%9B%BE%201%20%232.png')
    expect(fromClassmateFileUrl(url)).toEqual({ courseId: 'me__2026-PHY1', login: 'alice', path: 'a1/图 1 #2.png' })
    expect(fromClassmateFileUrl('hwfile://repo/me__2026-PHY1/a1/x.png')).toBeNull()
    expect(fromClassmateFileUrl('hwfile://classmate/only-course')).toBeNull()
  })
})
