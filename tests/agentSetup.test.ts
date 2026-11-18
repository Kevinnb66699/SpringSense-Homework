// 设置页「AI 工具接入」（main/core/agentSetup.ts），全部用假的 HOME、假的登录 PATH、假的 claude：
// 命令行工具放进 PATH / 拿掉（不覆盖别人的）；Cursor 的 mcp.json 合并（别的服务器留着、先备份、写坏了的不动）；
// Codex 的 config.toml 只加 / 拿掉自己那一段（注释、别的表一个字不动，写坏了的、写法认不出的不动）；Claude Code 用它的命令行
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addClaude,
  addCodex,
  addCursor,
  adminScript,
  claudeCommand,
  claudeRemoveCommand,
  codexFile,
  codexStatus,
  cursorFile,
  cursorStatus,
  installCli,
  loginPathOf,
  mcpJson,
  removeCodex,
  removeCursor,
  runProgram,
  setupState,
  uninstallCli,
  type SetupEnv
} from '../src/main/core/agentSetup'
import { makeTempDir, removeDir } from './helpers/fixtures'

let root: string
let home: string
let shim: string
let se: SetupEnv

beforeEach(() => {
  root = makeTempDir('agent-setup-')
  home = join(root, 'home')
  mkdirSync(home)
  shim = join(root, 'Application Support', 'SpringSense Homework', 'agent', 'springsense')
  mkdirSync(join(shim, '..'), { recursive: true })
  writeFileSync(shim, '#!/bin/sh\n')
  chmodSync(shim, 0o755)
  se = {
    home,
    shim,
    platform: 'darwin',
    env: { SPRINGSENSE_AGENT_CLAUDE: 'none' },
    loginPath: async () => `${join(home, '.local', 'bin')}:/usr/bin:/bin`,
    run: runProgram
  }
})
afterEach(() => removeDir(root))

const read = (p: string): string => readFileSync(p, 'utf8')

describe('命令行工具放进 PATH', () => {
  it('放进 PATH 里第一个能写的文件夹（指向小脚本的符号链接）；状态跟着变；卸载只拿掉自己的', async () => {
    let st = (await setupState(se)).cli
    expect(st).toEqual({ supported: true, installed: null, target: null, adminDir: null })
    mkdirSync(join(home, '.local', 'bin'), { recursive: true })
    st = (await setupState(se)).cli
    expect(st.target).toBe(join(home, '.local', 'bin'))
    await installCli(se)
    const link = join(home, '.local', 'bin', 'springsense')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readlinkSync(link)).toBe(shim)
    expect((await setupState(se)).cli.installed).toBe(link)
    await installCli(se)
    await uninstallCli(se)
    expect(existsSync(link)).toBe(false)
    expect((await setupState(se)).cli.installed).toBeNull()
  })

  it('不在 PATH 里的文件夹不用；那里已经有别的 springsense 时不覆盖', async () => {
    mkdirSync(join(home, 'bin'), { recursive: true })
    await expect(installCli(se)).rejects.toThrow(/PATH 里没有能直接放命令的文件夹/)
    mkdirSync(join(home, '.local', 'bin'), { recursive: true })
    writeFileSync(join(home, '.local', 'bin', 'springsense'), 'someone else')
    await expect(installCli(se)).rejects.toThrow(/已经有一个别的 springsense，没有覆盖它/)
    expect(read(join(home, '.local', 'bin', 'springsense'))).toBe('someone else')
    symlinkSync('/somewhere/else', join(home, 'bin', 'springsense'))
    await uninstallCli(se)
    expect(lstatSync(join(home, 'bin', 'springsense')).isSymbolicLink()).toBe(true)
    expect(read(join(home, '.local', 'bin', 'springsense'))).toBe('someone else')
  })

  it('PATH 里只有 /usr/local/bin 又写不进去：给「用管理员权限安装」；AppleScript 里的路径转义好', async () => {
    se.loginPath = async () => '/usr/local/bin:/usr/bin'
    const st = (await setupState(se)).cli
    if (st.target === null) expect(st.adminDir).toBe('/usr/local/bin')
    const script = adminScript(`ln -sfh '/a "b"/c\\d' /usr/local/bin/springsense`, '要放一个 "springsense" 命令')
    expect(script).toBe(`do shell script "ln -sfh '/a \\"b\\"/c\\\\d' /usr/local/bin/springsense" with administrator privileges with prompt "要放一个 \\"springsense\\" 命令"`)
  })

  it('登录 shell 的 PATH：SPRINGSENSE_AGENT_LOGIN_PATH 时直接用它；否则跑一次 $SHELL -ilc 取 PATH，记住', async () => {
    expect(await loginPathOf({ SPRINGSENSE_AGENT_LOGIN_PATH: '/x:/y' }, 'darwin', home)()).toBe('/x:/y')
    const calls: string[][] = []
    const get = loginPathOf({ SHELL: '/bin/zsh', PATH: '/usr/bin' }, 'darwin', home, async (cmd, args) => {
      calls.push([cmd, ...args])
      return { code: 0, stdout: 'motd noise\n__SS_PATH__/opt/homebrew/bin:/usr/bin__SS_END__\n', stderr: '' }
    })
    expect(await get()).toBe('/opt/homebrew/bin:/usr/bin')
    expect(await get()).toBe('/opt/homebrew/bin:/usr/bin')
    expect(calls).toHaveLength(1)
    expect(calls[0].slice(0, 2)).toEqual(['/bin/zsh', '-ilc'])
    // shell 没回来（超时）：用应用自己的 PATH
    expect(await loginPathOf({ SHELL: '/bin/zsh', PATH: '/usr/bin' }, 'darwin', home, async () => ({ code: null, stdout: '', stderr: '' }))()).toBe('/usr/bin')
  })
})

describe('Cursor：~/.cursor/mcp.json', () => {
  it('没有文件：新建（只有自己能读写）；有别的服务器：留着、按原来的缩进、先备份；拿掉只拿自己的', () => {
    expect(cursorStatus(home, shim)).toEqual({ status: 'missing', detail: '~/.cursor/mcp.json' })
    addCursor(home, shim)
    expect(JSON.parse(read(cursorFile(home)))).toEqual({ mcpServers: { springsense: { type: 'stdio', command: shim, args: ['mcp'] } } })
    expect(lstatSync(cursorFile(home)).mode & 0o777).toBe(0o600)
    expect(cursorStatus(home, shim).status).toBe('added')

    const other = { theme: 'dark', mcpServers: { github: { command: 'npx', args: ['-y', 'gh-mcp'], env: { TOKEN: 'x' } } } }
    writeFileSync(cursorFile(home), JSON.stringify(other, null, 4))
    addCursor(home, shim)
    const text = read(cursorFile(home))
    expect(text).toContain('\n    "theme"')
    expect(JSON.parse(text)).toEqual({ theme: 'dark', mcpServers: { github: other.mcpServers.github, springsense: { type: 'stdio', command: shim, args: ['mcp'] } } })
    expect(JSON.parse(read(cursorFile(home) + '.springsense-backup'))).toEqual(other)
    removeCursor(home)
    expect(JSON.parse(read(cursorFile(home)))).toEqual(other)
    expect(cursorStatus(home, shim).status).toBe('missing')
  })

  it('指向别处的：需要更新；写坏了的（不是 JSON、mcpServers 不是对象）：不动、说明原因', () => {
    mkdirSync(join(home, '.cursor'))
    writeFileSync(cursorFile(home), JSON.stringify({ mcpServers: { springsense: { command: '/old/springsense', args: ['mcp'] } } }))
    expect(cursorStatus(home, shim).status).toBe('outdated')
    const broken = '{ "mcpServers": { // comment\n }'
    writeFileSync(cursorFile(home), broken)
    expect(cursorStatus(home, shim)).toEqual({ status: 'error', detail: expect.stringContaining('不是有效的 JSON') })
    expect(() => addCursor(home, shim)).toThrow(/不是有效的 JSON，没有改它/)
    expect(read(cursorFile(home))).toBe(broken)
    writeFileSync(cursorFile(home), '{"mcpServers": []}')
    expect(() => addCursor(home, shim)).toThrow(/mcpServers 应该是一个对象/)
    expect(existsSync(cursorFile(home) + '.springsense-backup')).toBe(false)
  })

  it('mcp.json 是指到 dotfiles 里的符号链接：改的是它指着的文件，链接还是链接', () => {
    const dotfiles = join(root, 'dotfiles', 'cursor')
    mkdirSync(dotfiles, { recursive: true })
    const real = join(dotfiles, 'mcp.json')
    writeFileSync(real, JSON.stringify({ mcpServers: { other: { command: 'x' } } }))
    chmodSync(real, 0o640)
    mkdirSync(join(home, '.cursor'))
    symlinkSync(real, cursorFile(home))
    addCursor(home, shim)
    expect(lstatSync(cursorFile(home)).isSymbolicLink()).toBe(true)
    expect(JSON.parse(read(real)).mcpServers).toEqual({ other: { command: 'x' }, springsense: { type: 'stdio', command: shim, args: ['mcp'] } })
    expect(lstatSync(real).mode & 0o777).toBe(0o640)
    expect(cursorStatus(home, shim).status).toBe('added')
    removeCursor(home)
    expect(lstatSync(cursorFile(home)).isSymbolicLink()).toBe(true)
    expect(JSON.parse(read(real))).toEqual({ mcpServers: { other: { command: 'x' } } })
    // 备份放在链接旁边（不往 dotfiles 仓库里放东西）
    expect(existsSync(cursorFile(home) + '.springsense-backup')).toBe(true)
    expect(existsSync(real + '.springsense-backup')).toBe(false)
  })
})

describe('Codex：~/.codex/config.toml', () => {
  const existing = `# 我的 Codex 设置
model = "gpt-5"   # 行尾注释

[mcp_servers.github]
command = "npx"
args = ["-y", "gh-mcp"]

[mcp_servers.github.env]
TOKEN = "abc"

[profiles.fast]
note = """
[mcp_servers.springsense]
不是表头，是多行字符串里的字
"""
`

  it('没有文件：新建，只有这一段；超时设成 600 秒', () => {
    expect(codexStatus(home, shim)).toEqual({ status: 'missing', detail: '~/.codex/config.toml' })
    addCodex(home, shim)
    expect(parse(read(codexFile(home)))).toEqual({ mcp_servers: { springsense: { command: shim, args: ['mcp'], tool_timeout_sec: 600 } } })
    expect(codexStatus(home, shim).status).toBe('added')
  })

  it('已有的设置：原来的文字一个字不动、末尾加上自己那一段；再加一次换掉旧的；拿掉后和原来一模一样', () => {
    mkdirSync(join(home, '.codex'))
    writeFileSync(codexFile(home), existing)
    addCodex(home, shim)
    const text = read(codexFile(home))
    expect(text.startsWith(existing.trimEnd())).toBe(true)
    const t = parse(text) as { mcp_servers: Record<string, unknown>; profiles: { fast: { note: string } } }
    expect(t.mcp_servers.github).toEqual({ command: 'npx', args: ['-y', 'gh-mcp'], env: { TOKEN: 'abc' } })
    expect(t.mcp_servers.springsense).toEqual({ command: shim, args: ['mcp'], tool_timeout_sec: 600 })
    expect(t.profiles.fast.note).toContain('[mcp_servers.springsense]')
    expect(read(codexFile(home) + '.springsense-backup')).toBe(existing)
    // 指向旧的位置：需要更新；再加一次换掉
    writeFileSync(codexFile(home), text.replace(JSON.stringify(shim), '"/old/springsense"'))
    expect(codexStatus(home, shim).status).toBe('outdated')
    addCodex(home, shim)
    expect(read(codexFile(home))).toBe(text)
    removeCodex(home, shim)
    expect(read(codexFile(home))).toBe(existing)
    expect(codexStatus(home, shim).status).toBe('missing')
  })

  it('拿掉时只拿掉自己那几行：后面学生自己加的注释、空行、别的服务器一个字不动', () => {
    mkdirSync(join(home, '.codex'))
    writeFileSync(codexFile(home), existing)
    addCodex(home, shim)
    const withOurs = read(codexFile(home))
    const after = `${withOurs}\n# Context7 文档服务器\n\n[mcp_servers.context7]\ncommand = "npx"\n`
    writeFileSync(codexFile(home), after)
    removeCodex(home, shim)
    expect(read(codexFile(home))).toBe(`${existing}\n# Context7 文档服务器\n\n[mcp_servers.context7]\ncommand = "npx"\n`)
    expect(codexStatus(home, shim).status).toBe('missing')
    // 再添加：加在末尾，前面的原样
    addCodex(home, shim)
    expect(read(codexFile(home)).startsWith(`${existing}\n# Context7 文档服务器\n\n[mcp_servers.context7]\ncommand = "npx"\n\n# SpringSense Homework`)).toBe(true)
    // 自己的表后面空了一行又写了这张表的键（不是应用写的样子）：不改，说明原因
    const odd = `${read(codexFile(home))}\n`.replace('tool_timeout_sec = 600\n', 'tool_timeout_sec = 600\n\nenabled = true\n')
    writeFileSync(codexFile(home), odd)
    expect(() => removeCodex(home, shim)).toThrow(/没能安全地修改/)
    expect(read(codexFile(home))).toBe(odd)
  })

  it('config.toml 是符号链接：改的是它指着的文件，链接留着', () => {
    const real = join(root, 'dotfiles', 'config.toml')
    mkdirSync(join(root, 'dotfiles'), { recursive: true })
    writeFileSync(real, existing)
    mkdirSync(join(home, '.codex'))
    symlinkSync(real, codexFile(home))
    addCodex(home, shim)
    expect(lstatSync(codexFile(home)).isSymbolicLink()).toBe(true)
    expect(read(real)).toContain('[mcp_servers.springsense]')
    removeCodex(home, shim)
    expect(lstatSync(codexFile(home)).isSymbolicLink()).toBe(true)
    expect(read(real)).toBe(existing)
  })

  it('写坏了的 TOML、springsense 写成一行的 / 写在 mcp_servers 里的：不动，说明原因', () => {
    mkdirSync(join(home, '.codex'))
    writeFileSync(codexFile(home), 'model = "x\n')
    expect(codexStatus(home, shim)).toEqual({ status: 'error', detail: expect.stringMatching(/格式错误（第 1 行）/) })
    expect(() => addCodex(home, shim)).toThrow(/格式错误.*没有改它/)
    const inline = 'mcp_servers = { github = { command = "npx" } }\n'
    writeFileSync(codexFile(home), inline)
    expect(() => addCodex(home, shim)).toThrow(/没能安全地修改/)
    expect(read(codexFile(home))).toBe(inline)
    const dotted = '[mcp_servers]\nspringsense.command = "/old"\nspringsense.args = ["mcp"]\n'
    writeFileSync(codexFile(home), dotted)
    expect(() => addCodex(home, shim)).toThrow(/不是用 \[mcp_servers.springsense\] 这样写的/)
    expect(() => removeCodex(home, shim)).toThrow(/没能安全地修改/)
    expect(read(codexFile(home))).toBe(dotted)
  })
})

describe('Claude Code：用它的命令行', () => {
  /** 假的 claude：记下参数，按 add / remove 改假 HOME 里的 ~/.claude.json */
  function fakeClaude(opts: { exists?: boolean } = {}): string {
    const bin = join(root, 'fake-claude')
    writeFileSync(
      bin,
      `#!/bin/sh
echo "$@" >> "$HOME/claude-args.log"
if [ "$2" = add ]; then
  ${opts.exists ? 'if [ ! -f "$HOME/added-once" ]; then touch "$HOME/added-once"; echo "MCP server springsense already exists in user config" >&2; exit 1; fi' : ''}
  printf '{"mcpServers":{"springsense":{"type":"stdio","command":"%s","args":["mcp"]}}}' "$7" > "$HOME/.claude.json"
fi
if [ "$2" = remove ]; then printf '{"mcpServers":{}}' > "$HOME/.claude.json"; fi
`
    )
    chmodSync(bin, 0o755)
    return bin
  }

  it('找到 claude：claude mcp add --scope user springsense -- <命令> mcp（HOME 是这里的）；状态从 ~/.claude.json 读', async () => {
    se.env = { SPRINGSENSE_AGENT_CLAUDE: fakeClaude() }
    expect((await setupState(se)).tools.claude.status).toBe('missing')
    await addClaude(se)
    expect(read(join(home, 'claude-args.log')).trim()).toBe(`mcp add --scope user springsense -- ${shim} mcp`)
    const st = await setupState(se)
    expect(st.claudeCli).toBe(se.env.SPRINGSENSE_AGENT_CLAUDE)
    expect(st.tools.claude).toEqual({ status: 'added', detail: '~/.claude.json' })
  })

  it('已经添加过（指向别处）：先拿掉再添加', async () => {
    se.env = { SPRINGSENSE_AGENT_CLAUDE: fakeClaude({ exists: true }) }
    await addClaude(se)
    expect(read(join(home, 'claude-args.log')).trim().split('\n').map((l) => l.split(' ').slice(0, 2).join(' '))).toEqual(['mcp add', 'mcp remove', 'mcp add'])
  })

  it('没找到 claude：报错（界面上给要在终端里运行的命令）', async () => {
    await expect(addClaude(se)).rejects.toThrow(/没找到 Claude Code 的命令行/)
    const st = await setupState(se)
    expect(st.claudeCli).toBeNull()
    expect(st.claudeCommand).toBe(`claude mcp add --scope user springsense -- '${shim}' mcp`)
    expect(st.claudeRemoveCommand).toBe('claude mcp remove --scope user springsense')
    expect(claudeRemoveCommand).toBe(st.claudeRemoveCommand)
    expect(JSON.parse(st.mcpJson)).toEqual({ mcpServers: { springsense: { command: shim, args: ['mcp'] } } })
    expect(mcpJson(shim)).toBe(st.mcpJson)
    expect(claudeCommand("/a'b")).toBe(`claude mcp add --scope user springsense -- '/a'\\''b' mcp`)
  })
})
