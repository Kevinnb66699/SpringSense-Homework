// 编辑课程里的默认截止时间（#48）：预览用的「最新的作业」；修改截止时间弹窗里什么时候能「以后都按这个规则」
import { describe, expect, it, vi } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import { useDeadlineDraft } from '../../src/renderer/src/hooks/useDeadlineDraft'
import { newestAssignment } from '../../src/renderer/src/hooks/useDefaultDeadlineDraft'

// 这两个 hook 只用 useState：换成只给初始值的（看刚打开弹窗时的样子）
vi.mock('react', () => ({ useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}] }))

const ID = 'student__2026-TEST'

describe('编辑课程里预览用的「最新的作业」', () => {
  it('这门课没隐藏的、课程库里的、发布最晚的；手动作业的文件夹、别的课、隐藏的不算', () => {
    const a = (dir: string, patch: Partial<AssignmentInfo>): AssignmentInfo => ({ key: `${ID}/${dir}`, courseId: ID, dir, hidden: false, ...patch }) as AssignmentInfo
    const items = [
      a('A1', { publishedAt: '2026-10-01T10:00:00+08:00' }),
      a('A4', { publishedAt: '2026-10-28T09:51:00+08:00' }),
      a('A5', { publishedAt: '2026-11-02T09:00:00+08:00', hidden: true }),
      a('mine', { publishedAt: '2026-11-05T09:00:00+08:00', manualId: 'm-1' }),
      a('A6', { publishedAt: null }),
      { ...a('B9', { publishedAt: '2026-11-10T09:00:00+08:00' }), courseId: 'other' }
    ]
    expect(newestAssignment(items, ID)?.dir).toBe('A4')
    expect(newestAssignment(items, 'nobody')).toBeNull()
  })
})

describe('修改截止时间：「以后这门课没写截止时间的作业都按这个规则」', () => {
  const item = { key: `${ID}/A4`, courseId: ID, dir: 'A4', deadline: null, deadlineSource: null, publishedAt: '2026-10-28T09:51:00+08:00' } as unknown as AssignmentInfo
  it('要有课程库、知道发布时间才提供（没有课程库时没有老师发布的时间）', () => {
    expect(useDeadlineDraft(item, null, true).canOffer).toBe(true)
    expect(useDeadlineDraft(item, null, false).canOffer).toBe(false)
    expect(useDeadlineDraft({ ...item, publishedAt: null }, null, true).canOffer).toBe(false)
  })
})
