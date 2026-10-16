/** 面向用户的错误：message 是给学生看的中文说明，detail 是技术细节（git 原始输出等） */
export class UserError extends Error {
  constructor(
    message: string,
    public readonly detail?: string
  ) {
    super(message)
    this.name = 'UserError'
  }
}

export class GitError extends Error {
  constructor(
    public readonly args: string[],
    public readonly exitCode: number,
    public readonly output: string
  ) {
    super(explainGitError(output) ?? `git ${args[0] ?? ''} 执行失败（退出码 ${exitCode}）`)
    this.name = 'GitError'
  }
  get detail(): string {
    return `$ git ${this.args.join(' ')}\n${this.output}`.trim()
  }
}

/** 把常见的 git 报错翻译成中文提示；无法识别返回 null */
export function explainGitError(output: string): string | null {
  const o = output.toLowerCase()
  if (o.includes('could not read username') || o.includes('authentication failed') || o.includes('invalid username or password'))
    return 'GitHub 认证失败：请在设置中配置有效的 GitHub Token'
  if (o.includes('permission denied (publickey)')) return 'SSH 认证失败：GitHub 不认这把密钥，请在设置中检查 SSH 密钥是否已添加到 GitHub'
  if (o.includes('host key verification failed')) return 'SSH 主机校验失败'
  if (o.includes('repository not found') || o.includes('not found')) return '仓库不存在，或当前账号没有访问权限'
  if (o.includes('could not resolve host') || o.includes('unable to access') || o.includes('timed out') || o.includes('connection refused'))
    return '网络连接失败，请检查网络后重试'
  if (o.includes('non-fast-forward') || o.includes('fetch first') || o.includes('[rejected]')) return '远端作业库有你本地没有的提交，需要先合并'
  if (o.includes('index.lock')) return '仓库正被其他操作占用，请稍后重试'
  return null
}

export function errorDetail(err: unknown): string | undefined {
  if (err instanceof GitError) return err.detail
  if (err instanceof UserError) return err.detail
  return undefined
}
