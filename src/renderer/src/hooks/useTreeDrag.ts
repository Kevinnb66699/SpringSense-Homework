import { useEffect, useRef, useState } from 'react'
import { isUnder } from './fileKind'
import { autoScrollStep, dropCheck, isTreeDrag, TREE_DRAG_TYPE, TREE_FILES_TYPE, treeDragItems, type TreeDragItem } from './treeMove'
import { dirAt } from './useFileDrop'

/** 拖着停在收起的文件夹上这么久（毫秒）就展开它（和 Finder 一样） */
const SPRING_MS = 600

interface Options {
  /** 作业文件夹（树的根）：拖到空白处、作业文件夹那一行 = 移到这里 */
  rootDir: string
  /** 这一行能不能拿起来（已删除、只在 git 里还有的不能） */
  canDrag(path: string): boolean
  /** 从 path 这一行开始拖时拖哪些（见 treeMove.ts 的 dragItemsOf） */
  itemsFor(path: string): TreeDragItem[]
  /** path 是收起着的文件夹 */
  isCollapsedDir(path: string): boolean
  /** 拖着停在收起的文件夹上：展开它 */
  onSpringOpen(path: string): void
  /** 在文件栏里松手：把 items 移到 dest 文件夹 */
  onDrop(items: TreeDragItem[], dest: string): void
  /** 文件栏的滚动区域：拖到上下两头时滚动 */
  scroll: React.RefObject<HTMLElement | null>
  /** 一次拖几项时跟着鼠标的那一块（「3 项」）：开始拖时把字写进去，拿它当拖动的图像 */
  ghost: React.RefObject<HTMLElement | null>
}

export interface TreeDrag {
  /** 正在拖的（这个文件树里拿起来的）；没在拖是 null */
  dragging: TreeDragItem[] | null
  /** 松手会移到哪个文件夹；ok = false：不能放（文件夹不能移到它自己里面）；没拖到文件栏上、放下去什么都不变时是 null */
  target: { dir: string; ok: boolean } | null
  /** 每一行上的：能不能拖、开始拖 / 拖完 */
  row(path: string): { draggable: boolean; onDragStart(e: React.DragEvent<HTMLElement>): void; onDragEnd(): void }
  /** 文件栏滚动区域上的 */
  handlers: {
    onDragEnter(e: React.DragEvent<HTMLElement>): void
    onDragOver(e: React.DragEvent<HTMLElement>): void
    onDragLeave(e: React.DragEvent<HTMLElement>): void
    onDrop(e: React.DragEvent<HTMLElement>): void
  }
}

/**
 * 在文件树里拖动文件、文件夹（逻辑部分；高亮、提示在 FileTree 里按 target 画）：HTML5 拖放，dataTransfer 里放 TREE_DRAG_TYPE
 * （和从 Finder 拖进来的文件分开：那个只有 Files，见 useFileDrop）。拖着停在收起的文件夹上一会儿展开它，拖到上下两头时文件栏跟着滚；
 * 拖到编辑区上是打开（见 useTreeFileDrop），拖到别处什么都不做
 */
export function useTreeDrag(opts: Options): TreeDrag {
  const live = useRef(opts)
  live.current = opts
  const [dragging, setDragging] = useState<TreeDragItem[] | null>(null)
  const [target, setTarget] = useState<TreeDrag['target']>(null)
  const items = useRef<TreeDragItem[] | null>(null)
  const spring = useRef<{ path: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  const scroll = useRef({ step: 0, frame: 0 })

  const stopSpring = (): void => {
    if (spring.current) clearTimeout(spring.current.timer)
    spring.current = null
  }
  const stopScroll = (): void => {
    cancelAnimationFrame(scroll.current.frame)
    scroll.current = { step: 0, frame: 0 }
  }
  const leave = (): void => {
    stopSpring()
    stopScroll()
    setTarget(null)
  }
  /** 拖完了（松手、按 Esc、拖到别处松手） */
  const end = useRef(() => {})
  end.current = () => {
    leave()
    items.current = null
    setDragging(null)
    delete document.body.dataset.treeDragging
  }
  useEffect(() => {
    if (!dragging) return
    // 拿起来的那一行在拖的时候不见了（别的程序删掉了它）收不到它的 dragend：在 window 上也听着（等这次松手的处理都做完）
    const done = (): void => void setTimeout(() => end.current(), 0)
    window.addEventListener('dragend', done, true)
    window.addEventListener('drop', done, true)
    return () => {
      window.removeEventListener('dragend', done, true)
      window.removeEventListener('drop', done, true)
    }
  }, [dragging])
  useEffect(() => () => end.current(), [])

  const update = (e: React.DragEvent<HTMLElement>): void => {
    const its = items.current
    if (!its || !isTreeDrag(e.dataTransfer)) return
    e.preventDefault()
    const o = live.current
    const dest = dirAt(e.target, o.rootDir)
    const check = dropCheck(its, dest)
    e.dataTransfer.dropEffect = check === 'ok' ? 'move' : 'none'
    const next = check === 'same' ? null : { dir: dest, ok: check === 'ok' }
    setTarget((t) => (t?.dir === next?.dir && t?.ok === next?.ok ? t : next))
    // 停在收起的文件夹上：过一会儿展开（拖着的文件夹自己、它里面的不展开）
    const row = (e.target as Element | null)?.closest?.<HTMLElement>('[data-tree-path]')
    const path = row?.dataset.treePath
    if (path && o.isCollapsedDir(path) && !its.some((it) => isUnder(path, it.path))) {
      if (spring.current?.path !== path) {
        stopSpring()
        spring.current = {
          path,
          timer: setTimeout(() => {
            spring.current = null
            live.current.onSpringOpen(path)
          }, SPRING_MS)
        }
      }
    } else stopSpring()
    // 拖到上下两头：一帧一帧地滚
    const el = o.scroll.current
    const r = el?.getBoundingClientRect()
    scroll.current.step = r ? autoScrollStep(e.clientY, r.top, r.bottom) : 0
    if (scroll.current.step && !scroll.current.frame) {
      const tick = (): void => {
        const box = live.current.scroll.current
        if (!scroll.current.step || !box || !items.current) return stopScroll()
        box.scrollTop += scroll.current.step
        scroll.current.frame = requestAnimationFrame(tick)
      }
      scroll.current.frame = requestAnimationFrame(tick)
    }
  }

  return {
    dragging,
    target,
    row: (path) => {
      return {
        draggable: live.current.canDrag(path),
        onDragStart(e) {
          const its = live.current.itemsFor(path)
          if (!its.length) return e.preventDefault()
          e.dataTransfer.setData(TREE_DRAG_TYPE, JSON.stringify(its))
          // 拖到编辑区上时只看得到类型：都是文件夹（打不开）时不放这个
          if (its.some((it) => it.type === 'file')) e.dataTransfer.setData(TREE_FILES_TYPE, '1')
          // move = 在文件栏里移动，copy = 拖到编辑区上打开
          e.dataTransfer.effectAllowed = 'copyMove'
          const ghost = live.current.ghost.current
          if (its.length > 1 && ghost) {
            ghost.textContent = `${its.length} 项`
            e.dataTransfer.setDragImage(ghost, 12, 12)
          }
          items.current = its
          setDragging(its)
          // 拖到 PDF 预览（iframe）上时事件照样发到这个页面（见 EditorTabs.module.css）
          document.body.dataset.treeDragging = ''
        },
        onDragEnd: () => end.current()
      }
    },
    handlers: {
      onDragEnter: update,
      onDragOver: update,
      onDragLeave(e) {
        if (!items.current || !isTreeDrag(e.dataTransfer)) return
        // 拖进里面的行时外面也收到 dragleave：真的拖出去了才算
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        leave()
      },
      onDrop(e) {
        if (!isTreeDrag(e.dataTransfer)) return
        e.preventDefault()
        const its = items.current ?? treeDragItems(e.dataTransfer)
        const dest = dirAt(e.target, live.current.rootDir)
        end.current()
        if (its.length && dropCheck(its, dest) === 'ok') live.current.onDrop(its, dest)
      }
    }
  }
}
