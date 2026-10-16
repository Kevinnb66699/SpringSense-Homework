// OWNER: assignments agent. 以下为跨模块依赖的签名桩，实现时保持签名不变。
import type { AppContext } from './context'

/** 用当前配置的 DeepSeek Key 发一个极小的请求，验证 Key 与模型可用 */
export async function testDeepseek(_ctx: AppContext): Promise<{ ok: boolean; message: string }> {
  throw new Error('未实现')
}
