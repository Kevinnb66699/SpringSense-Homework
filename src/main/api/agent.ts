import type { AgentSetupState, AgentToolId } from '@shared/agent'
import type { Api } from '@shared/api'
import { shimPath } from '../core/agentInstall'
import { addTool, installCli, installCliAdmin, loginPathOf, removeTool, runProgram, setupState, uninstallCli, type SetupEnv } from '../core/agentSetup'
import type { AppContext } from '../core/context'
import { UserError } from '../core/errors'

const TOOLS: AgentToolId[] = ['claude', 'cursor', 'codex']

function toolOf(v: unknown): AgentToolId {
  if (!TOOLS.includes(v as AgentToolId)) throw new UserError('参数不对')
  return v as AgentToolId
}

/** 设置页「AI 工具接入」（见 core/agentSetup.ts）：做完都返回最新的状态 */
export function createAgentApi(ctx: AppContext): Api['agent'] {
  // SPRINGSENSE_AGENT_HOME：测试用（E2E 默认指到临时文件夹，不读学生 / 开发者自己的 ~/.cursor、~/.codex、~/.claude.json）
  const home = process.env.SPRINGSENSE_AGENT_HOME || ctx.paths.home
  const se: SetupEnv = {
    home,
    shim: shimPath(ctx.paths.userData),
    platform: process.platform,
    env: process.env,
    loginPath: loginPathOf(process.env, process.platform, home),
    run: runProgram
  }
  const then = async (fn: () => Promise<void>): Promise<AgentSetupState> => {
    await fn()
    return setupState(se)
  }
  return {
    state: () => setupState(se),
    installCli: () => then(() => installCli(se)),
    installCliAdmin: () => then(() => installCliAdmin(se)),
    uninstallCli: () => then(() => uninstallCli(se)),
    addTool: (tool) => then(() => addTool(se, toolOf(tool))),
    removeTool: (tool) => then(() => removeTool(se, toolOf(tool)))
  }
}
