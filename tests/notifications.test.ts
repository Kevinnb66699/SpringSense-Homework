// 系统通知的引用：留到点过、用户关掉或没发出去为止（被垃圾回收后在通知中心里点它就没反应了）
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { keepNotification } from '../src/main/notifications'

describe('留住发出去的通知', () => {
  it('点过、用户关掉、没发出去的不再留；Windows 横幅到时间自己收起（还在操作中心里）的继续留着', () => {
    const kept = new Set<EventEmitter>()
    const notes = Array.from({ length: 5 }, () => new EventEmitter())
    const [clicked, canceled, failed, timedOut, closed] = notes
    for (const n of notes) keepNotification(kept, n, 30)
    expect(kept.size).toBe(5)
    clicked.emit('click', {})
    canceled.emit('close', { reason: 'userCanceled' })
    failed.emit('failed', {}, 'boom')
    timedOut.emit('close', { reason: 'timedOut' })
    // macOS 上用户关掉时不带 reason
    closed.emit('close', {})
    expect([...kept].map((n) => notes.indexOf(n))).toEqual([3])
    // 之后在操作中心里点它
    timedOut.emit('click', {})
    expect(kept.size).toBe(0)
  })

  it('最多留最近的 limit 条，先发的先放掉', () => {
    const kept = new Set<EventEmitter>()
    const notes = Array.from({ length: 5 }, () => new EventEmitter())
    for (const n of notes) keepNotification(kept, n, 3)
    expect([...kept].map((n) => notes.indexOf(n))).toEqual([2, 3, 4])
  })
})
