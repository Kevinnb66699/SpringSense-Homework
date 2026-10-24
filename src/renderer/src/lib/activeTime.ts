// 实际用时的算法（不依赖 DOM，方便测试）：只算「在用」的时间——两次操作（按键、点击、滚动、移动鼠标、窗口回到前台）
// 之间隔得不超过 IDLE_MS 就算在做作业；隔得更久（走开了、在别的程序里）那一整段都不算。最后一次操作之后的时间也不算，
// 直到窗口到后台或离开作业时才把这一段补上（同样不超过 IDLE_MS）。这样宁可少算，也不会把放着不动的时间算进去。

/** 两次操作隔得超过 5 分钟就算停下了（读题、想问题时几分钟不动键盘鼠标是常有的） */
export const IDLE_MS = 5 * 60e3

export class ActiveTime {
  private last: number | null = null
  private pending = 0

  /** 有操作（只在窗口在前台时调用） */
  activity(now: number): void {
    if (this.last !== null) {
      const gap = now - this.last
      if (gap > 0 && gap <= IDLE_MS) this.pending += gap
    }
    this.last = now
  }

  /** 事后才知道的一次操作（焦点在 PDF 预览里时，从系统的空闲时间推算出来的）：比已知的上一次操作早就不用 */
  pastActivity(at: number): void {
    if (this.last === null || at > this.last) this.activity(at)
  }

  /** 窗口到了后台、离开这份作业：到这一刻为止的算进去，之后的不算（下一次操作重新开始） */
  pause(now: number): void {
    this.activity(now)
    this.last = null
  }

  /** 发现窗口已经不在前台、但不知道是什么时候离开的：上一次操作之后的都不算 */
  stop(): void {
    this.last = null
  }

  /** 取出攒下的毫秒数（之后从 0 开始攒） */
  take(): number {
    const ms = this.pending
    this.pending = 0
    return ms
  }

  /** 报给主进程失败时放回去，下次一起报 */
  restore(ms: number): void {
    this.pending += ms
  }
}
