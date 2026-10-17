import { useEffect, useRef, useState } from 'react'
import type { CommitInfo, FileContent } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { errorText } from './fileKind'

/** 'working' = 当前工作区；其它为提交 sha */
export type VersionKey = 'working' | string

export interface VersionState {
  loading: boolean
  content?: FileContent
  error?: string
}

interface Options {
  /** 恢复前调用（保存编辑器里未保存的内容）；返回 false 则不恢复 */
  beforeRestore?(path: string): Promise<boolean>
  onRestored?(path: string): void
}

/**
 * 文件在某个提交中的路径。版本列表用 --follow 取得，改名之前的提交里文件是旧路径；
 * 此时 name-status 只列出被跟踪的这个文件。取不到时用当前路径。
 */
export function pathAtCommit(commit: CommitInfo | undefined, path: string): string {
  if (!commit) return path
  return commit.files.find((f) => f.path === path)?.path ?? commit.files[0]?.path ?? path
}

/** 单个文件的版本历史：版本列表、查看某个版本、恢复到某个版本。path 为 null 表示弹窗关闭 */
export function useFileHistory(courseId: string, path: string | null, opts: Options = {}) {
  const feedback = useFeedback()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [commits, setCommits] = useState<CommitInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<VersionKey>('working')
  // undefined = 读取中；null = 工作区中没有这个文件
  const [current, setCurrent] = useState<FileContent | null | undefined>(undefined)
  // 工作区里这个文件有未提交的改动
  const [changed, setChanged] = useState(false)
  const [version, setVersion] = useState<VersionState | null>(null)
  const [restoring, setRestoring] = useState(false)

  const loadCurrent = (p: string, isCancelled: () => boolean = () => false): void => {
    api.files
      .read(courseId, p)
      .then((c) => !isCancelled() && setCurrent(c))
      .catch(() => !isCancelled() && setCurrent(null))
    api.git
      .changes(courseId)
      .then((list) => !isCancelled() && setChanged(list.some((f) => f.path === p)))
      .catch((err) => console.error('[history] git.changes', err))
  }

  useEffect(() => {
    if (!path) return
    let cancelled = false
    setSelected('working')
    setCommits([])
    setCurrent(undefined)
    setChanged(false)
    setLoading(true)
    api.git
      .log(courseId, { path })
      .then((c) => !cancelled && setCommits(c))
      .catch((err) => !cancelled && feedback.error(err, '读取版本历史失败'))
      .finally(() => !cancelled && setLoading(false))
    loadCurrent(path, () => cancelled)
    return () => {
      cancelled = true
    }
    // feedback / loadCurrent 每次渲染都会变化，只在文件变化时重新加载
  }, [courseId, path])

  // 所选版本中这个文件的路径（文件后来改过名时是旧路径）
  const versionPath = !path || selected === 'working' ? null : pathAtCommit(commits.find((c) => c.sha === selected), path)

  useEffect(() => {
    if (!versionPath || selected === 'working') {
      setVersion(null)
      return
    }
    let cancelled = false
    setVersion({ loading: true })
    api.git
      .fileAt(courseId, selected, versionPath)
      .then((content) => !cancelled && setVersion({ loading: false, content }))
      .catch((err) => !cancelled && setVersion({ loading: false, error: errorText(err) }))
    return () => {
      cancelled = true
    }
  }, [courseId, versionPath, selected])

  /** 返回是否恢复成功 */
  const restore = async (): Promise<boolean> => {
    if (!path || !versionPath || selected === 'working') return false
    setRestoring(true)
    try {
      if (optsRef.current.beforeRestore && !(await optsRef.current.beforeRestore(path))) return false
      await api.git.restoreFile(courseId, selected, versionPath, path)
      feedback.success('已恢复，可在提交面板检查后提交')
      loadCurrent(path)
      optsRef.current.onRestored?.(path)
      return true
    } catch (err) {
      feedback.error(err, '恢复失败')
      return false
    } finally {
      setRestoring(false)
    }
  }

  return { commits, loading, selected, select: setSelected, current, changed, versionPath, version, restoring, restore }
}
