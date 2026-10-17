import { useCallback, useEffect, useRef, useState } from 'react'
import { App } from 'antd'
import type { CommitInfo } from '@shared/types'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { errorText } from './fileKind'

export const REVERT_CONFIRM_TEXT =
  '会新建一个“撤销”提交并推送，你的作业库历史会保留这两条记录，老师能看到。撤回后文件会回到提交前的样子。'

interface Options {
  onReverted?(): void
  onConflict?(): void
}

/** 作业文件夹的提交历史 + 安全撤回（git revert） */
export function useCommitHistory(courseId: string, dir: string, opts: Options = {}) {
  const feedback = useFeedback()
  const { message } = App.useApp()
  const optsRef = useRef(opts)
  optsRef.current = opts
  const [commits, setCommits] = useState<CommitInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reverting, setReverting] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setCommits(await api.git.log(courseId, { dir }))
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

  /** confirmed：界面已经用自己的确认框确认过，不再弹确认框 */
  const revert = async (commit: CommitInfo, opts: { confirmed?: boolean } = {}): Promise<void> => {
    const ok = opts.confirmed || (await feedback.confirm({ title: '撤回此次提交？', content: REVERT_CONFIRM_TEXT, okText: '撤回', danger: true }))
    if (!ok) return
    setReverting(commit.sha)
    try {
      const r = await api.git.revertCommit(courseId, commit.sha)
      if (r.notice) void message.info({ content: r.notice, duration: 10 })
      if (r.conflict) {
        feedback.warning('已在本地撤回，但同步远端作业库时出现冲突，请先解决冲突')
        optsRef.current.onConflict?.()
      } else if (r.pushed) {
        feedback.success('已撤回，并推送到你的作业库')
      } else {
        feedback.warning(`已在本地撤回，但推送失败：${r.pushError ?? '未知错误'}。可以在「提交」面板重试推送`)
      }
      optsRef.current.onReverted?.()
    } catch (err) {
      feedback.error(err, '撤回失败')
    } finally {
      setReverting(null)
      void reload()
    }
  }

  return { commits, loading, error, reload, reverting, revert }
}
