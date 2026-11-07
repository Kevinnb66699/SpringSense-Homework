import { useEffect, useRef, useState } from 'react'
import type { MoveChoice, MoveConflict, MoveResult } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, parentDir } from './fileKind'
import { applyChoice, moveMessage, nextConflict, topLevel, type TreeDragItem } from './treeMove'
import { motionMs } from './useOpenMotion'

/** 「已移到…  撤销」的提示停留几秒（鼠标停在上面时不走） */
const UNDO_SECONDS = 8
/** 提示被后来的挤掉了（同时最多显示 3 条）时收不到 onClose：提示出来过了这么久（再多等这几秒，鼠标停在提示上时它不走）也算不再能撤销 */
const UNDO_GRACE_SECONDS = 12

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
   * 交给主进程移动 / 撤销之前（paths = 要移动的，replacing = 会被替换掉的）：编辑器里的内容记好、要被替换掉的没保存的先存好、等正在进行的保存写完（见 useEditorTabs 的 settle）。
   * 返回移好了（或没移成）之后马上调用的（moves = 移动了的）：这期间要保存这些文件的等到那时候，按新的路径存
   */
  beforeMove(paths: string[], replacing: string[]): Promise<(moves: Moves) => void>
  /** 移动了 / 撤销了（from → to），replaced = 替换掉的：替换掉的标签关掉，打开着的标签、读到哪跟着走，提交面板刷新 */
  onMoved(moves: Moves, replaced: string[]): void
  /** 重新读文件树（读好了再在新的位置高亮、淡入移过去的行） */
  reload(): Promise<unknown>
  /** 展开着的文件夹、选中跟着走（见 useFileTree 的 followMoves） */
  followMoves(moves: { from: string; to: string }[]): void
}

/** 提示里列出前 3 个：「a」、「b」、「c」 等 */
const listOf = (paths: string[]): string => paths.slice(0, 3).map((p) => `「${baseName(p)}」`).join('、') + (paths.length > 3 ? ' 等' : '')

/**
 * 文件树里拖动移动（逻辑部分；拖动本身见 useTreeDrag，重名的弹窗是 MoveConflictModal）：交给主进程移动，重名时一个一个问（可以「对所有冲突都这样」），
 * 移好后标签、读到哪、展开、选中跟着走，提示「已移到「images」 撤销」；撤销把移动了的放回去、替换掉的放回来，提示收起后替换掉的才移到废纸篓
 */
export function useTreeMove(courseId: string, dir: string, opts: Options) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [ask, setAsk] = useState<ConflictAsk | null>(null)
  const answerRef = useRef<((a: { choice: MoveChoice; all: boolean }) => void) | null>(null)
  /** 刚移过来的（文件树里淡入、滚到看得见）；淡入的时长过了就清掉 */
  const [arrived, setArrived] = useState<string[]>([])
  const busy = useRef(false)

  useEffect(() => {
    if (!arrived.length) return
    const timer = setTimeout(() => setArrived([]), motionMs())
    return () => clearTimeout(timer)
  }, [arrived])

  /** 一个一个问重名，返回每一项怎么办（Esc、关掉弹窗 = 这一项取消）；items = 这次一共要移动几项 */
  const askAll = async (conflicts: MoveConflict[], dest: string, items: number): Promise<Record<string, MoveChoice>> => {
    let res: Record<string, MoveChoice> = {}
    for (let c = nextConflict(conflicts, res); c; c = nextConflict(conflicts, res)) {
      const cur = c
      const others = conflicts.filter((x) => x !== cur && !res[x.from]).length
      const { choice, all } = await new Promise<{ choice: MoveChoice; all: boolean }>((resolve) => {
        answerRef.current = resolve
        setAsk({ conflict: cur, dest, others, items })
      })
      res = applyChoice(conflicts, res, cur, choice, all)
    }
    answerRef.current = null
    setAsk(null)
    return res
  }

  /**
   * 交给主进程移动 / 撤销这一下（run）：之前先记好、存好、等着（beforeMove），这期间要保存这些文件的等移好了按新的路径存；
   * 移好了马上让标签等跟过去（movesOf：移动了的、替换掉的），再放开等着的保存
   */
  const guarded = async <T>(paths: string[], replacing: string[], run: () => Promise<T>, movesOf: (r: T) => { moves: Moves; replaced: string[] }): Promise<T> => {
    const release = await optsRef.current.beforeMove(paths, replacing)
    let moves: Moves = []
    try {
      const r = await run()
      const m = movesOf(r)
      if (m.moves.length || m.replaced.length) optsRef.current.onMoved(m.moves, m.replaced)
      moves = m.moves
      return r
    } finally {
      release(moves)
    }
  }

  /** 移好了：文件树读好后在新的位置选中并淡入 */
  const arrive = async (moves: Moves): Promise<void> => {
    await optsRef.current.reload()
    optsRef.current.followMoves(moves)
    setArrived(moves.map((m) => m.to))
  }

  const undo = async (r: MoveResult): Promise<void> => {
    const undoId = r.undoId
    if (!undoId) return
    try {
      const u = await guarded(r.moved.map((m) => m.to), [], () => api.files.undoMove(courseId, undoId), (u) => ({ moves: u.restored, replaced: [] }))
      if (u.restored.length) await arrive(u.restored)
      if (u.failed.length) feedback.warning(`有 ${u.failed.length} 项没能放回原处：${u.failed.map((f) => `「${baseName(f.path)}」${f.error}`).join('；')}`)
      else feedback.success('已撤销移动')
    } catch (err) {
      feedback.error(err, '撤销失败')
    }
  }

  /** 把 items 移到 dest 文件夹里（文件树里松手）；不用确认，可以撤销 */
  const move = async (items: TreeDragItem[], dest: string): Promise<void> => {
    if (busy.current) return feedback.warning('上一次移动还没完成，等它完成后再拖')
    const paths = topLevel(items.map((i) => i.path))
    if (!paths.length) return
    busy.current = true
    const send = (resolutions?: Record<string, MoveChoice>, replacing: string[] = []): Promise<MoveResult> =>
      guarded(
        paths,
        replacing,
        () => api.files.move(courseId, resolutions ? { dir, paths, dest, resolutions } : { dir, paths, dest }),
        (r) => ({ moves: r.moved, replaced: r.replaced })
      )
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
        await arrive(r.moved)
        const undoId = r.undoId
        let over = false
        let late: ReturnType<typeof setTimeout> | undefined
        // 不再能撤销了：替换掉的移到废纸篓（只做一次）
        const finish = (): void => {
          if (over) return
          over = true
          clearTimeout(late)
          if (undoId) api.files.finishMove(courseId, undoId).catch((err) => console.error('[move] finish', err))
        }
        late = setTimeout(finish, (UNDO_SECONDS + UNDO_GRACE_SECONDS) * 1000)
        feedback.success(moveMessage(r.moved, dest, r.replaced.length), {
          duration: UNDO_SECONDS,
          action: {
            label: '撤销',
            onClick: () => {
              over = true
              clearTimeout(late)
              void undo(r)
            }
          },
          // 提示到时间收起了就不再能撤销（等这一下：万一点「撤销」时也收到了这个，先看是不是点了撤销）
          onClose: () => setTimeout(finish, 0)
        })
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
    answer: (choice: MoveChoice, all: boolean) => answerRef.current?.({ choice, all }),
    arrived
  }
}
