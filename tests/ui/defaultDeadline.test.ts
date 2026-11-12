// 编辑课程里的默认截止时间（#48）：预览用的「最新的作业」
import { describe, expect, it } from 'vitest'
import type { AssignmentInfo } from '@shared/types'
import { newestAssignment } from '../../src/renderer/src/hooks/useDefaultDeadlineDraft'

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
