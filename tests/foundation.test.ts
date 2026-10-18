import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildRepoUrl, parseRepoUrl } from '@shared/githubUrl'
import { fromFileUrl, toFileUrl } from '@shared/fileUrl'
import { GitError } from '../src/main/core/errors'
import { buildAuthEnv, createGitRunner, GITHUB_HOST_KEYS, type GitRunnerConfig } from '../src/main/core/gitRunner'
import { countCommits, isAncestor, revParse, statusEntries } from '../src/main/core/repo'
import { cloneFixtureCourse, createCourseFixture, makeTempDir, removeDir, testContext, writeLocal } from './helpers/fixtures'

describe('parseRepoUrl', () => {
  it.each([
    ['https://github.com/Kevinnb66699/2026-PHY1.git', 'https', 'Kevinnb66699', '2026-PHY1'],
    ['https://github.com/Kevinnb66699/2026-PHY1', 'https', 'Kevinnb66699', '2026-PHY1'],
    ['https://github.com/Kevinnb66699/2026-PHY1/tree/main/assignment-01', 'https', 'Kevinnb66699', '2026-PHY1'],
    ['  git@github.com:Kevinnb66699/2026-PHY1.git ', 'ssh', 'Kevinnb66699', '2026-PHY1'],
    ['git@github.com:Kevinnb66699/2026-PHY1', 'ssh', 'Kevinnb66699', '2026-PHY1'],
    ['ssh://git@github.com/Kevinnb66699/2026-PHY1.git', 'ssh', 'Kevinnb66699', '2026-PHY1']
  ])('%s', (url, protocol, owner, repo) => {
    expect(parseRepoUrl(url)).toEqual({ protocol, host: 'github.com', owner, repo })
  })

  it.each(['', 'github.com', 'https://github.com/onlyowner', 'not a url', '/local/path/repo.git'])('rejects %s', (url) => {
    expect(parseRepoUrl(url)).toBeNull()
  })

  it('builds urls in both protocols', () => {
    const p = { host: 'github.com', owner: 'SpringSense-Innovation-Institute', repo: '2026-PHY1' }
    expect(buildRepoUrl(p, 'https')).toBe('https://github.com/SpringSense-Innovation-Institute/2026-PHY1.git')
    expect(buildRepoUrl(p, 'ssh')).toBe('git@github.com:SpringSense-Innovation-Institute/2026-PHY1.git')
  })
})

describe('fileUrl', () => {
  it('round-trips chinese and spaces', () => {
    const url = toFileUrl('Kevin__2026-PHY1', 'assignment-02/assets/2.1.（2）求导图 a.jpg')
    expect(fromFileUrl(url)).toEqual({ courseId: 'Kevin__2026-PHY1', path: 'assignment-02/assets/2.1.（2）求导图 a.jpg' })
  })
})

describe('buildAuthEnv', () => {
  it('injects token via env config, never argv', () => {
    const env = buildAuthEnv({ token: 'gho_secret', sshKeyPath: '/Users/a b/key', knownHostsPath: '/x/known_hosts' })
    expect(env.GIT_CONFIG_COUNT).toBe('2')
    expect(env.GIT_CONFIG_VALUE_1).toBe('AUTHORIZATION: basic ' + Buffer.from('x-access-token:gho_secret').toString('base64'))
    expect(env.GIT_SSH_COMMAND).toContain(`'-i' '/Users/a b/key'`)
    expect(env.GIT_SSH_COMMAND).toContain(`'BatchMode=yes'`)
    // ssh 自己也会按空白切分 UserKnownHostsFile 的值，路径要在值里加双引号；应用的文件在前，用户的在后
    expect(env.GIT_SSH_COMMAND).toContain(`'UserKnownHostsFile="/x/known_hosts" "~/.ssh/known_hosts"'`)
  })
})

const posixOnly = process.platform !== 'win32'

/**
 * 写入桩脚本并先空跑一次（--warm-up 直接退出）：macOS 首次执行新文件要排队等 XProtect 扫描，
 * 整套测试并行时可达数秒，会被 runner 当成"没有输出"而按无响应超时杀掉；扫过一次后再执行只要几毫秒
 */
function writeScript(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n[ "$1" = --warm-up ] && exit 0\n${body}\n`)
  chmodSync(path, 0o755)
  execFileSync(path, ['--warm-up'])
}

describe.runIf(posixOnly)('git runner network handling (stubs, no network)', () => {
  let root = ''
  afterEach(() => removeDir(root))

  function runner(over: Partial<GitRunnerConfig> & { keyPath?: string; knownHostsPath?: string } = {}): ReturnType<typeof createGitRunner> {
    return createGitRunner({
      getSource: () => ({ source: 'bundled', systemPath: null }),
      getAuth: () => ({ token: null, sshKeyPath: over.keyPath ?? null, knownHostsPath: over.knownHostsPath ?? join(root, 'kh', 'known_hosts') }),
      ...over
    })
  }

  it('GIT_SSH_COMMAND passes paths with spaces, quotes and $(...) to ssh literally, and seeds known_hosts first', async () => {
    root = makeTempDir('runner-')
    const work = join(root, 'work')
    mkdirSync(work)
    const argsFile = join(root, 'ssh-args.txt')
    const bin = join(root, 'bin')
    writeScript(join(bin, 'ssh'), `printf '%s\\n' "$@" > '${argsFile}'\necho 'fatal: stub ssh' >&2\nexit 1`)
    const knownHostsPath = join(root, "kh $(touch PWNED) it's", 'known_hosts')
    const keyPath = join(root, "key `touch PWNED2` 'q'", 'id key')

    const r = await runner({ keyPath, knownHostsPath }).run(['ls-remote', 'git@github.com:owner/repo.git'], {
      cwd: work,
      network: true,
      env: { PATH: `${bin}${delimiter}${process.env.PATH}` }
    })
    expect(r.exitCode).not.toBe(0)
    const args = readFileSync(argsFile, 'utf8').trim().split('\n')
    expect(args).toContain(`UserKnownHostsFile="${knownHostsPath}" "~/.ssh/known_hosts"`)
    expect(args[args.indexOf('-i') + 1]).toBe(keyPath)
    expect(args).toEqual(expect.arrayContaining(['BatchMode=yes', 'StrictHostKeyChecking=accept-new', 'ConnectTimeout=20', 'ServerAliveInterval=15', 'ServerAliveCountMax=4']))
    expect(args.some((a) => a.includes('git@github.com'))).toBe(true)
    expect(existsSync(join(work, 'PWNED'))).toBe(false)
    expect(existsSync(join(work, 'PWNED2'))).toBe(false)
    // 应用 known_hosts 在 ssh 启动前已写入 GitHub 官方公钥；已有内容保留，缺的才补
    expect(readFileSync(knownHostsPath, 'utf8')).toBe(GITHUB_HOST_KEYS.join('\n') + '\n')
    writeFileSync(knownHostsPath, `example.com ssh-ed25519 AAAAother\n${GITHUB_HOST_KEYS[0]}`)
    await runner({ knownHostsPath }).run(['ls-remote', 'git@github.com:owner/repo.git'], { cwd: work, network: true, env: { PATH: `${bin}${delimiter}${process.env.PATH}` } })
    expect(readFileSync(knownHostsPath, 'utf8')).toBe(`example.com ssh-ed25519 AAAAother\n${GITHUB_HOST_KEYS.join('\n')}\n`)
  })

  it('bundled git: a network command with no output is killed after the idle timeout and reported as 网络超时', async () => {
    root = makeTempDir('runner-')
    const bin = join(root, 'bin')
    writeScript(join(bin, 'ssh'), 'exec sleep 30')
    const git = runner({ networkIdleTimeoutMs: 800 })
    const opts = { cwd: root, network: true, env: { PATH: `${bin}${delimiter}${process.env.PATH}` } }
    const started = Date.now()
    const r = await git.run(['ls-remote', 'git@github.com:owner/repo.git'], opts)
    expect(Date.now() - started).toBeLessThan(5000)
    expect(r.exitCode).toBe(128)
    expect(r.stderr).toContain('timed out')
    const err = await git.runOk(['ls-remote', 'git@github.com:owner/repo.git'], opts).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GitError)
    expect((err as GitError).message).toMatch(/^网络超时/)
  })

  it('bundled git: a slow transfer that keeps printing is not killed, however long it runs in total', async () => {
    root = makeTempDir('runner-')
    const bin = join(root, 'bin')
    // 7 秒内每 0.5 秒输出一行（总时长远超 3 秒的无响应超时），然后以 git 的方式失败
    writeScript(join(bin, 'ssh'), `i=0\nwhile [ $i -lt 14 ]; do echo "progress $i" >&2; sleep 0.5; i=$((i+1)); done\nexit 1`)
    const started = Date.now()
    const r = await runner({ networkIdleTimeoutMs: 3000 }).run(['ls-remote', 'git@github.com:owner/repo.git'], {
      cwd: root,
      network: true,
      env: { PATH: `${bin}${delimiter}${process.env.PATH}` }
    })
    expect(Date.now() - started).toBeGreaterThan(6500)
    expect(r.stderr).toContain('progress 13')
    expect(r.stderr).not.toContain('timed out')
  })

  it('system git: network commands get low-speed limits, --progress and the idle timeout; local commands do not', async () => {
    root = makeTempDir('runner-')
    const argsFile = join(root, 'git-args.txt')
    const fakeGit = join(root, 'bin', 'git')
    writeScript(fakeGit, `printf '%s\\n' "$@" > '${argsFile}'\n[ "$FAKE_HANG" = 1 ] && exec sleep 30\nexit 0`)
    const system = { getSource: () => ({ source: 'system' as const, systemPath: fakeGit }) }
    const git = runner(system)
    const argsAfter = (sub: string): string[] => {
      const args = readFileSync(argsFile, 'utf8').trim().split('\n')
      return args.slice(args.indexOf(sub))
    }

    await git.run(['status'], { cwd: root })
    expect(readFileSync(argsFile, 'utf8')).not.toContain('http.lowSpeedLimit')
    await git.run(['fetch', 'origin'], { cwd: root, network: true })
    const args = readFileSync(argsFile, 'utf8').trim().split('\n')
    expect(args.slice(args.indexOf('http.lowSpeedLimit=1000') - 1, args.indexOf('fetch'))).toEqual(['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60'])
    // 有进度输出才能区分"慢"和"卡住"
    expect(argsAfter('fetch')).toEqual(['fetch', '--progress', 'origin'])
    await git.run(['push', 'origin', 'HEAD:refs/heads/main'], { cwd: root, network: true })
    expect(argsAfter('push')).toEqual(['push', '--progress', 'origin', 'HEAD:refs/heads/main'])
    await git.run(['clone', '--progress', 'url', 'dest'], { cwd: root, network: true })
    expect(argsAfter('clone')).toEqual(['clone', '--progress', 'url', 'dest'])
    await git.run(['ls-remote', 'url'], { cwd: root, network: true })
    expect(argsAfter('ls-remote')).toEqual(['ls-remote', 'url'])
    await git.run(['fetch', 'origin'], { cwd: root })
    expect(argsAfter('fetch')).toEqual(['fetch', 'origin'])

    const started = Date.now()
    const err = await runner({ ...system, networkIdleTimeoutMs: 800 })
      .runOk(['push', 'origin'], { cwd: root, network: true, env: { FAKE_HANG: '1' } })
      .catch((e: unknown) => e)
    expect(Date.now() - started).toBeLessThan(5000)
    expect((err as GitError).message).toMatch(/^网络超时/)
  })

  it('after an idle kill the runner waits for git to finish exiting before returning', async () => {
    root = makeTempDir('runner-')
    const mark = join(root, 'exited')
    const fakeGit = join(root, 'bin', 'git')
    // 收到 SIGTERM 后还要清理 0.5 秒（像 git clone 删除半成品目录）才退出；装好 trap 后才输出 ready
    writeScript(fakeGit, [`trap 'kill $pid; sleep 0.5; echo done > "${mark}"; exit 1' TERM`, 'sleep 30 </dev/null >/dev/null 2>&1 &', 'pid=$!', 'echo ready >&2', 'wait'].join('\n'))
    // 无响应超时要比 sh 启动并装好 trap 的时间长，否则 trap 还没装上就被杀
    const git = runner({ getSource: () => ({ source: 'system', systemPath: fakeGit }), networkIdleTimeoutMs: 5000 })
    const r = await git.run(['clone', 'url', 'dest'], { cwd: root, network: true })
    expect(r.exitCode).toBe(128)
    expect(r.stderr).toContain('ready')
    expect(r.stderr).toContain('timed out')
    expect(existsSync(mark)).toBe(true)
  })
})

describe('repo helpers on a fixture', () => {
  let root = ''
  afterEach(() => removeDir(root))

  it('status, ancestry and counts', async () => {
    root = makeTempDir()
    const fx = await createCourseFixture(root)
    const ctx = testContext(root)
    const course = await cloneFixtureCourse(ctx, fx)
    writeLocal(course, { 'assignment-01/我的 答案.md': 'hi', 'assignment-02/README.md': 'changed' })
    const st = await statusEntries(ctx, course.localPath)
    expect(st.map((e) => [e.path, e.status]).sort()).toEqual([
      ['assignment-01/我的 答案.md', 'untracked'],
      ['assignment-02/README.md', 'modified']
    ])
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3' }, 'Publish assignment 03')
    await ctx.git.runOk(['fetch', 'upstream'], { cwd: course.localPath, network: true })
    expect(await countCommits(ctx, course.localPath, 'HEAD..upstream/main')).toBe(1)
    expect(await isAncestor(ctx, course.localPath, 'HEAD', 'upstream/main')).toBe(true)
    expect(await revParse(ctx, course.localPath, 'nope')).toBeNull()
  })
})
