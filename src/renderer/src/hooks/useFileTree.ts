import { useCallback, useEffect, useRef, useState } from 'react'
import type { FileNode, ImportResult, RemoveResult } from '@shared/types'
import { api, importFiles as importLocalFiles, pathForFile } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, errorText, isMarkdownPath, isUnder, joinPath, parentDir } from './fileKind'
import { expandedAfter, remapPath, selectRows, topLevel, trashMessage, type SelectHow, type TreeSelection } from './treeMove'
import { motionMs } from './useOpenMotion'

/** 输入名称的弹窗：新建文件 / 新建文件夹（建在 parent 下）/ 重命名 */
export type NameDialog = { mode: 'file' | 'dir'; parent: string } | { mode: 'rename'; node: FileNode }

type Moves = { from: string; to: string }[]

interface Options {
  onCreated?(path: string, type: 'file' | 'dir'): void
  /** 重命名之前：编辑器里还没报告的内容记好、等正在进行的保存写完（见 useEditorTabs 的 settle）。返回改好了（或没改成）之后马上调用的 */
  beforeRename?(path: string): Promise<(moves: Moves) => void>
  onRenamed?(from: string, to: string): void
  /**
   * 删除之前（paths = 要删的）：没保存的先存好（和它一起放着，撤销时回来）、等正在进行的保存写完（见 useEditorTabs 的 settle）。
   * 返回删好了（或没删成）之后马上调用的
   */
  beforeTrash?(paths: string[]): Promise<(moves: Moves) => void>
  onTrashed?(path: string): void
  /** 删好了：提示 text，带「撤销」（撤销历史里的 id 这一步，见 useFileUndo 的 offer） */
  offerUndo?(text: string, id: string | null): void
  /** 拖进来 / 粘贴的文件复制好了（每个拖进来的文件或文件夹一条） */
  onImported?(items: ImportResult['items']): void
  /** 右键「添加到 .gitignore」加好了规则（仓库根目录的 .gitignore 变了） */
  onIgnored?(): void
  /** 「笔记」页（dir 是 ''）：笔记文件夹的名字。新建的笔记没写扩展名时加上 .md；没有 GitHub 的大小限制 */
  notes?: string
}

/** 手动刷新时按钮至少转这么久（毫秒），免得一闪而过、看不出点了有没有用 */
const MIN_REFRESH_MS = 400

/** GitHub 单个文件的上限（主进程复制时也按这个检查）；没有本地路径的文件先在这里挡住，不把大文件读进内存 */
const MAX_FILE_SIZE = 100 * 1024 * 1024

/** 剪贴板里的截图没有名字（浏览器叫它 image.png）：按时间起名「截图 2026-10-23 14.05.png」 */
function screenshotName(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `截图 ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.png`
}

/** 复制好了的提示：已复制「a.png」到 assignment-01/data/；和已有的重名、改了名字的说一下 */
function importMessage(items: ImportResult['items'], dir: string): string {
  const renamed = items.filter((i) => i.renamedFrom)
  if (items.length === 1) {
    const [it] = items
    return it.renamedFrom ? `已复制到 ${dir}/：那里已经有「${it.renamedFrom}」了，复制进来的叫「${baseName(it.path)}」` : `已复制「${baseName(it.path)}」到 ${dir}/`
  }
  return `已复制 ${items.length} 项到 ${dir}/${renamed.length ? `，其中 ${renamed.length} 项和已有的重名，名字后面加了（2）这样的编号` : ''}`
}

/** 提示里列出前 3 个：「a」、「b」、「c」 等 */
const listOf = (paths: string[]): string => paths.slice(0, 3).map((p) => `「${p}」`).join('、') + (paths.length > 3 ? ' 等' : '')

/** 没有复制的项目（替身、符号链接、.git 文件夹等） */
function skippedMessage(skipped: string[]): string {
  return `有 ${skipped.length} 项没有复制：${listOf(skipped)}。替身、符号链接、.git 文件夹这类不会复制进来，需要的话请直接拖原来的文件或文件夹`
}

/** 复制进来了、但被 .gitignore 忽略的文件（提交时不会带上）：路径相对复制到的文件夹显示 */
function ignoredMessage(ignored: string[], dir: string): string {
  const rel = ignored.map((p) => (p.startsWith(`${dir}/`) ? p.slice(dir.length + 1) : p))
  return `有 ${ignored.length} 个文件被 .gitignore 忽略了，提交时不会带上：${listOf(rel)}。要交的话，请改一下 .gitignore 里的规则`
}

/** 起名字时认得的扩展名（能在编辑器里写的） */
const TEXT_EXT = /.\.(md|markdown|txt|csv|tsv|json|ya?ml|toml|ini|xml|html?|css|[cm]?[jt]s|[jt]sx|py|ipynb|java|c|h|cpp|hpp|cs|go|rs|rb|php|swift|kt|r|m|jl|sh|sql|tex|bib|org|rst|log)$/i

/** 笔记的名字没写扩展名（「线性代数」「第 1.2 节」「Week3.Notes」）时加上 .md；写了的（a.txt）不动 */
export function noteFileName(name: string): string {
  return TEXT_EXT.test(name) ? name : `${name}.md`
}

function validateName(name: string, notes: boolean): string | null {
  if (!name) return '请输入名称'
  if (/[/\\]/.test(name)) return '名称里不能包含 / 或 \\'
  if (name === '.' || name === '..' || name === '.git') return '不能使用这个名称'
  if (notes && name.startsWith('.')) return '名称不能以 . 开头：这样的文件是隐藏的，在这里看不到'
  return null
}

/** 作业文件夹的文件树：加载、选中、展开、新建/重命名/删除、从 Finder 拖进来 / 粘贴文件（这些都记到撤销历史里，见 useFileUndo） */
export function useFileTree(courseId: string, dir: string, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [root, setRoot] = useState<FileNode | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<FileNode | null>(null)
  /** 多选（⌘ 点、⇧ 点）：选中模型见 treeMove.ts 的 selectRows */
  const [selection, setSelection] = useState<TreeSelection>({ paths: null, anchor: null })
  const [expanded, setExpanded] = useState<string[]>([])
  const [dialog, setDialog] = useState<NameDialog | null>(null)
  const [dialogBusy, setDialogBusy] = useState(false)
  /** 正在复制拖进来 / 粘贴的文件（文件栏底部显示「正在复制 N 项…」）；这时再拖进来、粘贴的不处理，免得复制出两份 */
  const [importing, setImporting] = useState<{ dir: string; count: number } | null>(null)
  const importBusy = useRef(false)
  /** 正在手动刷新（「刷新文件列表」按钮转圈、不能再点） */
  const [refreshing, setRefreshing] = useState(false)
  const refreshBusy = useRef(false)
  /**
   * 刚在文件栏里移动、删除、撤销、重做过（seq 每次加一）：paths = 到了新位置、回到文件栏里的（选中、淡入、滚到看得见，焦点放到第一个上）；
   * 一个都没有时焦点也留在文件栏里（接着按 ⌘Z）。淡入的时长过了 paths 就清掉
   */
  const [landing, setLanding] = useState<{ paths: string[]; seq: number }>({ paths: [], seq: 0 })
  /** 要拿走的行（删除、撤销新建等）：先淡出再拿走 */
  const [leaving, setLeaving] = useState<string[]>([])
  // 只用最后一次读的结果：先发出、后返回的旧结果不覆盖新的文件树
  const seq = useRef(0)

  /** 重新读文件树；读不出来时返回错误（没变的旧树照常显示），成功或被更新的一次读取取代时返回 null */
  const reload = useCallback(async (): Promise<unknown> => {
    const my = ++seq.current
    try {
      const tree = await api.files.tree(courseId, dir)
      if (my !== seq.current) return null
      setRoot(tree)
      setError(null)
      return null
    } catch (err) {
      if (my !== seq.current) return null
      setError(errorText(err))
      return err
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }, [courseId, dir])

  /** 点「刷新文件列表」：按钮转圈（至少 MIN_REFRESH_MS），读完提示一下；读不出来时说原因。窗口回到前台等自动刷新用 reload，不提示 */
  const refresh = async (): Promise<void> => {
    if (refreshBusy.current) return
    refreshBusy.current = true
    setRefreshing(true)
    try {
      const [err] = await Promise.all([reload(), new Promise((r) => setTimeout(r, MIN_REFRESH_MS))])
      if (err) feedback.error(err, '刷新文件列表失败')
      else feedback.success('文件列表已刷新')
    } finally {
      refreshBusy.current = false
      setRefreshing(false)
    }
  }

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    if (!landing.paths.length) return
    const timer = setTimeout(() => setLanding((l) => (l.paths.length ? { ...l, paths: [] } : l)), motionMs())
    return () => clearTimeout(timer)
  }, [landing])

  /** 新建的位置：选中的文件夹 / 选中文件所在的文件夹 / 作业根目录 */
  const targetDir = (): string => {
    if (!selected) return dir
    return selected.type === 'dir' ? selected.path : parentDir(selected.path) || dir
  }

  const submitDialog = async (rawName: string): Promise<void> => {
    if (!dialog || dialogBusy) return
    const typed = rawName.trim()
    const notes = optsRef.current.notes !== undefined
    const invalid = validateName(typed, notes)
    if (invalid) return feedback.warning(invalid)
    // 笔记：新建的、本来是 Markdown 的改名时没写扩展名，都是 .md
    const note = notes && (dialog.mode === 'file' || (dialog.mode === 'rename' && dialog.node.type === 'file' && isMarkdownPath(dialog.node.path)))
    const name = note ? noteFileName(typed) : typed
    setDialogBusy(true)
    try {
      let moves: Moves = []
      let shown: string[] = []
      if (dialog.mode === 'rename') {
        const from = dialog.node.path
        const to = joinPath(parentDir(from), name)
        if (to !== from) {
          const release = (await optsRef.current.beforeRename?.(from)) ?? (() => {})
          try {
            await api.files.rename(courseId, from, to, dir)
            optsRef.current.onRenamed?.(from, to)
            moves = [{ from, to }]
            shown = [to]
          } finally {
            release(moves)
          }
        }
      } else {
        const { parent, mode } = dialog
        const path = joinPath(parent, name)
        await api.files.create(courseId, path, mode, dir)
        optsRef.current.onCreated?.(path, mode)
        shown = [path]
      }
      setDialog(null)
      // 改好、建好的在文件栏里选中、淡入（所在的文件夹展开），弹窗关了没了的焦点放到它上面：接着能按 ⌘Z 撤销
      void arrive(moves, shown)
    } catch (err) {
      feedback.error(err)
    } finally {
      setDialogBusy(false)
    }
  }

  /**
   * 移动、删除、撤销、重做、重命名、新建之后：文件树读好后展开着的文件夹、点过的那一项跟着换路径（moves），shown（到了新位置、回到文件栏里的）所在的文件夹展开、
   * 它们选中（在新的位置高亮）、淡入；淡出着的行（leaving）拿掉。removed（拿走了的）：点过的那一项在它里面就不再选着（不然新建会建在拿走了的文件夹里，又把它建出来），也不再多选
   */
  const arrive = async (moves: Moves, shown: string[] = moves.map((m) => m.to), removed: string[] = []): Promise<void> => {
    await reload()
    setExpanded((keys) => expandedAfter(keys, moves, shown, dir))
    setSelected((n) => {
      if (!n || removed.some((p) => isUnder(n.path, p))) return null
      const path = remapPath(n.path, moves)
      return path !== n.path ? { ...n, path, name: baseName(path) } : n
    })
    if (shown.length) setSelection({ paths: shown, anchor: shown[0] })
    else if (removed.length) setSelection({ paths: null, anchor: null })
    setLeaving([])
    setLanding((l) => ({ paths: shown, seq: l.seq + 1 }))
  }

  /** 要拿走的行先淡出（--ss-motion-fast；系统设置了「减少动态效果」时是 0），淡出完了再交给主进程 */
  const fadeOut = async (paths: string[]): Promise<void> => {
    setLeaving(paths)
    await new Promise((r) => setTimeout(r, motionMs('--ss-motion-fast')))
  }

  /**
   * 删除（右键「删除」「删除 N 项」）：不问，马上删掉（主进程先放着，提示里的「撤销」、⌘Z 放回来；不再能撤销时才移到废纸篓）。
   * 没保存的先存好、标签关掉；一次删几项算一步，删不掉的最后一起说
   */
  const trashMany = async (paths: string[]): Promise<void> => {
    const top = topLevel(paths)
    if (!top.length) return
    await fadeOut(top)
    let r: RemoveResult | null = null
    try {
      const release = (await optsRef.current.beforeTrash?.(top)) ?? (() => {})
      try {
        r = await api.files.remove(courseId, { dir, paths: top })
        for (const p of r.removed) optsRef.current.onTrashed?.(p)
      } finally {
        release([])
      }
    } catch (err) {
      feedback.error(err, '删除失败')
    }
    const removed = r?.removed ?? []
    await arrive([], [], removed)
    if (r?.undoId) optsRef.current.offerUndo?.(trashMessage(removed.length), r.undoId)
    if (r?.failed.length) feedback.error(new Error(r.failed.map((f) => f.error).join('；')), `有 ${r.failed.length} 项没能删除`)
  }

  /**
   * 把拖进来 / 粘贴的文件复制到 destDir：有本地路径的（Finder 里的文件和文件夹）整个复制；
   * 没有的（截图、从网页拖来的图片）按内容保存。重名的自动改名，不覆盖已有的文件
   */
  const importFiles = async (destDir: string, files: File[], pasted = false): Promise<void> => {
    if (importBusy.current) return feedback.warning('上一次复制还没完成，等它完成后再拖进来或粘贴')
    importBusy.current = true
    setImporting({ dir: destDir, count: files.length })
    const items: ImportResult['items'] = []
    const skipped: string[] = []
    const ignored: string[] = []
    const add = (r: ImportResult): void => {
      items.push(...r.items)
      skipped.push(...r.skipped)
      ignored.push(...(r.ignored ?? []))
    }
    try {
      const local = files.filter((f) => !!pathForFile(f))
      if (local.length) add(await importLocalFiles(courseId, destDir, local, dir))
      for (const f of files.filter((x) => !local.includes(x))) {
        if (optsRef.current.notes === undefined && f.size > MAX_FILE_SIZE) throw new Error(`「${f.name}」超过了 GitHub 单个文件 100MB 的上限，复制进来也提交不了`)
        const name = pasted && /^image\.png$/i.test(f.name) ? screenshotName(new Date()) : f.name
        add(await api.files.importData(courseId, destDir, name, new Uint8Array(await f.arrayBuffer()), dir))
      }
    } catch (err) {
      feedback.error(err, pasted ? '粘贴失败' : '复制失败')
    } finally {
      importBusy.current = false
      setImporting(null)
    }
    if (items.length) {
      if (destDir !== dir) setExpanded((keys) => (keys.includes(destDir) ? keys : [...keys, destDir]))
      optsRef.current.onImported?.(items)
      feedback.success(importMessage(items, destDir || (optsRef.current.notes ?? '')))
    }
    if (skipped.length) feedback.warning(skippedMessage(skipped))
    if (ignored.length) feedback.warning(ignoredMessage(ignored, destDir))
    void reload()
  }

  /**
   * 在文件树里粘贴（⌘V）：复制到 destDir（和拖进来一样按位置算：焦点在文件夹行 = 这个文件夹，在文件行 = 它所在的文件夹，其它 = 作业文件夹）。
   * 复制好了才 resolve（这时按的 ⌘Z 等它，见 useFileUndo 的 wait）
   */
  const paste = async (destDir: string, files: File[]): Promise<void> => {
    if (!files.length) return feedback.warning('剪贴板里没有文件或图片。可以先在 Finder 里拷贝文件，或者截图到剪贴板，再到这里粘贴')
    return importFiles(destDir, files, true)
  }

  const reveal = (path: string): void => {
    api.files.reveal(courseId, path).catch((err) => feedback.error(err))
  }

  const openExternal = (path: string): void => {
    api.files.openExternal(courseId, path).catch((err) => feedback.error(err, '无法用系统程序打开'))
  }

  /** 右键「添加到 .gitignore」：规则写在仓库根目录的 .gitignore，提交作业时一起提交；已经提交过的文件主进程会拒绝并说明原因 */
  const ignore = async (node: FileNode): Promise<void> => {
    try {
      const { already } = await api.files.addToGitignore(courseId, node.path)
      feedback.success(already ? `「${node.name}」已经被忽略了` : `已把「${node.name}」添加到 .gitignore，提交作业时会一起提交这条规则`)
      if (!already) optsRef.current.onIgnored?.()
      void reload()
    } catch (err) {
      feedback.error(err)
    }
  }

  return {
    root,
    loading,
    error,
    reload,
    refreshing,
    refresh,
    selected,
    select: setSelected,
    selection,
    /** 点了一行（见 treeMove.ts 的 selectRows）：plain 回到平常的高亮，⌘ 点 / ⇧ 点多选 */
    selectRows: (path: string, how: SelectHow, order: string[], shown: string[], start?: string | null) =>
      setSelection((sel) => selectRows(sel, path, how, order, shown, start)),
    /** Esc：不再多选 */
    clearSelection: () => setSelection((sel) => (sel.paths ? { ...sel, paths: null } : sel)),
    arrive,
    fadeOut,
    landing,
    leaving,
    expanded,
    setExpanded,
    dialog,
    dialogBusy,
    /** parent：建在哪个文件夹（右键菜单）；不传 = 选中的文件夹 / 选中文件所在的文件夹 / 作业根目录 */
    openCreate: (mode: 'file' | 'dir', parent?: string) => setDialog({ mode, parent: parent ?? targetDir() }),
    openRename: (node: FileNode) => setDialog({ mode: 'rename', node }),
    closeDialog: () => setDialog(null),
    submitDialog,
    trash: (node: FileNode) => trashMany([node.path]),
    trashMany,
    importing,
    importFiles,
    paste,
    reveal,
    openExternal,
    ignore
  }
}
