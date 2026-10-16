import { describe, expect, it } from 'vitest'
import { deadlineLine, extractByRules, looksLikeAssignmentDir } from '../src/main/core/deadlineRules'
import type { ExtractInput } from '../src/main/core/extractor'

function input(readme: string | null, publishedAt: string | null = '2026-10-08T14:56:16+08:00', dir = 'assignment-02'): ExtractInput {
  return { courseName: '2026-PHY1', dir, readme, files: [], publishedAt, deadlineWrittenAt: null, now: '2026-10-16T10:00:00+08:00' }
}

const deadlineOf = (readme: string, publishedAt?: string): string | null => extractByRules(input(readme, publishedAt)).deadline

describe('extractByRules · 真实课程库写法', () => {
  it('绝对日期（带星期与时刻）', () => {
    const r = extractByRules(input('# Assignment 1：微积分溯源\n\n**提交截止时间：2026 年 9 月 29 日（星期二）21:00 前，北京时间（UTC+8）。**\n', '2026-09-20T10:00:00+08:00'))
    expect(r.deadline).toBe('2026-09-29T21:00:00+08:00')
    expect(r.deadlineText).toBe('提交截止时间：2026 年 9 月 29 日（星期二）21:00 前，北京时间（UTC+8）。')
    expect(r.source).toBe('regex')
  })

  it('本周日 21:00 以发布时间（周四）为基准', () => {
    const r = extractByRules(input('# 作业 2\n\n## 规则\n- 截止时间：本周日 21:00\n', '2026-10-08T14:56:16+08:00'))
    expect(r.deadline).toBe('2026-10-11T21:00:00+08:00')
    expect(r.deadlineText).toBe('截止时间：本周日 21:00')
  })

  it('只有月日、没有时刻 → 当年 23:59', () => {
    expect(deadlineOf('# 题目\n\n1. 阅读材料\n2. 完成练习\n3. 截止日期10月16日。\n', '2026-10-13T09:00:00+08:00')).toBe('2026-10-16T23:59:00+08:00')
  })

  it('没有截止时间 → null', () => {
    const r = extractByRules(input('# Project 1：数据分析\n\n完成 notebook 中的练习，结果写在 answer.md。\n'))
    expect(r.deadline).toBeNull()
    expect(r.deadlineText).toBeNull()
  })

  it('CODE 目录不是作业', () => {
    expect(extractByRules(input('代码统一放在这里\n', null, 'CODE')).isAssignment).toBe(false)
  })
})

describe('extractByRules · 日期格式', () => {
  const pub = '2026-10-08T14:56:16+08:00' // 周四
  it.each([
    ['截止：2026-10-16', '2026-10-16T23:59:00+08:00'],
    ['Deadline: 2026/10/16 18:00', '2026-10-16T18:00:00+08:00'],
    ['due 10/16', '2026-10-16T23:59:00+08:00'],
    ['截止时间：下周三', '2026-10-14T23:59:00+08:00'],
    ['截止：周五 23:59', '2026-10-09T23:59:00+08:00'],
    ['截止：周四 10:00', '2026-10-15T10:00:00+08:00'], // 发布当天 10:00 已过 → 下一个周四
    ['截止：这周六', '2026-10-10T23:59:00+08:00'],
    ['截止时间：10月20日 晚上 9 点', '2026-10-20T21:00:00+08:00'],
    ['截止：10 月 18 号（周日）21：00', '2026-10-18T21:00:00+08:00'],
    ['请于 10月18日 前提交', '2026-10-18T23:59:00+08:00']
  ])('%s', (line, expected) => {
    expect(deadlineOf(`# 作业\n\n${line}\n`, pub)).toBe(expected)
  })

  it('缺年份：比发布时间早 30 天以上算明年', () => {
    expect(deadlineOf('截止：1月5日', '2026-12-20T10:00:00+08:00')).toBe('2027-01-05T23:59:00+08:00')
    expect(deadlineOf('截止：12月1日', '2026-12-20T10:00:00+08:00')).toBe('2026-12-01T23:59:00+08:00')
  })

  it('不在无关键字的行里找日期', () => {
    expect(deadlineOf('# 作业\n\n本次作业使用 2026-10-01 的数据，下周三课上讲评。\n', pub)).toBeNull()
  })

  it('明确写"截止"的行优先于只写"提交"的行', () => {
    expect(deadlineOf('- 提交到 2026-10-01 新建的仓库\n- 截止：2026-10-20 21:00\n', pub)).toBe('2026-10-20T21:00:00+08:00')
  })

  it('不存在的日期忽略', () => {
    expect(deadlineOf('截止：2026-02-30', pub)).toBeNull()
  })

  it('没有发布时间时以当前时间为基准', () => {
    expect(extractByRules(input('截止：本周日 21:00', null)).deadline).toBe('2026-10-18T21:00:00+08:00')
  })

  it('相对日期优先以截止时间写入时间为基准（文件夹可能更早就建好了）', () => {
    const r = extractByRules({ ...input('截止时间：本周日 21:00', '2026-09-29T10:00:00+08:00'), deadlineWrittenAt: '2026-10-13T09:00:00+08:00' })
    expect(r.deadline).toBe('2026-10-18T21:00:00+08:00')
  })

  it('缺年份以截止时间写入时间推断年份', () => {
    const r = extractByRules({ ...input('截止时间：10月16日 21:00', '2026-09-20T10:00:00+08:00'), deadlineWrittenAt: '2026-09-20T10:00:00+08:00' })
    expect(r.deadline).toBe('2026-10-16T21:00:00+08:00')
  })

  it.each([
    ['截止时间：10 月 16 日晚上 9:00', '2026-10-16T21:00:00+08:00'],
    ['截止时间：10月16日 下午 5:00', '2026-10-16T17:00:00+08:00'],
    ['截止：本周五晚上9:30', '2026-10-09T21:30:00+08:00'],
    ['截止：10月16日傍晚 6:30', '2026-10-16T18:30:00+08:00'],
    ['截止：10月16日 下午 17:00', '2026-10-16T17:00:00+08:00'],
    ['截止：10月16日上午 9:00', '2026-10-16T09:00:00+08:00'],
    ['截止：10月16日凌晨 1:00', '2026-10-16T01:00:00+08:00'],
    ['截止：10月16日中午 12 点', '2026-10-16T12:00:00+08:00'],
    ['截止：10月16日中午12:00', '2026-10-16T12:00:00+08:00'],
    ['截止：10月16日中午 1 点', '2026-10-16T13:00:00+08:00'],
    ['截止：10月16日晚上 12 点', '2026-10-16T23:59:00+08:00'],
    ['Deadline: 2026-10-16 9:00 pm', '2026-10-16T21:00:00+08:00'],
    ['Deadline: 2026-10-16 9:00 a.m.', '2026-10-16T09:00:00+08:00'],
    ['Due 10/16 11pm', '2026-10-16T23:00:00+08:00'],
    ['Due 10/16 12 pm', '2026-10-16T12:00:00+08:00'],
    // 午夜 12 点是当天 0 点，不是中午
    ['截止：10月16日 12:00 am', '2026-10-16T00:00:00+08:00'],
    ['截止：10月16日 12am', '2026-10-16T00:00:00+08:00'],
    ['Due 10/16 12:30 a.m.', '2026-10-16T00:30:00+08:00'],
    ['截止：10月16日 凌晨 12 点', '2026-10-16T00:00:00+08:00'],
    ['截止：10月16日凌晨12:00', '2026-10-16T00:00:00+08:00']
  ])('时段：%s', (line, expected) => {
    expect(deadlineOf(`# 作业\n\n${line}\n`, pub)).toBe(expected)
  })

  it.each([
    ['发布时间：10月9日；截止时间：10月16日 21:00', '2026-10-16T21:00:00+08:00'],
    ['| 发布 | 2026-10-09 | 截止 | 2026-10-16 21:00 |', '2026-10-16T21:00:00+08:00'],
    ['2026-10-16 21:00 截止', '2026-10-16T21:00:00+08:00']
  ])('同一行有多个日期时取截止关键字后面的：%s', (line, expected) => {
    expect(deadlineOf(`# 作业\n\n${line}\n`, pub)).toBe(expected)
  })
})

describe('extractByRules · 其它字段', () => {
  it.each([
    ['# Assignment 1：微积分溯源', '微积分溯源'],
    ['# 作业 3：牛顿定律', '牛顿定律'],
    ['# Project-2 - Airbnb 数据分析', 'Airbnb 数据分析'],
    ['# **Assignment-4: 定积分的应用**', '定积分的应用'],
    ['# 作业 1', '作业 1']
  ])('标题 %s → %s', (heading, title) => {
    expect(extractByRules(input(`${heading}\n\n正文\n`)).title).toBe(title)
  })

  it('没有标题时用目录名', () => {
    expect(extractByRules(input('正文', null, 'assignment-07')).title).toBe('assignment-07')
    expect(extractByRules(input(null, null, 'assignment-07')).title).toBe('assignment-07')
  })

  it.each([
    ['CODE', null, false],
    ['data', '# 作业数据', false],
    ['Project-1', null, true],
    ['intro_exam', null, true],
    ['Assignment-3', null, true],
    ['notes', '课堂笔记', false],
    ['notes', '# 第 3 周\n本周作业见下', true]
  ])('isAssignment(%s, %s) = %s', (dir, readme, expected) => {
    expect(extractByRules(input(readme, null, dir)).isAssignment).toBe(expected)
  })

  it('提交要求取含"提交/命名/格式"的列表项，不含截止时间', () => {
    const readme = '# 作业 2\n\n## 规则\n- 截止时间：本周日 21:00\n- 提交单个 Markdown 文件，命名 assignment-02.md\n1. 图片**格式**为 png\n- 认真完成\n'
    const r = extractByRules(input(readme))
    expect(r.requirements).toEqual(['提交单个 Markdown 文件，命名 assignment-02.md', '图片格式为 png'])
    expect(r.summary).toBeNull()
  })
})

describe('looksLikeAssignmentDir', () => {
  it.each(['Assignment-1', 'assignment-03', 'Project-2', 'hw3', 'intro_exam', 'lab_1', '作业 4', 'final-exam', 'exam1', 'Midterm Exam 2', 'quiz', 'weekly_quiz', '作业', '第三次作业', '实验2'])(
    '%s → 作业',
    (dir) => {
      expect(looksLikeAssignmentDir(dir)).toBe(true)
    }
  )
  it.each(['CODE', 'tests', 'data', 'showcase', 'assets', 'projects-template', 'examples', 'example', 'Example-code', 'sample-exams', 'quizzes', 'Exam-Review-Slides', '实验数据', '作业模板参考'])(
    '%s → 不确定（交给 AI）',
    (dir) => {
      expect(looksLikeAssignmentDir(dir)).toBe(false)
    }
  )
})

describe('deadlineLine', () => {
  it('取规则识别出截止时间的那一行，去掉首尾空白', () => {
    expect(deadlineLine('# 作业 2\n\n## 截止时间说明\n- 提交到 2026-10-01 新建的仓库\n  - 截止时间：本周日 21:00  \n')).toBe('- 截止时间：本周日 21:00')
  })
  it('规则识别不出日期时取第一行含截止关键字的；都没有为 null', () => {
    expect(deadlineLine('# Project\n\nDue: end of next month\n')).toBe('Due: end of next month')
    expect(deadlineLine('# 作业 1\n\n完成练习\n')).toBeNull()
  })
})

describe('deadline clause and shorthand periods (round-4 regressions)', () => {
  const base = { courseName: 'C', dir: 'assignment-01', files: [], publishedAt: '2026-10-08T14:00:00+08:00', deadlineWrittenAt: '2026-10-08T14:00:00+08:00', now: '2026-10-08T15:00:00+08:00' }
  const run = (readme: string): string | null => extractByRules({ ...base, readme } as ExtractInput).deadline

  it('date before the keyword in the same clause', () => {
    expect(run('作业要求\n- 10月11日 21:00 截止')).toBe('2026-10-11T21:00:00+08:00')
    expect(run('10月11日截止')).toBe('2026-10-11T23:59:00+08:00')
  })
  it('publish date in another clause is not taken', () => {
    expect(run('- 发布：10月8日，截止：10月11日 18:00')).toBe('2026-10-11T18:00:00+08:00')
  })
  it('晚 / 早 shorthand', () => {
    expect(run('- 截止：10月11日 晚 9:00')).toBe('2026-10-11T21:00:00+08:00')
    expect(run('- 截止：10月11日 晚9点')).toBe('2026-10-11T21:00:00+08:00')
    expect(run('- 截止：10月11日 早 9:00')).toBe('2026-10-11T09:00:00+08:00')
  })
})
