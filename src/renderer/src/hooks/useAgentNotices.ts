import { useLocation, useNavigate } from 'react-router-dom'
import { useFeedback } from '../lib/feedback'
import { useAppEvent } from '../lib/useAppEvent'

/** AI 工具的提示同时只显示一条：新的换掉旧的（连着改了几个文件时不堆一串） */
const TOAST_KEY = 'ss-agent'

/**
 * AI 工具（MCP / 命令行 springsense）改了东西时（主进程发 agent-activity）：轻提示一下，不挡操作。
 * 带着作业的有「打开」（已经在那个作业里时不带）
 */
export function useAgentNotices(): void {
  const feedback = useFeedback()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  useAppEvent(['agent-activity'], (e) => {
    if (e.type !== 'agent-activity') return
    const route = e.open ? `/assignment/${encodeURIComponent(e.open.courseId)}/${encodeURIComponent(e.open.dir)}` : null
    const action = route && route !== pathname ? { label: '打开', onClick: () => navigate(route) } : undefined
    feedback[e.tone === 'warning' ? 'warning' : 'success'](e.text, { key: TOAST_KEY, duration: e.tone === 'warning' ? 10 : 6, action })
  })
}
