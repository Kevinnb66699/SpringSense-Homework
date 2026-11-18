import { useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAppEvent } from '../lib/useAppEvent'

/** AI 工具的一般提示同时只显示一条：新的换掉旧的（连着改了几个文件时不堆一串） */
const TOAST_KEY = 'ss-agent'

/**
 * AI 工具（MCP / 命令行 springsense）改了东西时（主进程发 agent-activity）：轻提示一下，不挡操作。
 * 带着作业的有「打开」（已经在那个作业里时不带）；删掉的备忘有「撤销」。
 * 提交、删除、只做成一部分的（important）各自一条、停得久一点，不被后面马上来的提示换掉（提交了马上又勾了备忘时也看得到提交了）
 */
export function useAgentNotices(): void {
  const feedback = useFeedback()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const seq = useRef(0)
  useAppEvent(['agent-activity'], (e) => {
    if (e.type !== 'agent-activity') return
    const route = e.open ? `/assignment/${encodeURIComponent(e.open.courseId)}/${encodeURIComponent(e.open.dir)}` : null
    const memo = e.undoMemo
    const action = memo
      ? {
          label: '撤销',
          onClick: () =>
            void api.memos.restore(memo, {}).then(
              (m) => feedback.success(`已恢复备忘「${m.title}」`),
              (err: unknown) => feedback.error(err, '没能撤销删除')
            )
        }
      : route && route !== pathname
        ? { label: '打开', onClick: () => navigate(route) }
        : undefined
    const key = e.important ? `${TOAST_KEY}-${++seq.current}` : TOAST_KEY
    feedback[e.tone === 'warning' ? 'warning' : 'success'](e.text, { key, duration: e.important ? 10 : 6, action })
  })
}
