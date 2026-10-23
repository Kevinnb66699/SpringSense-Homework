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

/** 仓库现在的状态不能让应用操作（不在这门课的分支上、终端里有没完成的操作，见 courseRepoProblem；课程文件夹不见了）：课程状态里实时显示，不记成同步错误 */
export class RepoStateError extends UserError {}

/** 跳过前置的 -c key=value 等选项，取 git 子命令名 */
function subcommandOf(args: string[]): string {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' || args[i] === '-C') i++
    else if (!args[i].startsWith('-')) return args[i]
  }
  return ''
}

/** --progress 的输出用回车（\r）原地刷新进度：每行只留最后一次，和终端里看到的一样 */
function terminalText(output: string): string {
  return output
    .split('\n')
    .map((line) => {
      const l = line.replace(/\r+$/, '')
      return l.slice(l.lastIndexOf('\r') + 1)
    })
    .join('\n')
}

export class GitError extends Error {
  constructor(
    public readonly args: string[],
    public readonly exitCode: number,
    public readonly output: string
  ) {
    super(explainGitError(output) ?? `git ${subcommandOf(args)} 执行失败（退出码 ${exitCode}）`)
    this.name = 'GitError'
  }
  get detail(): string {
    return `$ git ${this.args.join(' ')}\n${terminalText(this.output)}`.trim()
  }
}

/** 把常见的 git 报错翻译成中文提示；无法识别返回 null */
export function explainGitError(output: string): string | null {
  const o = output.toLowerCase()
  if (o.includes('could not read username') || o.includes('authentication failed') || o.includes('invalid username or password'))
    return 'GitHub 认证失败：请在设置中配置有效的 GitHub Token'
  if (o.includes('permission denied (publickey)')) return 'SSH 认证失败：GitHub 不认这把密钥，请在设置中检查 SSH 密钥是否已添加到 GitHub'
  if (o.includes('host key verification failed')) return 'SSH 主机校验失败'
  if (o.includes('repository not found') || o.includes('does not appear to be a git repository')) return '仓库不存在，或当前账号没有访问权限'
  // HTTPS 403 的输出里也有 "unable to access"，要排在网络错误之前
  if (o.includes('the requested url returned error: 403')) return '没有权限访问这个仓库：请确认 GitHub Token 有该仓库的读写权限'
  if (o.includes('please tell me who you are')) return '请先在设置里填写提交身份（姓名和邮箱）'
  // curl 低速中止（operation too slow）、ssh ConnectTimeout / ServerAlive、runner 的无响应中止都归为超时
  if (o.includes('timed out') || o.includes('too slow') || o.includes('not responding')) return '网络超时：连接 GitHub 太慢或中断了，请检查网络后重试'
  if (o.includes('could not resolve host') || o.includes('unable to access') || o.includes('connection refused'))
    return '网络连接失败，请检查网络后重试'
  if (o.includes('non-fast-forward') || o.includes('fetch first') || o.includes('[rejected]')) return '远端作业库有你本地没有的提交，需要先合并'
  if (o.includes('refusing to merge unrelated histories')) return '作业库和课程库没有共同的历史，无法合并：请确认填写的课程库就是作业库 fork 的来源'
  if (o.includes('untracked working tree files would be overwritten')) return '有未提交的新文件挡住了要合并进来的文件，请把它们改名或移走后重试'
  if (o.includes('index.lock')) return '仓库正被其他操作占用，请稍后重试'
  if (o.includes('detected dubious ownership'))
    return 'git 认为这个文件夹不属于当前用户（常见于 U 盘、exFAT / FAT32 格式的移动硬盘、网络共享盘，或别的账号建的文件夹），出于安全考虑拒绝在里面操作。请把课程放到自己电脑的硬盘上；确认这个文件夹可信的话，可以按详情里的命令把它加入 safe.directory'
  // SSH 密钥属于别的账号（或是只读的部署密钥）：GitHub 认得这把密钥，但它没有这个仓库的权限
  const deniedTo = /permission to \S+ denied to (.+?)\.?\s*$/im.exec(output)
  if (deniedTo)
    return `GitHub 拒绝了这次操作：当前 SSH 密钥对应的是「${deniedTo[1]}」，没有这个仓库的写入权限。请到设置里换成添加在自己账号上的密钥`
  // SSH 连接中途断开（GitHub 偶尔会这样）时 git 只说"Could not read from remote repository"
  if (o.includes('could not read from remote repository') && /connection (closed|reset)|kex_exchange_identification|broken pipe/.test(o))
    return 'SSH 连接 GitHub 时连接被中断了。请稍后重试；一直失败的话，到设置里测试 SSH 连接'
  return null
}

export function errorDetail(err: unknown): string | undefined {
  if (err instanceof GitError) return err.detail
  if (err instanceof UserError) return err.detail
  return undefined
}
