import { useCallback, useEffect, useState } from 'react'
import type { AgentSetupState, AgentToolId } from '@shared/agent'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'

export const AGENT_TOOL_NAMES: Record<AgentToolId, string> = { claude: 'Claude Code', cursor: 'Cursor', codex: 'Codex' }

const TOAST_KEY = 'ss-agent-setup'

/**
 * 设置页「AI 工具接入」的逻辑（样子在 components/settings/AgentSection.tsx）：读状态、放进 PATH / 拿掉、添加到各个 AI 工具 / 移除。
 * 同一时间只做一件事（busy 是正在做的那个按钮：cli，或者 claude:add、cursor:remove 这样的）；窗口回到前台时重新读一次（可能在终端里自己运行了 claude mcp add）
 */
export function useAgentSetup() {
  const fb = useFeedback()
  const [state, setState] = useState<AgentSetupState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setState(await api.agent.state())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  const run = async (key: string, fn: () => Promise<AgentSetupState>, done: string): Promise<void> => {
    if (busy) return
    setBusy(key)
    try {
      setState(await fn())
      // 连着点了几个：新的提示换掉旧的，不堆一串
      fb.success(done, { key: TOAST_KEY })
    } catch (err) {
      // 「已取消」（管理员密码框点了取消）不算出错
      if (err instanceof Error && err.message === '已取消') fb.warning('已取消', { key: TOAST_KEY })
      else fb.error(err)
      void load()
    } finally {
      setBusy(null)
    }
  }

  return {
    state,
    error,
    busy,
    reload: load,
    installCli: () => run('cli', () => api.agent.installCli(), '已安装命令行工具：在终端里输入 springsense 就能用（已经开着的终端要重新打开）'),
    installCliAdmin: () => run('cli', () => api.agent.installCliAdmin(), `已安装命令行工具到 /usr/local/bin`),
    uninstallCli: () => run('cli', () => api.agent.uninstallCli(), '已卸载命令行工具'),
    addTool: (tool: AgentToolId) => run(`${tool}:add`, () => api.agent.addTool(tool), `已添加到 ${AGENT_TOOL_NAMES[tool]}：重新打开 ${AGENT_TOOL_NAMES[tool]} 后就能用`),
    removeTool: (tool: AgentToolId) => run(`${tool}:remove`, () => api.agent.removeTool(tool), `已从 ${AGENT_TOOL_NAMES[tool]} 移除`)
  }
}
