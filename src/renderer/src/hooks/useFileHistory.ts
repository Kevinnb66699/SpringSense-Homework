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
  onRestored?(path: string): void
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
  const [version, setVersion] = useState<VersionState | null>(null)
  const [restoring, setRestoring] = useState(false)

  const loadCurrent = (p: string, isCancelled: () => boolean = () => false): void => {
    api.files
      .read(courseId, p)
      .then((c) => !isCancelled() && setCurrent(c))
      .catch(() => !isCancelled() && setCurrent(null))
  }

  useEffect(() => {
    if (!path) return
    let cancelled = false
    setSelected('working')
    setCommits([])
    setCurrent(undefined)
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

  useEffect(() => {
    if (!path || selected === 'working') {
      setVersion(null)
      return
    }
    let cancelled = false
    setVersion({ loading: true })
    api.git
      .fileAt(courseId, selected, path)
      .then((content) => !cancelled && setVersion({ loading: false, content }))
      .catch((err) => !cancelled && setVersion({ loading: false, error: errorText(err) }))
    return () => {
      cancelled = true
    }
  }, [courseId, path, selected])

  const restore = async (): Promise<void> => {
    if (!path || selected === 'working') return
    setRestoring(true)
    try {
      await api.git.restoreFile(courseId, selected, path)
      feedback.success('已恢复，可在提交面板检查后提交')
      loadCurrent(path)
      optsRef.current.onRestored?.(path)
    } catch (err) {
      feedback.error(err, '恢复失败')
    } finally {
      setRestoring(false)
    }
  }

  return { commits, loading, selected, select: setSelected, current, version, restoring, restore }
}
