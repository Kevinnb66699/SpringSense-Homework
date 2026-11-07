import { useEffect, useState } from 'react'
import { groupOfZone, hasTreeFiles, isTreeDrag, openZoneOf, treeDragItems, type OpenZone, type TreeDragItem } from './treeMove'
import type { Group } from './useEditorTabs'

interface Options {
  /** 编辑区（放编辑器的那一块）；还没打开文件时没有，按整个编辑区算 */
  body: React.RefObject<HTMLElement | null>
  /** 分栏时右边那一栏的标签栏那一整条（按它的左边分左右） */
  rightBar(): HTMLElement | null
  split: boolean
  /** 一个文件都没打开 */
  empty: boolean
  /** 松手了：在 group 那一栏打开这些（文件夹由调用的一方处理） */
  onOpen(items: TreeDragItem[], group: Group): void
}

/**
 * 把文件树里的文件拖到编辑区上打开（逻辑部分；提示在 EditorTabs 里按 zone、denied 画）：不分栏时左半边 = 在这一栏打开、右半边 = 在右边打开，
 * 分栏时放在哪一栏就开在哪一栏；拖的都是文件夹时不能放（denied）。handlers 挂在整个编辑区上、在捕获阶段处理：文件树拖来的不交给 Markdown / 代码编辑器（它们会把拖来的东西当文字插进去）。
 * 从 Finder 拖来的文件（只有 Files）不管，照旧由编辑器处理（拖图片进 Markdown）
 */
export function useTreeFileDrop(opts: Options) {
  const [zone, setZone] = useState<OpenZone | null>(null)
  const [denied, setDenied] = useState(false)

  // 在编辑区上按 Esc 取消、拖回文件栏松手：收到的是别处的 dragend / drop
  useEffect(() => {
    if (zone === null) return
    const clear = (): void => setZone(null)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('drop', clear, true)
    return () => {
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('drop', clear, true)
    }
  }, [zone !== null])

  const zoneAt = (e: React.DragEvent<HTMLElement>): OpenZone => {
    const r = (opts.body.current ?? e.currentTarget).getBoundingClientRect()
    return openZoneOf(e.clientX, r, opts.rightBar()?.getBoundingClientRect().left ?? null, opts.split, opts.empty)
  }

  const over = (e: React.DragEvent<HTMLElement>): void => {
    if (!isTreeDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    // 都是文件夹：编辑区里打不开，不能放（不松手、不打开；提示里说一下）
    const files = hasTreeFiles(e.dataTransfer)
    e.dataTransfer.dropEffect = files ? 'copy' : 'none'
    setDenied(!files)
    const z = zoneAt(e)
    setZone((cur) => (cur === z ? cur : z))
  }

  return {
    /** 松手会开在哪一块；没拖着文件树里的东西到编辑区上是 null */
    zone,
    /** 拖的都是文件夹：放不下（打不开） */
    denied,
    handlers: {
      onDragEnterCapture: over,
      onDragOverCapture: over,
      onDragLeaveCapture(e: React.DragEvent<HTMLElement>) {
        if (!isTreeDrag(e.dataTransfer)) return
        e.stopPropagation()
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setZone(null)
      },
      onDropCapture(e: React.DragEvent<HTMLElement>) {
        if (!isTreeDrag(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        const group = groupOfZone(zoneAt(e))
        setZone(null)
        const items = treeDragItems(e.dataTransfer)
        if (items.length) opts.onOpen(items, group)
      }
    }
  }
}
