import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAssignmentsApi } from '../src/main/api/assignments'
import { getAssignment, listAssignments, setAssignmentMemo, setAssignmentOverride } from '../src/main/core/assignments'
import { removeCourse } from '../src/main/core/courses'
import { reminderSettings } from '../src/main/core/reminders'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const ID = 'student__2026-TEST'
const KEY = `${ID}/assignment-01`

let root: string
let ctx: TestContext

beforeEach(async () => {
  root = makeTempDir('memo-')
  ctx = testContext(root)
  await cloneFixtureCourse(ctx, await createCourseFixture(root))
})

afterEach(() => removeDir(root))

const configFile = (): Record<string, unknown> => JSON.parse(readFileSync(join(root, 'userData', 'config.json'), 'utf8'))

describe('作业备忘', () => {
  it('写、改、删：去掉首尾空白，列表和单个作业里都有，空的就删掉', async () => {
    expect((await getAssignment(ctx, KEY))?.memo).toBeUndefined()
    let a = await setAssignmentMemo(ctx, KEY, '  第 3 题还没做完\n周五问助教  ')
    expect(a.memo).toBe('第 3 题还没做完\n周五问助教')
    expect(ctx.events).toContainEqual({ type: 'assignments-changed' })
    expect((await listAssignments(ctx)).find((x) => x.key === KEY)?.memo).toBe('第 3 题还没做完\n周五问助教')
    expect((await listAssignments(ctx)).filter((x) => x.memo)).toHaveLength(1)

    a = await createAssignmentsApi(ctx).setMemo(KEY, '改好了')
    expect(a.memo).toBe('改好了')
    a = await setAssignmentMemo(ctx, KEY, '   ')
    expect(a.memo).toBeUndefined()
    expect(ctx.config.get().memos).toEqual({})
  })

  it('最多 500 字；找不到的作业、不是字符串的拒绝', async () => {
    expect((await setAssignmentMemo(ctx, KEY, '字'.repeat(500))).memo).toHaveLength(500)
    await expect(setAssignmentMemo(ctx, KEY, '字'.repeat(501))).rejects.toThrow('备忘最多 500 个字')
    await expect(setAssignmentMemo(ctx, `${ID}/nope`, 'x')).rejects.toThrow('找不到该作业')
    await expect(setAssignmentMemo(ctx, 'nope', 'x')).rejects.toThrow('找不到该作业')
    await expect(setAssignmentMemo(ctx, KEY, 42 as never)).rejects.toThrow('备忘的格式不对')
  })

  it('和手动设置分开存：改截止时间、清除手动设置都不会动备忘，写备忘也不会动手动设置', async () => {
    await setAssignmentOverride(ctx, KEY, { deadline: '2026-10-30T21:00:00+08:00' })
    await setAssignmentMemo(ctx, KEY, '记得交附图')
    expect(ctx.config.get().overrides[KEY]).toEqual({ deadline: '2026-10-30T21:00:00+08:00' })
    let a = await setAssignmentOverride(ctx, KEY, { hidden: true })
    expect(a.memo).toBe('记得交附图')
    a = await setAssignmentOverride(ctx, KEY, {})
    expect(a.memo).toBe('记得交附图')
    expect(a.override).toEqual({})
    // config.json：备忘在顶层的 memos 里，不在 overrides 里（旧版本的 setOverride 会按它认识的字段重建手动设置）
    const file = configFile()
    expect(file.memos).toEqual({ [KEY]: '记得交附图' })
    expect(file.overrides).toEqual({})
  })

  it('移除课程时连同它的备忘一起删掉（和手动设置一样），别的课程的不动；发过的提醒记录留着', async () => {
    await setAssignmentMemo(ctx, KEY, '记得交附图')
    ctx.config.update((c) => {
      c.memos = { ...c.memos, 'student__2026-OTHER/assignment-01': '别的课' }
      c.remindersSent = { [KEY]: { deadline: '2026-10-30T21:00:00+08:00', leads: [1440] } }
    })
    await removeCourse(ctx, ID, { deleteLocal: false })
    expect(ctx.config.get().memos).toEqual({ 'student__2026-OTHER/assignment-01': '别的课' })
    expect(ctx.config.get().remindersSent).toEqual({ [KEY]: { deadline: '2026-10-30T21:00:00+08:00', leads: [1440] } })
  })

  it('旧版本的配置（没有 memos / reminders）照常读；新字段在重新读配置后还在', async () => {
    const old = configFile()
    delete old.memos
    delete old.reminders
    delete old.remindersSent
    writeFileSync(join(root, 'userData', 'config.json'), JSON.stringify(old))
    const fresh = testContext(root)
    expect((await getAssignment(fresh, KEY))?.memo).toBeUndefined()
    expect(reminderSettings(fresh)).toEqual({ enabled: true, leadMinutes: [1440, 120] })

    await setAssignmentMemo(fresh, KEY, '备忘')
    fresh.config.update((c) => {
      c.reminders = { enabled: false, leadMinutes: [30] }
      c.remindersSent = { [KEY]: { deadline: '2026-10-30T21:00:00+08:00', leads: [1440] } }
    })
    const reread = testContext(root)
    expect((await getAssignment(reread, KEY))?.memo).toBe('备忘')
    expect(reminderSettings(reread)).toEqual({ enabled: false, leadMinutes: [30] })
    expect(reread.config.get().remindersSent).toEqual({ [KEY]: { deadline: '2026-10-30T21:00:00+08:00', leads: [1440] } })
  })
})
