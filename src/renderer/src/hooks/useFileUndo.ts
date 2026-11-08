import { useRef } from 'react'
import type { FileUndoResult } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { undoneMessage } from './treeMove'

type Moves = { from: string; to: string }[]

interface Options {
  /** 撤销 / 重做时要拿走的、要换位置的行先淡出（见 useFileTree 的 fadeOut） */
  fadeOut(paths: string[]): Promise<void>
  /**
   * 交给主进程撤销 / 重做之前（moving = 会换位置的，holding = 会拿走放着的）：编辑器里的内容记好、要拿走的没保存的先存好（和它一起放着，再撤销 / 重做时回来）、
   * 等正在进行的保存写完（见 useEditorTabs 的 settle）。返回做好了（或没做成）之后马上调用的（moves = 换了位置的）
   */
  beforeChange(moving: string[], holding: string[]): Promise<(moves: Moves) => void>
  /** 撤销 / 重做了：拿走的标签关掉，换了位置的标签、读到哪跟着走，提交面板刷新 */
  onChanged(r: FileUndoResult): void
  /** 文件树读好后展开、选中、淡入 shown（换了位置的、放回来的）；removed（拿走了的）不再选着（见 useFileTree 的 arrive） */
  arrive(moves: Moves, shown: string[], removed?: string[]): Promise<void>
}

/** 「已移到…  撤销」的提示停留几秒（鼠标停在上面时不走） */
const UNDO_SECONDS = 8
/** 文件栏的这些提示（做好了带「撤销」的、已撤销 / 已重做）同时只显示一条：新的换掉旧的（旧的「撤销」已经不是最近的一步了） */
const TOAST_KEY = 'ss-file-history'

/**
 * 文件栏的撤销 / 重做（逻辑部分；按键见 FileTree）：⌘Z 撤销、⇧⌘Z 重做这份作业最近的一步（历史在主进程里，见 core/fileHistory.ts），
 * 移动、删除之后的提示里的「撤销」也是撤销那一步。按了几下就做几步，一步做完再做下一步；做好后标签、读到哪、展开、选中跟着走，提示「已撤销：移动「笔记.md」」
 */
export function useFileUndo(courseId: string, dir: string, opts: Options) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const queue = useRef<Promise<void>>(Promise.resolve())

  /** back：撤销 / 重做；id：提示里的「撤销」要撤销的那一步（已经不是最近的一步了就不做） */
  const run = async (back: boolean, id?: string): Promise<void> => {
    const what = back ? '撤销' : '重做'
    const o = optsRef.current
    let r: FileUndoResult | null = null
    try {
      const history = await api.files.history(courseId, dir)
      // 提示里的「撤销」点了两下：第二下时这一步已经撤销了（在重做的最上面），什么都不用做
      if (id !== undefined && history.redo?.id === id) return
      const step = history[back ? 'undo' : 'redo']
      if (!step) return feedback.warning(`没有可以${what}的文件操作`, { key: TOAST_KEY })
      if (id !== undefined && step.id !== id) return feedback.warning('这一步之后又改过文件了，请在文件栏里按 ⌘Z 一步一步撤销', { key: TOAST_KEY })
      // 要拿走的、要换位置的行先淡出（换到的位置上淡入，见 arrive）
      const leaving = [...step.holding, ...step.moving]
      if (leaving.length) await o.fadeOut(leaving)
      const release = await o.beforeChange(step.moving, step.holding)
      try {
        r = await api.files[back ? 'undo' : 'redo'](courseId, dir, step.id)
        if (r.moves.length || r.removed.length || r.restored.length) o.onChanged(r)
      } finally {
        release(r?.moves ?? [])
      }
    } catch (err) {
      feedback.error(err, `${what}失败`)
      if (r === null) return void o.arrive([], [])
    }
    if (!r) return
    await o.arrive(r.moves, [...r.moves.map((m) => m.to), ...r.restored], r.removed)
    if (r.failed.length) feedback.warning(undoneMessage(back, r), { key: TOAST_KEY })
    else feedback.success(undoneMessage(back, r), { key: TOAST_KEY })
  }

  const enqueue = (back: boolean, id?: string): Promise<void> => (queue.current = queue.current.then(() => run(back, id)))

  return {
    /** 撤销最近的一步（⌘Z）；id：提示里的「撤销」 */
    undo: (id?: string) => enqueue(true, id),
    /** 重做最近撤销的一步（⇧⌘Z） */
    redo: () => enqueue(false),
    /** 删除、移动、复制进来（拖进来、粘贴）还没做完（done）：这时按的 ⌘Z 等它做完再撤销（撤销的是它，不是它前面的那一步） */
    wait(done: Promise<unknown>): void {
      const settled = done.then(
        () => {},
        () => {}
      )
      queue.current = queue.current.then(() => settled)
    },
    /** 移动、删除好了：提示 text，带「撤销」（撤销 id 这一步）；id 为 null 时不带 */
    offer(text: string, id: string | null) {
      feedback.success(text, id ? { key: TOAST_KEY, duration: UNDO_SECONDS, action: { label: '撤销', onClick: () => void enqueue(true, id) } } : { key: TOAST_KEY })
    },
    /** 又做了没有提示的操作（重命名、新建、复制进来）：之前提示里的「撤销」不再是最近的一步了，收起它 */
    dismiss: () => feedback.dismiss(TOAST_KEY)
  }
}
