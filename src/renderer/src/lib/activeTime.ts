// 实际用时的算法（不依赖 DOM，方便测试）：打开着这份作业、窗口在前台就一直算，不管有没有操作——在纸上推导、想题时不会碰电脑。
// 页面每 CHECK_MS 看一次还在不在前台，在就把上一次到现在的算进去；到后台、熄屏、锁屏、离开作业时停下。

export const CHECK_MS = 10e3
/** 两次隔得比这还久：电脑睡眠过（页面停住了），中间那段不算 */
export const MAX_GAP_MS = 60e3

export class ActiveTime {
  private last: number | null = null
  private pending = 0

  /** 现在在前台：上一次到现在的算进去，接着算 */
  running(now: number): void {
    if (this.last !== null) {
      const gap = now - this.last
      if (gap > 0 && gap <= MAX_GAP_MS) this.pending += gap
    }
    this.last = now
  }

  /** 到了后台、离开这份作业：到这一刻为止的算进去，之后的不算 */
  pause(now: number): void {
    if (this.last !== null) this.running(now)
    this.last = null
  }

  /** 发现已经不在前台、但不知道是什么时候离开的：上一次之后的不算 */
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
