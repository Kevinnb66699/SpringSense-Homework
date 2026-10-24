import type { EventEmitter } from 'node:events'

/**
 * 发出去的系统通知要留着引用：被垃圾回收之后，再在通知中心里点它就收不到 click 了。
 * 只留最近的 limit 条；点过、用户关掉、没发出去的就不用留了。
 * Windows 上横幅到时间自己收起来时也会发 close（reason 是 timedOut），但通知还在操作中心里，要继续留着，不然之后在那里点它没反应。
 */
export function keepNotification<T extends EventEmitter>(kept: Set<T>, note: T, limit: number): void {
  const forget = (): void => void kept.delete(note)
  note.on('click', forget)
  note.on('close', (e?: { reason?: string }) => {
    if (e?.reason !== 'timedOut') forget()
  })
  note.on('failed', forget)
  kept.add(note)
  for (const old of kept) {
    if (kept.size <= limit) break
    kept.delete(old)
  }
}
