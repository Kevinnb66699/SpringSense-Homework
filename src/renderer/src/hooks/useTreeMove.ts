import { useRef, useState } from 'react'
import type { MoveChoice, MoveConflict, MoveResult } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, parentDir } from './fileKind'
import { applyChoice, moveMessage, nextConflict, topLevel, type TreeDragItem } from './treeMove'

type Moves = { from: string; to: string }[]

/** 正在问的重名：conflict = 这一个，dest = 移到哪个文件夹，others = 还有几个没问，items = 这次一共要移动几项 */
export interface ConflictAsk {
  conflict: MoveConflict
  dest: string
  others: number
  items: number
}

interface Options {
  /**
   * 交给主进程移动之前（paths = 要移动的，replacing = 会被替换掉的）：编辑器里的内容记好、要被替换掉的没保存的先存好、等正在进行的保存写完（见 useEditorTabs 的 settle）。
   * 返回移好了（或没移成）之后马上调用的（moves = 移动了的）：这期间要保存这些文件的等到那时候，按新的路径存
   */
  beforeMove(paths: string[], replacing: string[]): Promise<(moves: Moves) => void>
  /** 移动了（from → to），replaced = 替换掉的：替换掉的标签关掉，打开着的标签、读到哪跟着走，提交面板刷新 */
  onMoved(moves: Moves, replaced: string[]): void
  /** 文件树读好后在新的位置选中、淡入移过去的行（见 useFileTree 的 arrive） */
  arrive(moves: Moves): Promise<void>
  /** 移好了：提示 text，带「撤销」（撤销历史里的 id 这一步，见 useFileUndo 的 offer） */
  offerUndo(text: string, id: string | null): void
  /** dir 是 ''（笔记）时最外层的文件夹叫什么 */
  rootName?: string
}

/** 提示里列出前 3 个：「a」、「b」、「c」 等 */
const listOf = (paths: string[]): string => paths.slice(0, 3).map((p) => `「${baseName(p)}」`).join('、') + (paths.length > 3 ? ' 等' : '')

/**
 * 文件树里拖动移动（逻辑部分；拖动本身见 useTreeDrag，重名的弹窗是 MoveConflictModal）：交给主进程移动，重名时一个一个问（可以「对所有冲突都这样」），
 * 移好后标签、读到哪、展开、选中跟着走，提示「已移到「images」 撤销」（撤销和 ⌘Z 一样，见 useFileUndo）
 */
export function useTreeMove(courseId: string, dir: string, opts: Options) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [ask, setAsk] = useState<ConflictAsk | null>(null)
  const answerRef = useRef<((a: { choice: MoveChoice; all: boolean }) => void) | null>(null)
  const busy = useRef(false)

  /** 一个一个问重名，返回每一项怎么办（Esc、关掉弹窗 = 这一项取消）；items = 这次一共要移动几项 */
  const askAll = async (conflicts: MoveConflict[], dest: string, items: number): Promise<Record<string, MoveChoice>> => {
    let res: Record<string, MoveChoice> = {}
    for (let c = nextConflict(conflicts, res); c; c = nextConflict(conflicts, res)) {
      const cur = c
      const others = conflicts.filter((x) => x !== cur && !res[x.from]).length
      const { choice, all } = await new Promise<{ choice: MoveChoice; all: boolean }>((resolve) => {
        answerRef.current = resolve
        setAsk({ conflict: cur, dest: dest || (optsRef.current.rootName ?? ''), others, items })
      })
      res = applyChoice(conflicts, res, cur, choice, all)
    }
    answerRef.current = null
    setAsk(null)
    return res
  }

  /**
   * 交给主进程移动这一下（run）：之前先记好、存好、等着（beforeMove），这期间要保存这些文件的等移好了按新的路径存；
   * 移好了马上让标签等跟过去（移动了的、替换掉的），再放开等着的保存
   */
  const guarded = async (paths: string[], replacing: string[], run: () => Promise<MoveResult>): Promise<MoveResult> => {
    const release = await optsRef.current.beforeMove(paths, replacing)
    let moves: Moves = []
    try {
      const r = await run()
      if (r.moved.length || r.replaced.length) optsRef.current.onMoved(r.moved, r.replaced)
      moves = r.moved
      return r
    } finally {
      release(moves)
    }
  }

  /** 把 items 移到 dest 文件夹里（文件树里松手）；不用确认，可以撤销 */
  const move = async (items: TreeDragItem[], dest: string): Promise<void> => {
    if (busy.current) return feedback.warning('上一次移动还没完成，等它完成后再拖')
    const paths = topLevel(items.map((i) => i.path))
    if (!paths.length) return
    busy.current = true
    const send = (resolutions?: Record<string, MoveChoice>, replacing: string[] = []): Promise<MoveResult> =>
      guarded(paths, replacing, () => api.files.move(courseId, resolutions ? { dir, paths, dest, resolutions } : { dir, paths, dest }))
    try {
      let resolutions: Record<string, MoveChoice> = {}
      let r = await send()
      // 问过的重名（选了替换的，目标文件夹里已有的那个会被替换掉）
      const asked: MoveConflict[] = []
      // 问的时候别的程序又放进来同名的：再问一次（最多几次）
      for (let round = 0; r.conflicts.length && round < 3; round++) {
        asked.push(...r.conflicts)
        resolutions = { ...resolutions, ...(await askAll(r.conflicts, dest, paths.filter((p) => parentDir(p) !== dest).length)) }
        r = await send(resolutions, asked.filter((c) => resolutions[c.from] === 'replace').map((c) => c.existing))
      }
      if (r.moved.length) {
        await optsRef.current.arrive(r.moved)
        optsRef.current.offerUndo(moveMessage(r.moved, dest, r.replaced.length, optsRef.current.rootName), r.undoId)
      }
      if (r.failed) {
        const rest = r.notMoved.length ? `，后面的${listOf(r.notMoved)}也没有移动` : ''
        feedback.error(new Error(`「${baseName(r.failed.from)}」没能移动：${r.failed.error}${rest}`), '移动失败')
      }
    } catch (err) {
      setAsk(null)
      feedback.error(err, '移动失败')
    } finally {
      busy.current = false
    }
  }

  return {
    move,
    /** 正在问的重名（MoveConflictModal 显示它）；没在问是 null */
    ask,
    /** 弹窗里选了：choice，all = 勾了「对所有冲突都这样」 */
    answer: (choice: MoveChoice, all: boolean) => answerRef.current?.({ choice, all })
  }
}
