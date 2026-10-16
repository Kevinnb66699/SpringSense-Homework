import { useCallback, useEffect, useRef, useState } from 'react'
import { App } from 'antd'
import type { ChangedFile, SubmitResult } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { baseName, errorText } from './fileKind'

/** 提交 assignment-03：新增 2 个文件，修改 1 个文件（省略为 0 的项） */
export function buildCommitMessage(dir: string, files: ChangedFile[]): string {
  let added = 0
  let modified = 0
  let deleted = 0
  for (const f of files) {
    if (f.status === 'added' || f.status === 'untracked') added++
    else if (f.status === 'deleted') deleted++
    else modified++
  }
  const parts = [
    added ? `新增 ${added} 个文件` : '',
    modified ? `修改 ${modified} 个文件` : '',
    deleted ? `删除 ${deleted} 个文件` : ''
  ].filter(Boolean)
  return parts.length ? `提交 ${dir}：${parts.join('，')}` : `提交 ${dir}`
}

/** 显示的改动（作业文件夹外的只在 showOutside 时显示）与勾选状态；没手动改过的默认勾选作业文件夹内的改动 */
function pickItems(changes: ChangedFile[], picked: Record<string, boolean>, showOutside: boolean) {
  return changes
    .filter((f) => f.inAssignment || showOutside)
    .map((file) => ({ file, checked: picked[file.path] ?? file.inAssignment }))
}

interface Options {
  /** 提交前保存编辑器里未保存的文件；ok=false 时取消提交，saved>0 时重新读取改动列表 */
  beforeSubmit?(): Promise<{ ok: boolean; saved: number }>
  /** 产生了新提交或推送之后 */
  onCommitted?(): void
  /** 丢弃改动之后（参数为受影响的路径） */
  onDiscarded?(paths: string[]): void
  /** 推送前合并远端作业库时出现冲突 */
  onConflict?(): void
}

/** 提交面板：改动列表、勾选、提交说明、提交并推送、重试推送、丢弃改动 */
export function useSubmitPanel(courseId: string, dir: string, opts: Options = {}) {
  const feedback = useFeedback()
  // message 已用作提交说明
  const { message: toast } = App.useApp()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [changes, setChanges] = useState<ChangedFile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showOutside, setShowOutside] = useState(false)
  // 用户手动改过的勾选状态；没改过的默认勾选作业文件夹内的改动
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  // null = 使用自动生成的提交说明；用户编辑后不再自动覆盖
  const [draft, setDraft] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [pushing, setPushing] = useState(false)
  const [result, setResult] = useState<SubmitResult | null>(null)

  const reload = useCallback(async () => {
    try {
      setChanges(await api.git.changes(courseId, dir))
      setError(null)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [courseId, dir])

  useEffect(() => {
    void reload()
  }, [reload])

  const items = pickItems(changes, picked, showOutside)
  const selected = items.filter((i) => i.checked).map((i) => i.file)
  const message = draft ?? buildCommitMessage(dir, selected)

  const handleResult = (r: SubmitResult): void => {
    setResult(r)
    // 推送前合并远端时的补充说明，如未提交的同名文件已改名
    if (r.notice) void toast.info({ content: r.notice, duration: 10 })
    optsRef.current.onCommitted?.()
    if (r.conflict) optsRef.current.onConflict?.()
  }

  const submit = async (): Promise<void> => {
    setSubmitting(true)
    setResult(null)
    try {
      // 先保存编辑器里未保存的内容，提交的才是学生看到的内容
      const saved = (await optsRef.current.beforeSubmit?.()) ?? { ok: true, saved: 0 }
      if (!saved.ok) return feedback.error('有文件没能保存，已取消提交')
      let files = selected
      if (saved.saved) {
        const fresh = await api.git.changes(courseId, dir)
        setChanges(fresh)
        files = pickItems(fresh, picked, showOutside).filter((i) => i.checked).map((i) => i.file)
      }
      // 重命名的文件同时提交原路径（原路径的删除）
      const paths = files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]))
      const text = (draft ?? buildCommitMessage(dir, files)).trim()
      if (!paths.length) return feedback.warning('请先勾选要提交的文件')
      if (!text) return feedback.warning('请填写提交说明')
      const r = await api.git.submit(courseId, { paths, message: text })
      if (r.committed) {
        setDraft(null)
        setPicked({})
      }
      handleResult(r)
    } catch (err) {
      feedback.error(err, '提交失败')
    } finally {
      setSubmitting(false)
      void reload()
    }
  }

  const push = async (): Promise<void> => {
    setPushing(true)
    try {
      handleResult(await api.git.push(courseId))
    } catch (err) {
      feedback.error(err, '推送失败')
    } finally {
      setPushing(false)
    }
  }

  const discard = async (f: ChangedFile): Promise<void> => {
    const isNew = f.status === 'untracked' || f.status === 'added'
    const ok = await feedback.confirm({
      title: `丢弃对「${baseName(f.path)}」的改动？`,
      content: isNew ? '这是新文件，丢弃后会被移到废纸篓。' : '文件会恢复到上次提交时的样子，这些改动将无法找回。',
      okText: '丢弃',
      danger: true
    })
    if (!ok) return
    try {
      await api.git.discard(courseId, [f.path])
      optsRef.current.onDiscarded?.(f.oldPath ? [f.path, f.oldPath] : [f.path])
    } catch (err) {
      feedback.error(err, '丢弃失败')
    } finally {
      void reload()
    }
  }

  return {
    items,
    outsideCount: changes.filter((f) => !f.inAssignment).length,
    loading,
    error,
    reload,
    showOutside,
    setShowOutside,
    toggle: (path: string, checked: boolean) => setPicked((p) => ({ ...p, [path]: checked })),
    toggleAll: (checked: boolean) =>
      setPicked((p) => ({ ...p, ...Object.fromEntries(items.map((i) => [i.file.path, checked])) })),
    message,
    setMessage: (value: string) => setDraft(value),
    submitting,
    pushing,
    result,
    clearResult: () => setResult(null),
    submit,
    push,
    discard
  }
}
