// SpringSense Homework 的命令行工具 springsense（也是 MCP 服务：springsense mcp）。单独打包成一个文件 out/main/agent.cjs（electron.vite.config.ts），
// 应用每次启动时复制到 userData/agent/ 下，由那里的小脚本用应用自己的可执行文件当 Node 运行（ELECTRON_RUN_AS_NODE=1），学生不用装 Node。
// 它只和应用的本机 socket 说话（client.ts），自己不读写作业库、不碰 Token
import { readFileSync } from 'node:fs'
import { AgentClient, launcherFor, readEndpoint, socketOf, type ClientTarget } from './client'
import { runCli, type Call } from './cli'
import { runMcp } from './mcp'

/** 每次连之前重新读 agent.json：MCP 服务一开就是几个小时，之间应用可能重启了（Windows 上命名管道换了名字）、挪了位置又打开过 */
const target = (): ClientTarget => {
  const endpoint = readEndpoint(__dirname)
  return { socket: socketOf(process.env, endpoint), launch: launcherFor(endpoint, process.env, process.platform) }
}

let client: AgentClient | null = null
/** 用到时才连（help 不用连应用） */
const call: Call = (op, args) => {
  // 在后台打开应用要等一会儿（第一次打开、刚热更新完更久）：在 stderr 说一声（MCP 时 stdout 只能有 MCP 的消息）
  client ??= new AgentClient(target, { onLaunch: () => process.stderr.write('SpringSense Homework 没有在运行，正在后台打开它…\n') })
  return client.call(op, args)
}

/** 管道传进来的内容；stdin 是终端、或者开着却 3 秒都没传东西（AI 工具没接 stdin）时为 null，不一直等。马上就结束了的（/dev/null、关着的）是空的 Buffer */
function readStdin(): Promise<Buffer | null> {
  if (process.stdin.isTTY) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const idle = setTimeout(() => {
      process.stdin.pause()
      resolve(null)
    }, 3000)
    process.stdin.on('data', (c: Buffer) => {
      clearTimeout(idle)
      chunks.push(c)
    })
    process.stdin.on('end', () => {
      clearTimeout(idle)
      resolve(Buffer.concat(chunks))
    })
    process.stdin.on('error', reject)
  })
}

// 管道另一头先关了（springsense read … | head、MCP 客户端中途退出）：要的输出已经拿到了，安静地结束——
// 不然没人接的 EPIPE 会变成一大段报错、退出码 1。stderr 关了就不写了，别的照常做完
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EPIPE') throw err
  process.exit(0)
})
process.stderr.on('error', () => {})

/** 写完 stdout 再退出（管道另一头慢的时候 process.exit 会截掉输出；写出错时 stdout 的 error 已经处理了，这里照样退出） */
const exit = (code: number): void => {
  process.stdout.write('', () => process.exit(code))
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv[0] === 'mcp') {
    await runMcp(process.stdin, {
      call,
      write: (line) => process.stdout.write(line + '\n'),
      version: readEndpoint(__dirname)?.version ?? 'dev',
      log: (m) => process.stderr.write(m + '\n')
    })
    return exit(0)
  }
  const code = await runCli(argv, call, {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
    readStdin,
    readFile: (p) => readFileSync(p),
    now: () => new Date()
  })
  exit(code)
}

void main().catch((err: unknown) => {
  process.stderr.write(`springsense：${err instanceof Error ? err.message : String(err)}\n`)
  exit(1)
})
