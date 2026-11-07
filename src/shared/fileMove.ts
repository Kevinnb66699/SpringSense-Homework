// 文件树里拖动移动（#38）主进程和渲染进程都用的：重名时「保留两者」的新名字

/**
 * 保留两者时的新名字（和 Finder 一样）：笔记.md → 笔记 2.md、笔记 3.md …；文件夹不拆扩展名（图片 → 图片 2）；
 * 本来就叫「笔记 2.md」的接着往上数（笔记 3.md）。taken：这个名字在目标文件夹里已经有了
 */
export function keepBothName(name: string, isDir: boolean, taken: (name: string) => boolean = () => false): string {
  const dot = name.lastIndexOf('.')
  const ext = isDir || dot <= 0 ? '' : name.slice(dot)
  const base = name.slice(0, name.length - ext.length)
  const m = / (\d{1,9})$/.exec(base)
  const stem = m ? base.slice(0, m.index) : base
  for (let i = m ? Number(m[1]) + 1 : 2; ; i++) {
    const next = `${stem} ${i}${ext}`
    if (!taken(next)) return next
  }
}
