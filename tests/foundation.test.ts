import { afterEach, describe, expect, it } from 'vitest'
import { buildRepoUrl, parseRepoUrl } from '@shared/githubUrl'
import { fromFileUrl, toFileUrl } from '@shared/fileUrl'
import { buildAuthEnv } from '../src/main/core/gitRunner'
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
    expect(env.GIT_SSH_COMMAND).toContain('-i "/Users/a b/key"')
    expect(env.GIT_SSH_COMMAND).toContain('BatchMode=yes')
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
