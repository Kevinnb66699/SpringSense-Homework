// 列表重新读到之后，不在了的那几行先留着放完离开的动画（规则 6），放完再拿掉。不依赖 React，方便测试

export interface Row<T> {
  item: T
  /** 新的列表里已经没有了：正在放离开的动画 */
  leaving: boolean
}

/**
 * 新的列表 + 上次显示的里面不在新列表里的（标上 leaving，放回原来的位置：跟在原来它前面、新列表里还有的那一行后面）。
 * 又回到新列表里的不再算离开
 */
export function withLeaving<T>(prev: Row<T>[], next: T[], key: (item: T) => number | string): Row<T>[] {
  const keys = new Set(next.map(key))
  const out: Row<T>[] = next.map((item) => ({ item, leaving: false }))
  prev.forEach((row, i) => {
    const k = key(row.item)
    if (keys.has(k)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const idx = out.findIndex((r) => key(r.item) === key(prev[j].item))
      if (idx >= 0) {
        at = idx + 1
        break
      }
    }
    out.splice(at, 0, { item: row.item, leaving: true })
  })
  return out
}
