// 课程的本地存放位置：复用电脑上已有的仓库、下载到自己选的文件夹、改已有课程的位置、默认存放目录
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSettingsApi } from '../src/main/api/settings'
import { ConfigStore } from '../src/main/core/config'
import { reposRoot } from '../src/main/core/context'
import { explainGitError } from '../src/main/core/errors'
import { getConflictState } from '../src/main/core/conflicts'
import { addCourse, getCourseStatus, inspectFolder, relocateCourse, removeCourse, scanFolders, updateCourse, updateCourseState } from '../src/main/core/courses'
import { scanCourse } from '../src/main/core/assignments'
import { push, submit } from '../src/main/core/submit'
import { syncCourse } from '../src/main/core/sync'
import type { FolderScanItem } from '../src/shared/types'
import { createCourseFixture, git, makeTempDir, removeDir, testContext, type CourseFixture, type TestContext } from './helpers/fixtures'

const ORIGIN = 'https://github.com/student/origin'
const UPSTREAM = 'https://github.com/teacher/upstream'
/** 用户自己 clone 时用的 SSH 地址（应用不能改掉它） */
const ORIGIN_SSH = 'git@github.com:student/origin.git'

let root = ''
let fx: CourseFixture
let ctx: TestContext
let restore: () => void

/** github.com 上的 student/、teacher/ 仓库（https 和 ssh 两种写法）都指向夹具里的本地裸库，不访问网络 */
function redirectGithub(): () => void {
  const file = join(root, 'gitconfig')
  const base = join(fx.root, 'remote') + '/'
  writeFileSync(
    file,
    `[url "${base}"]\n\tinsteadOf = https://github.com/student/\n\tinsteadOf = https://github.com/teacher/\n\tinsteadOf = git@github.com:student/\n\tinsteadOf = git@github.com:teacher/\n` +
      `[url "${join(root, 'other')}/"]\n\tinsteadOf = https://github.com/someone/\n`
  )
  const prev = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = file
  return () => {
    if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = prev
  }
}

/** 用户自己在终端里 clone 的作业库（origin 用 SSH 地址），返回仓库路径 */
async function myClone(parent: string, opts: { upstream?: string } = {}): Promise<string> {
  mkdirSync(parent, { recursive: true })
  const dir = join(parent, 'origin')
  await git(parent, ['clone', ORIGIN, dir])
  await git(dir, ['remote', 'set-url', 'origin', ORIGIN_SSH])
  if (opts.upstream) await git(dir, ['remote', 'add', 'upstream', opts.upstream])
  return dir
}

const gitOut = async (cwd: string, args: string[]): Promise<string> => (await git(cwd, args)).trim()

beforeEach(async () => {
  root = makeTempDir('local-folder-')
  fx = await createCourseFixture(root)
  restore = redirectGithub()
  ctx = testContext(root)
})
afterEach(() => {
  restore()
  removeDir(root)
})

describe('choosing a folder', () => {
  it('the repo folder itself, or the folder that contains it, is reused as it is', async () => {
    const dir = await myClone(join(root, 'mine'))
    writeFileSync(join(dir, 'draft.md'), '还没交\n')
    const plan = await inspectFolder(ctx, { originUrl: ORIGIN }, dir)
    expect(plan).toEqual({ localPath: dir, mode: 'reuse', branch: 'main', dirtyFiles: 1, upstreamUrl: null, originUrl: ORIGIN_SSH })
    expect((await inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'mine'))).localPath).toBe(dir)
  })

  it('any other folder: the course is downloaded into a subfolder named after the repo', async () => {
    mkdirSync(join(root, 'courses'))
    writeFileSync(join(root, 'courses', 'notes.txt'), '别的东西\n')
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'courses'))).toMatchObject({ localPath: join(root, 'courses', 'origin'), mode: 'clone' })
    mkdirSync(join(root, 'courses', 'origin'))
    expect((await inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'courses'))).mode).toBe('clone')
  })

  it('refuses folders that are not this course, are busy, or overlap another course', async () => {
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, 'relative/path')).rejects.toThrow('请选择一个文件夹')
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'nope'))).rejects.toThrow('找不到这个文件夹')
    // 子文件夹已存在、不是仓库
    mkdirSync(join(root, 'taken', 'origin'), { recursive: true })
    writeFileSync(join(root, 'taken', 'origin', 'x.txt'), 'x')
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'taken'))).rejects.toThrow('已经存在，而且不是 student/origin 的仓库')
    // 别的仓库
    const other = join(root, 'other-repo')
    mkdirSync(other)
    await git(other, ['init', '-b', 'main'])
    await git(other, ['remote', 'add', 'origin', 'https://github.com/someone/else.git'])
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, other)).rejects.toThrow('另一个仓库')
    // 正在合并
    const dir = await myClone(join(root, 'mine'))
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), (await gitOut(dir, ['rev-parse', 'HEAD'])) + '\n')
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, dir)).rejects.toThrow('正在合并')
    rmSync(join(dir, '.git', 'MERGE_HEAD'))
    // 分离的 HEAD
    await git(dir, ['checkout', '--detach'])
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, dir)).rejects.toThrow('分离的 HEAD')
    await git(dir, ['checkout', 'main'])
    // 和已有课程重叠
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    await expect(inspectFolder(ctx, { originUrl: 'https://github.com/student/upstream' }, course.localPath)).rejects.toThrow('另一个仓库')
    await expect(inspectFolder(ctx, { originUrl: 'https://github.com/student/upstream' }, join(course.localPath, 'assignment-01'))).rejects.toThrow('重叠')
  })

  it('「笔记」页的文件夹在要用的仓库里面：不加（不然笔记会和作业一起提交），换走了就能加', async () => {
    const dir = await myClone(join(root, 'mine'))
    mkdirSync(join(dir, 'assignment-01', '笔记'), { recursive: true })
    ctx.config.update((c) => void (c.notesFolder = join(dir, 'assignment-01', '笔记')))
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, dir)).rejects.toThrow('笔记会和作业一起提交')
    ctx.config.update((c) => void delete c.notesFolder)
    expect((await inspectFolder(ctx, { originUrl: ORIGIN }, dir)).mode).toBe('reuse')
  })

  it('the download location shown can be passed back as it is (界面把显示的位置原样传给添加)', async () => {
    const parent = join(root, 'courses')
    mkdirSync(parent)
    const plan = await inspectFolder(ctx, { originUrl: ORIGIN }, parent)
    expect(plan).toMatchObject({ localPath: join(parent, 'origin'), mode: 'clone' })
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, plan.localPath)).toEqual(plan)
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: plan.localPath })
    expect(course.localPath).toBe(join(parent, 'origin'))
    expect(existsSync(join(parent, 'origin', 'origin'))).toBe(false)
    await removeCourse(ctx, course.id, { deleteLocal: true })

    // 自己先建好的、以仓库名命名的空文件夹：就下载到它里面
    mkdirSync(join(parent, 'origin'))
    const again = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: join(parent, 'origin') })
    expect(again.localPath).toBe(join(parent, 'origin'))
    expect(existsSync(join(parent, 'origin', '.git'))).toBe(true)
    // 名字不是仓库名的、不存在的文件夹不行
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, join(parent, 'other'))).rejects.toThrow('找不到这个文件夹')
  })

  it('a folder inside your clone means the clone; SSH host aliases are the same repo', async () => {
    const dir = await myClone(join(root, 'mine'))
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, join(dir, 'assignment-01'))).toMatchObject({ localPath: dir, mode: 'reuse' })
    await git(dir, ['remote', 'set-url', 'origin', 'git@github-school:Student/Origin.git'])
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, dir)).toMatchObject({ localPath: dir, mode: 'reuse' })
    await git(dir, ['remote', 'set-url', 'origin', 'ssh://git@ssh.github.com:443/student/origin.git'])
    expect((await inspectFolder(ctx, { originUrl: ORIGIN }, dir)).mode).toBe('reuse')
    // .git 文件夹里面不是工作区
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, join(dir, '.git'))).rejects.toThrow('.git 文件夹')
  })

  it("an upstream written with an SSH host alias is the same course repo (it is kept, not replaced)", async () => {
    const alias = 'git@github-school:teacher/upstream.git'
    const dir = await myClone(join(root, 'mine'), { upstream: alias })
    // 改成能连上的地址（测试里别名连不上），再用别名记在仓库里
    await git(dir, ['config', 'url.' + join(fx.root, 'remote') + '/.insteadOf', 'git@github-school:teacher/'])
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    expect(course.upstreamUrl).toBe(alias)
    expect(await gitOut(dir, ['config', '--get', 'remote.upstream.url'])).toBe(alias)
  })

  it('refuses worktrees and folders inside the app data folder (as a course or as the default folder)', async () => {
    const dir = await myClone(join(root, 'mine'))
    await git(dir, ['worktree', 'add', '-b', 'side', join(root, 'side')])
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'side'))).rejects.toThrow('worktree')
    const hot = join(ctx.paths.userData, 'hot')
    mkdirSync(hot, { recursive: true })
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, hot)).rejects.toThrow('应用自己的数据文件夹')
    await expect(createSettingsApi(ctx).setReposRoot(hot)).rejects.toThrow('应用自己的数据文件夹')
  })

  it('the same owner/repo on another website (https gitee / gitlab) is not your homework repo', async () => {
    const dir = await myClone(join(root, 'mine'))
    await git(dir, ['remote', 'set-url', 'origin', 'https://gitee.com/student/origin.git'])
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, dir)).rejects.toThrow('另一个仓库')
    await git(dir, ['remote', 'set-url', 'origin', 'git@github.com-work:student/origin.git'])
    expect((await inspectFolder(ctx, { originUrl: ORIGIN }, dir)).mode).toBe('reuse')
    // GitHub Enterprise（github.学校.edu）是别的网站
    await git(dir, ['remote', 'set-url', 'origin', 'git@github.school.edu:student/origin.git'])
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, dir)).rejects.toThrow('另一个仓库')
    // 课程链接本身用的是主机别名、你仓库的 origin 是 github.com：同一个仓库
    await git(dir, ['remote', 'set-url', 'origin', ORIGIN_SSH])
    expect((await inspectFolder(ctx, { originUrl: 'git@github-school:student/origin.git' }, dir)).mode).toBe('reuse')
  })

  it('symlinks: one into your clone means the clone; one named like the repo cannot be downloaded into', async () => {
    const dir = await myClone(join(root, 'mine'))
    symlinkSync(join(dir, 'assignment-01'), join(root, 'shortcut'))
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'shortcut'))).toMatchObject({ mode: 'reuse' })
    mkdirSync(join(root, 'elsewhere'))
    mkdirSync(join(root, 'links'))
    symlinkSync(join(root, 'elsewhere'), join(root, 'links', 'origin'))
    await expect(inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'links'))).rejects.toThrow('符号链接')
  })

  it("Finder's .DS_Store does not make a folder non-empty; unreadable folders get a clear message", async () => {
    mkdirSync(join(root, 'courses', 'origin'), { recursive: true })
    writeFileSync(join(root, 'courses', 'origin', '.DS_Store'), 'x')
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, join(root, 'courses'))).toMatchObject({ localPath: join(root, 'courses', 'origin'), mode: 'clone' })
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: join(root, 'courses', 'origin') })
    expect(existsSync(join(course.localPath, '.git'))).toBe(true)
    await removeCourse(ctx, course.id, { deleteLocal: false })

    const locked = join(root, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o000)
    try {
      await expect(inspectFolder(ctx, { originUrl: ORIGIN }, locked)).rejects.toThrow('没有权限读取这个文件夹')
    } finally {
      chmodSync(locked, 0o755)
    }
    // 名字以 .. 开头的子文件夹也在课程文件夹里面
    mkdirSync(join(course.localPath, '..notes'))
    const other = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: course.localPath })
    await expect(inspectFolder(ctx, { originUrl: 'https://github.com/student/upstream' }, join(other.localPath, '..notes'))).rejects.toThrow('重叠')
    // git 拒绝在不属于当前用户的文件夹里操作时说清楚
    expect(explainGitError("fatal: detected dubious ownership in repository at '/Volumes/USB/hw'")).toContain('不属于当前用户')
  })

  it('on a case-insensitive disk, paths are compared as they are on disk', async () => {
    const dir = await myClone(join(root, 'mine'))
    // 大小写敏感的磁盘上没什么要测的
    if (!existsSync(join(root, 'MINE'))) return
    expect((await inspectFolder(ctx, { originUrl: 'https://github.com/student/Origin' }, join(root, 'mine'))).localPath).toBe(dir)
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    await expect(relocateCourse(ctx, course.id, join(root, 'MINE', 'ORIGIN'))).rejects.toThrow('已经是这个文件夹了')
  })
})

describe('adding a course with a chosen folder', () => {
  it("reuses your clone without touching its origin or identity; the course repo is added as upstream", async () => {
    const dir = await myClone(join(root, 'mine'))
    writeFileSync(join(dir, 'draft.md'), '还没交\n')
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    expect(course).toMatchObject({ localPath: dir, reused: true, protocol: 'ssh', originUrl: 'git@github.com:student/origin.git' })
    expect(await gitOut(dir, ['config', '--get', 'remote.origin.url'])).toBe(ORIGIN_SSH)
    expect(await gitOut(dir, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
    // 没写提交身份
    await expect(git(dir, ['config', '--local', '--get', 'user.name'])).rejects.toThrow()
    // 未提交的修改还在
    expect(existsSync(join(dir, 'draft.md'))).toBe(true)
    expect((await getCourseStatus(ctx, course.id)).state.kind).toBe('ok')
  })

  it("an upstream your repo already has: kept when it is the same course repo, adopted when none was given, changed only when confirmed", async () => {
    const same = await myClone(join(root, 'a'), { upstream: 'git@github.com:teacher/upstream.git' })
    const c1 = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: same })
    expect(c1.upstreamUrl).toBe('git@github.com:teacher/upstream.git')
    expect(await gitOut(same, ['config', '--get', 'remote.upstream.url'])).toBe('git@github.com:teacher/upstream.git')
    await removeCourse(ctx, c1.id, { deleteLocal: false })

    const c2 = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: null, localPath: same })
    expect(c2).toMatchObject({ upstreamUrl: 'git@github.com:teacher/upstream.git', upstreamSource: 'manual' })
    await removeCourse(ctx, c2.id, { deleteLocal: false })

    const elsewhere = await myClone(join(root, 'b'), { upstream: 'https://github.com/someone/fork.git' })
    await expect(addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: elsewhere })).rejects.toThrow('upstream 指向 https://github.com/someone/fork.git')
    expect(ctx.config.get().courses).toEqual([])
    expect(await gitOut(elsewhere, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/someone/fork.git')
    const c3 = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: elsewhere, replaceUpstream: true })
    expect(c3.upstreamUrl).toBe('https://github.com/teacher/upstream.git')
    expect(await gitOut(elsewhere, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
  })

  it('downloads into a chosen folder (temporary folder next to it, removed afterwards)', async () => {
    const parent = join(root, 'courses')
    mkdirSync(parent)
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: parent })
    expect(course).toMatchObject({ localPath: join(parent, 'origin') })
    expect(course.reused).toBeUndefined()
    expect(existsSync(join(parent, '.origin.cloning'))).toBe(false)
    expect(await gitOut(course.localPath, ['config', '--get', 'user.name'])).toBe('Test Student')
    // 应用下载的：移除时可以移到废纸篓
    await removeCourse(ctx, course.id, { deleteLocal: true })
    expect(ctx.trashed).toEqual([course.localPath])
  })

  it('removing a course that uses your own folder never deletes it', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    await removeCourse(ctx, course.id, { deleteLocal: true })
    expect(ctx.trashed).toEqual([])
    expect(existsSync(join(dir, '.git'))).toBe(true)
    expect(ctx.config.get().courses).toEqual([])
  })

  it('a reused repo with uncommitted work is not merged right after adding (the first sync tells you what it did)', async () => {
    const dir = await myClone(join(root, 'mine'))
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3（老师）\n' }, 'Publish 03')
    mkdirSync(join(dir, 'assignment-03'))
    writeFileSync(join(dir, 'assignment-03', 'README.md'), '我的答案\n')
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    expect(readFileSync(join(dir, 'assignment-03', 'README.md'), 'utf8')).toBe('我的答案\n')
    expect((await getCourseStatus(ctx, course.id)).behindUpstream).toBeGreaterThan(0)
    const r = await syncCourse(ctx, course.id)
    expect(r.notice).toContain('README（我的）.md')
  })

  it('a reused repo with only Finder’s .DS_Store files counts as clean: no dirty files in the plan, merged right after adding', async () => {
    const dir = await myClone(join(root, 'mine'))
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3（老师）\n' }, 'Publish 03')
    writeFileSync(join(dir, '.DS_Store'), 'x')
    mkdirSync(join(dir, 'assignment-01'), { recursive: true })
    writeFileSync(join(dir, 'assignment-01', '.DS_Store'), 'x')
    expect(await inspectFolder(ctx, { originUrl: ORIGIN }, dir)).toMatchObject({ mode: 'reuse', dirtyFiles: 0 })
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    expect(readFileSync(join(dir, 'assignment-03', 'README.md'), 'utf8')).toBe('# 作业 3（老师）\n')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ behindUpstream: 0, dirtyFiles: 0 })
  })

  it('a reused repo whose .DS_Store is in the way of a .DS_Store the teacher committed is not merged right after adding (a sync explains the rename)', async () => {
    const dir = await myClone(join(root, 'mine'))
    await fx.teacherCommit({ 'assignment-01/.DS_Store': 'teacher', 'assignment-03/README.md': '# 作业 3（老师）\n' }, 'Publish 03')
    writeFileSync(join(dir, 'assignment-01', '.DS_Store'), 'mine')
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    expect(existsSync(join(dir, 'assignment-03'))).toBe(false)
    expect(readFileSync(join(dir, 'assignment-01', '.DS_Store'), 'utf8')).toBe('mine')
    expect(await getCourseStatus(ctx, course.id)).toMatchObject({ behindUpstream: 1, dirtyFiles: 0 })
  })

  it('a failed download into an existing empty folder leaves it empty (a retry does not mistake the clone for yours)', async () => {
    const target = join(root, 'courses', 'origin')
    mkdirSync(target, { recursive: true })
    await expect(addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: 'https://github.com/teacher/missing', localPath: target })).rejects.toThrow('仓库不存在')
    expect(existsSync(target)).toBe(true)
    expect(existsSync(join(target, '.git'))).toBe(false)
    expect((await inspectFolder(ctx, { originUrl: ORIGIN }, target)).mode).toBe('clone')
  })

  it('a first download that never finished (the app quit) is downloaded on the next sync, even outside the app folder', async () => {
    const parent = join(root, 'courses')
    mkdirSync(parent)
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: parent })
    expect(ctx.config.get().courseState[course.id]?.pendingClone).toBeUndefined()
    // 模拟：配置写好了、下载到一半退出了应用
    rmSync(course.localPath, { recursive: true, force: true })
    updateCourseState(ctx, course.id, (s) => {
      s.pendingClone = true
    })
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'not_cloned' })
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
    expect(existsSync(join(course.localPath, '.git'))).toBe(true)
    expect(ctx.config.get().courseState[course.id]?.pendingClone).toBeUndefined()

    // 接着下载时 clone 放好了、获取课程库却失败了：也算下载完了，之后文件夹被移走就不会悄悄重新下载
    rmSync(course.localPath, { recursive: true, force: true })
    updateCourseState(ctx, course.id, (s) => {
      s.pendingClone = true
    })
    ctx.config.update((c) => {
      c.courses[0].upstreamUrl = 'https://github.com/teacher/missing'
    })
    expect((await syncCourse(ctx, course.id)).ok).toBe(false)
    expect(existsSync(join(course.localPath, '.git'))).toBe(true)
    expect(ctx.config.get().courseState[course.id]?.pendingClone).toBeUndefined()
    renameSync(course.localPath, join(root, 'moved-away'))
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'not_cloned', moved: true })
  })

  it('clearing the course repo link of your own repo keeps its upstream remote', async () => {
    const dir = await myClone(join(root, 'mine'), { upstream: 'https://github.com/teacher/upstream.git' })
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: null, localPath: dir })
    await updateCourse(ctx, course.id, { upstreamUrl: null })
    expect(await gitOut(dir, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
    expect(ctx.config.course(course.id)?.upstreamUrl).toBeNull()
    // 作业按作业库本身扫描，不再看 upstream/
    expect((await scanCourse(ctx, ctx.config.course(course.id)!)).length).toBeGreaterThan(0)
  })

  it('reused courses are stored apart in config.json, so an older app version falling back cannot see them', async () => {
    const first = await addCourse(ctx, { originUrl: 'https://github.com/student/upstream', upstreamUrl: null })
    const dir = await myClone(join(root, 'mine'))
    const mine = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    const file = join(ctx.paths.userData, 'config.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    expect(raw.courses.map((c: { id: string }) => c.id)).toEqual([first.id])
    expect(raw.reusedCourses.map((c: { id: string }) => c.id)).toEqual([mine.id])
    // 读回来时合并回原来的顺序
    expect(new ConfigStore(file).get().courses.map((c) => c.id)).toEqual([first.id, mine.id])

    // 旧版本（看不到复用的课程）重新添加同一门课又失败了：照旧版本的做法改文件（push + 删运行状态，失败后 filter + 再删）
    updateCourseState(ctx, mine.id, (s) => {
      s.stashPending = true
    })
    const old = JSON.parse(readFileSync(file, 'utf8'))
    old.courses.push({ ...mine, reused: undefined, localPath: join(ctx.paths.repos, mine.id) })
    delete old.courseState[mine.id]
    old.courses = old.courses.filter((c: { id: string }) => c.id !== mine.id)
    delete old.courseState[mine.id]
    writeFileSync(file, JSON.stringify(old))
    const reloaded = new ConfigStore(file).get()
    expect(reloaded.courses.map((c) => c.id)).toEqual([first.id, mine.id])
    expect(reloaded.courseState[mine.id]?.stashPending).toBe(true)
  })

  it('a folder that is missing and comes back: the card is fine again without another sync', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    renameSync(dir, join(root, 'away'))
    expect((await syncCourse(ctx, course.id)).ok).toBe(false)
    renameSync(join(root, 'away'), dir)
    expect((await getCourseStatus(ctx, course.id)).state.kind).toBe('ok')
  })

  it('the same repo with different letter case counts as already added', async () => {
    await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    await expect(addCourse(ctx, { originUrl: 'https://github.com/Student/Origin', upstreamUrl: UPSTREAM })).rejects.toThrow('已经添加过了')
  })

  it('a failed add puts the upstream of your repo back as it was', async () => {
    const missing = 'https://github.com/teacher/missing'
    const withFork = await myClone(join(root, 'a'), { upstream: 'https://github.com/someone/fork.git' })
    await expect(addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: missing, localPath: withFork, replaceUpstream: true })).rejects.toThrow('仓库不存在')
    expect(await gitOut(withFork, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/someone/fork.git')
    const none = await myClone(join(root, 'b'))
    await expect(addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: missing, localPath: none })).rejects.toThrow('仓库不存在')
    expect(await gitOut(none, ['remote'])).toBe('origin')
    expect(ctx.config.get().courses).toEqual([])
  })

  it('an upstream your repo has that is not a GitHub link (a local path) is used when no course repo is given', async () => {
    const dir = await myClone(join(root, 'mine'), { upstream: fx.upstreamBare })
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: null, localPath: dir })
    expect(course.upstreamUrl).toBe(fx.upstreamBare)
  })

  it("your repo's own upstream is not a guessed same-name course repo (the check never removes it)", async () => {
    const dir = await myClone(join(root, 'mine'), { upstream: 'https://github.com/teacher/upstream.git' })
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: 'https://github.com/teacher/upstream.git', upstreamFrom: 'same-name', localPath: dir })
    expect(course.upstreamSource).toBe('manual')
  })

  it('a missing folder outside the app folder is not downloaded again; the card says to choose it again', async () => {
    const parent = join(root, 'courses')
    mkdirSync(parent)
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: parent })
    rmSync(course.localPath, { recursive: true, force: true })
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'not_cloned', moved: true })
    const r = await syncCourse(ctx, course.id)
    expect(r.error).toContain('找不到这门课的文件夹')
    expect(existsSync(course.localPath)).toBe(false)
    // 应用自带位置里的照旧重新下载
    const other = await addCourse(ctx, { originUrl: 'https://github.com/student/upstream', upstreamUrl: null })
    rmSync(other.localPath, { recursive: true, force: true })
    expect((await getCourseStatus(ctx, other.id)).state).toEqual({ kind: 'not_cloned' })
    expect((await syncCourse(ctx, other.id)).ok).toBe(true)
    expect(existsSync(join(other.localPath, '.git'))).toBe(true)
  })

  it('a reused folder that disappeared is not downloaded again behind your back', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    rmSync(dir, { recursive: true, force: true })
    const r = await syncCourse(ctx, course.id)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('找不到这门课的文件夹')
    expect(existsSync(dir)).toBe(false)
  })
})

describe('moving an existing course to a folder you already have', () => {
  it('points the course at your clone; the old folder stays where it was', async () => {
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    const old = course.localPath
    const dir = await myClone(join(root, 'mine'))
    const moved = await relocateCourse(ctx, course.id, join(root, 'mine'))
    expect(moved).toMatchObject({ localPath: dir, reused: true, protocol: 'ssh', upstreamUrl: course.upstreamUrl })
    expect(existsSync(join(old, '.git'))).toBe(true)
    expect(await gitOut(dir, ['config', '--get', 'remote.upstream.url'])).toBe('https://github.com/teacher/upstream.git')
    expect(await gitOut(dir, ['config', '--get', 'remote.origin.url'])).toBe(ORIGIN_SSH)
    expect((await getCourseStatus(ctx, course.id)).state.kind).toBe('ok')

    await expect(relocateCourse(ctx, course.id, dir)).rejects.toThrow('已经是这个文件夹了')
    mkdirSync(join(root, 'empty'))
    await expect(relocateCourse(ctx, course.id, join(root, 'empty'))).rejects.toThrow('只能换成电脑上已有的')
  })

  it('refuses while the old folder has stashed changes, or when your clone is on another branch', async () => {
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    const dir = await myClone(join(root, 'mine'))
    updateCourseState(ctx, course.id, (s) => {
      s.stashPending = true
    })
    await expect(relocateCourse(ctx, course.id, dir)).rejects.toThrow('自动暂存')
    updateCourseState(ctx, course.id, (s) => {
      delete s.stashPending
    })
    await git(dir, ['checkout', '-b', 'dev'])
    await expect(relocateCourse(ctx, course.id, dir)).rejects.toThrow('dev 分支上')
    // 选文件夹时就说（按钮不会亮）
    await expect(inspectFolder(ctx, { courseId: course.id }, dir)).rejects.toThrow('dev 分支上')
    await expect(inspectFolder(ctx, { courseId: course.id }, course.localPath)).rejects.toThrow('已经是这个文件夹了')
    expect(ctx.config.course(course.id)?.localPath).toBe(course.localPath)
  })

  it('a moved folder with a pending autostash can be chosen again; the stash is still remembered', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    writeFileSync(join(dir, 'README.md'), '我的修改\n')
    await git(dir, ['stash', 'push', '-m', 'springsense-autostash'])
    updateCourseState(ctx, course.id, (s) => {
      s.stashPending = true
    })
    const moved = join(root, 'moved', 'origin')
    mkdirSync(join(root, 'moved'))
    renameSync(dir, moved)
    expect((await getCourseStatus(ctx, course.id)).state).toEqual({ kind: 'not_cloned', moved: true })
    await relocateCourse(ctx, course.id, moved)
    const st = await getCourseStatus(ctx, course.id)
    expect(st.stashPending).toBe(true)
    expect(st.course.localPath).toBe(moved)
  })

  it('a course repo branch that is still unknown (relocated offline) is filled in by the next sync', async () => {
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    ctx.config.update((c) => {
      c.courses[0].upstreamBranch = ''
    })
    await fx.teacherCommit({ 'assignment-03/README.md': '# 作业 3\n' }, 'Publish assignment 03')
    const r = await syncCourse(ctx, course.id)
    expect(r).toMatchObject({ ok: true })
    expect(r.newCommits).toBeGreaterThan(0)
    expect(ctx.config.course(course.id)?.upstreamBranch).toBe('main')
    expect(existsSync(join(course.localPath, 'assignment-03', 'README.md'))).toBe(true)
  })
})

describe('adding courses from folders you already have (scanFolders)', () => {
  /** 只在本地的仓库（扫描不访问网络）：一个提交，origin / upstream 按给的地址 */
  async function localRepo(dir: string, origin: string | null, upstream?: string): Promise<string> {
    mkdirSync(dir, { recursive: true })
    await git(dir, ['init', '-b', 'main'])
    await git(dir, ['commit', '--allow-empty', '-m', 'init'])
    if (origin) await git(dir, ['remote', 'add', 'origin', origin])
    if (upstream) await git(dir, ['remote', 'add', 'upstream', upstream])
    return dir
  }
  const scan = async (folders: string[]): Promise<FolderScanItem[]> => (await scanFolders(ctx, folders)).items
  const brief = (items: FolderScanItem[]): [string, string, string?][] =>
    items.map((i) => (i.reason ? [basename(i.folder), i.action, i.reason] : [basename(i.folder), i.action]))

  it('a parent folder: each repo one level down is a new course, a course to move here, one already here, or skipped with a reason', async () => {
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    const parent = join(root, 'Course')
    // 和已添加的课程是同一个作业库（课程现在在默认位置）
    const mine = await myClone(parent)
    const phy = await localRepo(join(parent, '2026-PHY1'), 'git@github.com:student/2026-PHY1.git', 'git@github.com:teacher/2026-PHY1.git')
    writeFileSync(join(phy, 'draft.md'), '还没交\n')
    await localRepo(join(parent, '2026-Math1'), 'https://github.com/student/2026-Math1')
    await localRepo(join(parent, 'no-origin'), null)
    await localRepo(join(parent, 'local-path'), '/Users/someone/bare.git')
    // 隐藏的（应用下载到一半的 .xxx.cloning）、普通文件夹、文件都不看
    await localRepo(join(parent, '.2026-AIL.cloning'), 'https://github.com/student/2026-AIL')
    mkdirSync(join(parent, 'notes'))
    writeFileSync(join(parent, 'readme.txt'), 'x')

    const { items, teacherOwners } = await scanFolders(ctx, [parent])
    expect(brief(items)).toEqual([
      ['2026-Math1', 'add'],
      ['2026-PHY1', 'add'],
      ['local-path', 'skip', '认不出 origin 的地址（/Users/someone/bare.git），它应该是你在 GitHub 上的作业库链接'],
      ['no-origin', 'skip', '这个仓库没有 origin 远端，认不出是哪个作业库'],
      ['origin', 'relocate']
    ])
    expect(items.every((i) => !i.direct)).toBe(true)
    // 下面一层的照常数未提交的修改（draft.md）；下面第二层的不数，见下面 fsmonitor / 过滤器那条
    expect(items[1]).toMatchObject({
      originUrl: 'git@github.com:student/2026-PHY1.git',
      plan: { localPath: phy, mode: 'reuse', branch: 'main', dirtyFiles: 1, upstreamUrl: 'git@github.com:teacher/2026-PHY1.git' }
    })
    expect(items[4]).toMatchObject({
      folder: mine,
      originUrl: ORIGIN_SSH,
      course: { id: course.id, name: course.name, localPath: course.localPath, upstreamUrl: course.upstreamUrl },
      plan: { localPath: mine, mode: 'reuse' }
    })
    // 已添加课程的课程库所在的组织（测试里没有默认的老师组织）
    expect(teacherOwners).toEqual(['teacher'])
    // 只检查，不改任何东西
    expect(ctx.config.get().courses.map((c) => c.id)).toEqual([course.id])
    expect(ctx.config.course(course.id)?.localPath).toBe(course.localPath)
  })

  it('the repo itself is used directly; a folder inside it means that repo; picking it twice counts once', async () => {
    const dir = await myClone(join(root, 'mine'))
    mkdirSync(join(dir, 'assignment-01'), { recursive: true })
    const items = await scan([dir, join(dir, 'assignment-01')])
    expect(brief(items)).toEqual([['origin', 'add']])
    expect(items[0]).toMatchObject({ folder: dir, direct: true })
    // 只选了作业库里的子文件夹：是那个仓库，但不算直接选的（像不像作业库要看认没认出课程库）
    expect(await scan([join(dir, 'assignment-01')])).toMatchObject([{ folder: dir, action: 'add', direct: false }])
  })

  it('a parent folder that was git init-ed itself, or lives inside another repo (dotfiles in ~), is still searched below', async () => {
    const home = await localRepo(join(root, 'home'), 'https://github.com/student/dotfiles')
    const course = join(home, 'Course')
    await localRepo(join(course, '2026-Math1'), 'https://github.com/student/2026-Math1')
    expect(brief(await scan([course]))).toEqual([['2026-Math1', 'add']])
    await git(course, ['init', '-b', 'main'])
    expect(brief(await scan([course]))).toEqual([['2026-Math1', 'add']])
    // 下面两层什么都没有：它所在的仓库（不算直接选的）
    mkdirSync(join(home, 'Documents'))
    expect(await scan([join(home, 'Documents')])).toMatchObject([{ folder: home, action: 'add', direct: false }])
    // 选的就是家目录这个仓库（origin 认得出），作业直接 clone 在下面：列出下面的作业库，家目录本身不列
    expect(home).toBe(ctx.paths.home)
    await localRepo(join(home, '2026-PHY1'), 'https://github.com/student/2026-PHY1')
    // （上面 git init 过的 Course 也在下面一层，没有 origin，跳过；找到仓库就不再往里找，它里面的 2026-Math1 不列）
    const items = await scan([home])
    expect(brief(items)).toEqual([
      ['2026-PHY1', 'add'],
      ['Course', 'skip', '这个仓库没有 origin 远端，认不出是哪个作业库']
    ])
    expect(items[0].direct).toBe(false)

    // 作业库里还放着别的项目（没有 upstream 的手动 clone 也一样）：都列出来，都不算直接选的
    const mine = await myClone(join(root, 'mine'))
    await localRepo(join(mine, 'lib'), 'https://github.com/someone/lib')
    expect((await scan([mine])).map((i) => [basename(i.folder), i.action, i.direct])).toEqual([
      ['origin', 'add', false],
      ['lib', 'add', false]
    ])
  })

  it('a symlink to a repo under the parent folder is found too', async () => {
    const real = await localRepo(join(root, 'disk', '2026-PHY1'), 'https://github.com/student/2026-PHY1')
    mkdirSync(join(root, 'Course'))
    symlinkSync(real, join(root, 'Course', '2026-PHY1'))
    symlinkSync(join(root, 'nowhere'), join(root, 'Course', 'dangling'))
    expect(brief(await scan([join(root, 'Course')]))).toEqual([['2026-PHY1', 'add']])
  })

  it('looks two levels down (a folder of course folders), not deeper; not inside repos it found, hidden folders, node_modules or ~/Library', async () => {
    const parent = join(root, 'SpringSense')
    await localRepo(join(parent, 'Course', '2026-Math1'), 'https://github.com/student/2026-Math1')
    await localRepo(join(parent, '2026-PHY1'), 'https://github.com/student/2026-PHY1')
    // 找到的仓库里面不再找（作业库里还放着的别的项目）
    await localRepo(join(parent, '2026-PHY1', 'lib'), 'https://github.com/someone/lib')
    // 第三层的不找
    await localRepo(join(parent, 'Old', '2025', '2026-CSF'), 'https://github.com/student/2026-CSF')
    // 隐藏文件夹、node_modules 里的不找；不在家目录下的 Library 照常找
    await localRepo(join(parent, '.backup', '2026-AIL'), 'https://github.com/student/2026-AIL')
    await localRepo(join(parent, 'node_modules', '2026-AIM'), 'https://github.com/student/2026-AIM')
    await localRepo(join(parent, 'Library', '2026-AIM'), 'https://github.com/student/2026-AIM')
    expect((await scan([parent])).map((i) => [i.folder, i.action, i.direct])).toEqual([
      [join(parent, '2026-PHY1'), 'add', false],
      [join(parent, 'Course', '2026-Math1'), 'add', false],
      [join(parent, 'Library', '2026-AIM'), 'add', false]
    ])

    // 选了家目录：家目录下的 Library 不找
    const home = ctx.paths.home
    await localRepo(join(home, 'Library', '2026-CSF'), 'https://github.com/student/2026-CSF')
    await localRepo(join(home, 'Documents', '2026-Math1'), 'https://github.com/student/2026-Math1')
    expect(brief(await scan([home]))).toEqual([['2026-Math1', 'add']])

    // 家目录是 dotfiles 仓库：从上一级找下来时不列它，也不进去找
    const box = join(root, 'box')
    const boxCtx = testContext(box)
    await localRepo(boxCtx.paths.home, 'https://github.com/student/dotfiles')
    await localRepo(join(boxCtx.paths.home, '2026-CSF'), 'https://github.com/student/2026-CSF')
    await localRepo(join(box, 'Course', '2026-PHY1'), 'https://github.com/student/2026-PHY1')
    expect(brief((await scanFolders(boxCtx, [box])).items)).toEqual([['2026-PHY1', 'add']])
  })

  it('two levels down: a symlink to a repo counts, symlinked folders are not entered; unreadable subfolders are skipped', async () => {
    const parent = join(root, 'SpringSense')
    mkdirSync(join(parent, 'Course'), { recursive: true })
    const real = await localRepo(join(root, 'disk', '2026-PHY1'), 'https://github.com/student/2026-PHY1')
    symlinkSync(real, join(parent, 'Course', '2026-PHY1'))
    // 指向文件夹的链接不进去：别处的仓库不找，指回自己的链接也不会绕圈
    await localRepo(join(root, 'outside', '2026-CSF'), 'https://github.com/student/2026-CSF')
    symlinkSync(join(root, 'outside'), join(parent, 'outside'))
    symlinkSync(parent, join(parent, 'loop'))
    // 读不了的子文件夹跳过，旁边的照常找到；选的文件夹本身读不了时说明原因
    const locked = join(parent, 'Locked')
    await localRepo(join(locked, '2026-AIL'), 'https://github.com/student/2026-AIL')
    chmodSync(locked, 0o000)
    try {
      expect((await scan([parent])).map((i) => [i.folder, i.action])).toEqual([[join(parent, 'Course', '2026-PHY1'), 'add']])
      expect(await scan([locked])).toMatchObject([{ folder: locked, action: 'skip', reason: `没有权限读取这个文件夹：${locked}` }])
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  it('more than 50 repos below the folder (picked ~ or a whole disk): asks for the folder that holds the courses instead of checking them all', async () => {
    const parent = join(root, 'Disk')
    // 有 .git 就算仓库；超过上限时一个都不检查
    for (let i = 0; i < 26; i++) mkdirSync(join(parent, 'A', `repo-${i}`, '.git'), { recursive: true })
    for (let i = 0; i < 25; i++) mkdirSync(join(parent, 'B', `repo-${i}`, '.git'), { recursive: true })
    const tooMany = { originUrl: null, action: 'skip', direct: true, reason: '这个文件夹下面的仓库太多了（超过 50 个），请选放课程的那个文件夹' }
    expect(await scan([parent])).toEqual([{ folder: parent, ...tooMany }])
    // 正好 50 个：照常一个个检查
    rmSync(join(parent, 'B', 'repo-0'), { recursive: true })
    expect(await scan([parent])).toHaveLength(50)
    // 下面一层就有仓库（作业直接 clone 在家目录里），加上更深的超过上限：只用下面一层的，和只找一层时一样
    await localRepo(join(parent, '2026-Math1'), 'https://github.com/student/2026-Math1')
    expect(brief(await scan([parent]))).toEqual([['2026-Math1', 'add']])

    // 家目录是 dotfiles 仓库、选的就是它：一样，不把家目录当作业库检查（不对整个家目录跑 git status）
    const home = await localRepo(ctx.paths.home, 'https://github.com/student/dotfiles')
    renameSync(join(parent, 'A'), join(home, 'A'))
    renameSync(join(parent, 'B'), join(home, 'B'))
    mkdirSync(join(home, 'B', 'repo-0', '.git'), { recursive: true })
    expect(await scan([home])).toEqual([{ folder: home, ...tooMany }])
    renameSync(join(parent, '2026-Math1'), join(home, '2026-Math1'))
    expect((await scan([home])).map((i) => [basename(i.folder), i.action, i.direct])).toEqual([['2026-Math1', 'add', false]])
  })

  it('the same homework repo in several folders: the one the course uses wins; several usable copies are not guessed; an unusable copy does not hide a good one', async () => {
    // 课程在用 Course/zzz-current；Backup 里有一份旧的
    const current = join(root, 'Course', 'zzz-current')
    await git(root, ['clone', ORIGIN, current])
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: current })
    await myClone(join(root, 'Backup'))
    expect(brief(await scan([join(root, 'Backup'), join(root, 'Course')]))).toEqual([
      ['origin', 'skip', `「${course.name}」已经在用 ${current}`],
      ['zzz-current', 'current']
    ])
    await removeCourse(ctx, course.id, { deleteLocal: false })

    // 新课程：两份都能用 → 都不用；一份在 dev 分支上（不能用）→ 用另一份
    const a = await myClone(join(root, 'A'))
    const b = await myClone(join(root, 'B'))
    const twice = `同一个作业库找到了 2 份（${a}、${b}），不知道你在用哪一份。请只选你在用的那一份`
    expect(brief(await scan([join(root, 'A'), join(root, 'B')]))).toEqual([
      ['origin', 'skip', twice],
      ['origin', 'skip', twice]
    ])
    await git(a, ['checkout', '--detach'])
    const items = await scan([join(root, 'A'), join(root, 'B')])
    expect(items.map((i) => [i.folder, i.action])).toEqual([
      [a, 'skip'],
      [b, 'add']
    ])
    expect(items[0].reason).toContain('分离的 HEAD')
  })

  it('a course already using the folder; one that cannot move there (another branch); folders with nothing in them', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    expect(brief(await scan([join(root, 'mine')]))).toEqual([['origin', 'current']])

    const other = await myClone(join(root, 'other'))
    await git(other, ['checkout', '-b', 'dev'])
    const [moving] = await scan([other])
    expect(moving).toMatchObject({ action: 'skip', course: { id: course.id } })
    expect(moving.reason).toContain('dev 分支上')

    mkdirSync(join(root, 'empty'))
    expect(await scan([join(root, 'empty'), join(root, 'nope'), join(dir, '.git'), 'relative'])).toEqual([
      { folder: join(root, 'empty'), originUrl: null, action: 'skip', direct: true, reason: '这个文件夹不是 git 仓库，下面两层子文件夹里也没有找到仓库' },
      { folder: join(root, 'nope'), originUrl: null, action: 'skip', direct: true, reason: `找不到这个文件夹：${join(root, 'nope')}` },
      { folder: join(dir, '.git'), originUrl: null, action: 'skip', direct: true, reason: '不能选 .git 文件夹或它里面的文件夹，请选它外面的仓库文件夹' },
      { folder: 'relative', originUrl: null, action: 'skip', direct: true, reason: '请选择一个文件夹' }
    ])
    await expect(scanFolders(ctx, [42 as unknown as string])).rejects.toThrow('参数不对')
  })

  it('skips keep the git output as details (the safe.directory command for folders git does not trust)', async () => {
    const dir = await localRepo(join(root, 'usb', '2026-CSF'), 'https://github.com/student/2026-CSF')
    // 不信任这个文件夹的 git（和 U 盘、别的账号建的文件夹一样）
    await git(dir, ['config', 'core.repositoryformatversion', '99'])
    const [item] = await scan([join(root, 'usb')])
    expect(item.action).toBe('skip')
    expect(item.detail).toBeTruthy()
  })

  it("repos found below the picked folder are not git status-ed (their .git/config filters could run commands); no repo's core.fsmonitor command runs", async () => {
    // 解压出来的别人的仓库（带着 .git）：.git/config 里配了 clean 过滤器和 fsmonitor 命令，运行了就会往 ran 里记一行
    const parent = join(root, 'Downloads')
    const hw = await localRepo(join(parent, 'share', 'hw'), 'https://github.com/x/hw.git')
    writeFileSync(join(hw, 'a.txt'), 'a\n')
    await git(hw, ['add', 'a.txt'])
    await git(hw, ['commit', '-m', 'a'])
    const ran = join(root, 'ran.txt')
    await git(hw, ['config', 'filter.x.clean', `echo filter >> '${ran}'; cat`])
    mkdirSync(join(hw, '.git', 'info'), { recursive: true })
    writeFileSync(join(hw, '.git', 'info', 'attributes'), '* filter=x\n')
    await git(hw, ['config', 'core.fsmonitor', `echo fsmonitor >> '${ran}'; false`])
    // 解压后文件的修改时间和索引里记的不一样：git status 要过一遍 clean 过滤器重新算内容
    utimesSync(join(hw, 'a.txt'), new Date(2001, 0, 1), new Date(2001, 0, 1))
    writeFileSync(join(hw, 'draft.md'), '还没交\n')

    // 选的是上两级的文件夹：在下面第二层找到了它，不跑 git status（未提交的修改不数）
    const below = await scan([parent])
    expect(existsSync(ran) ? readFileSync(ran, 'utf8') : '').toBe('')
    expect(below).toMatchObject([{ folder: hw, action: 'add', direct: false, plan: { mode: 'reuse', branch: 'main', dirtyFiles: 0 } }])

    // 直接选的就是它：照常数未提交的修改，但它配置的 fsmonitor 命令也不运行
    rmSync(join(hw, '.git', 'info', 'attributes'))
    const picked = await scan([hw])
    expect(existsSync(ran) ? readFileSync(ran, 'utf8') : '').toBe('')
    expect(picked).toMatchObject([{ folder: hw, action: 'add', direct: true, plan: { mode: 'reuse', dirtyFiles: 1 } }])
  })

  it('a repo that cannot be reused as a new course (a rebase in progress) is skipped with the reason', async () => {
    const dir = await localRepo(join(root, 'busy', '2026-CSF'), 'https://github.com/student/2026-CSF')
    mkdirSync(join(dir, '.git', 'rebase-merge'))
    const [item] = await scan([join(root, 'busy')])
    expect(item).toMatchObject({ action: 'skip', originUrl: 'https://github.com/student/2026-CSF' })
    expect(item.reason).toContain('正在变基')
  })
})

describe('your repo changed in the terminal', () => {
  it('on another branch: submit, push and sync stop instead of pushing that branch', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    const remoteMain = await gitOut(fx.originBare, ['rev-parse', 'main'])
    await git(dir, ['checkout', '-b', 'experiment'])
    writeFileSync(join(dir, 'half-done.md'), '实验\n')
    await git(dir, ['add', '-A'])
    await git(dir, ['-c', 'user.name=Me', '-c', 'user.email=me@example.com', 'commit', '-m', 'WIP experiment'])
    writeFileSync(join(dir, 'answer.md'), '答案\n')

    await expect(submit(ctx, course.id, { paths: ['answer.md'], message: '提交作业' })).rejects.toThrow('experiment 分支上')
    await expect(push(ctx, course.id)).rejects.toThrow('experiment 分支上')
    const r = await syncCourse(ctx, course.id)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('experiment 分支上')
    expect(await gitOut(fx.originBare, ['rev-parse', 'main'])).toBe(remoteMain)
    const state = (await getCourseStatus(ctx, course.id)).state
    expect(state.kind === 'error' && state.message).toContain('git switch main')

    // 切回来之后卡片马上恢复正常（不等下一次同步）
    await git(dir, ['checkout', 'main'])
    expect((await getCourseStatus(ctx, course.id)).state.kind).toBe('ok')
    expect((await syncCourse(ctx, course.id)).ok).toBe(true)
  })

  it('detached HEAD or a rebase in progress: the card says so', async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    await git(dir, ['checkout', '--detach'])
    let state = (await getCourseStatus(ctx, course.id)).state
    expect(state.kind === 'error' && state.message).toContain('分离的 HEAD')
    await git(dir, ['checkout', 'main'])
    mkdirSync(join(dir, '.git', 'rebase-merge'))
    state = (await getCourseStatus(ctx, course.id)).state
    expect(state.kind === 'error' && state.message).toContain('变基')
  })

  it("the app's own merge conflict is still recognised without its record, after the course repo moved on", async () => {
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    writeFileSync(join(course.localPath, 'README.md'), '我的版本\n')
    await git(course.localPath, ['commit', '-qam', '我的修改'])
    await fx.teacherCommit({ 'README.md': '老师的版本\n' }, '老师改了 README')
    const r = await syncCourse(ctx, course.id)
    expect(r.conflict?.kind).toBe('merge')
    // 记录丢了（比如移除后又添加回来），之后又获取了课程库的新提交
    updateCourseState(ctx, course.id, (s) => {
      delete s.conflict
    })
    await fx.teacherCommit({ 'notes.md': '新通知\n' }, '老师又发了通知')
    await git(course.localPath, ['fetch', 'upstream'])
    const state = await getConflictState(ctx, ctx.config.course(course.id)!)
    expect(state).toMatchObject({ kind: 'merge', source: 'upstream' })
  })

  it("a merge started in the terminal is not shown as the app's conflict", async () => {
    const dir = await myClone(join(root, 'mine'))
    const course = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM, localPath: dir })
    const commit = (msg: string): Promise<string> => git(dir, ['-c', 'user.name=Me', '-c', 'user.email=me@example.com', 'commit', '-qam', msg])
    await git(dir, ['checkout', '-b', 'feat'])
    writeFileSync(join(dir, 'README.md'), 'feat\n')
    await commit('feat')
    await git(dir, ['checkout', 'main'])
    writeFileSync(join(dir, 'README.md'), 'main\n')
    await commit('main')
    await expect(git(dir, ['merge', 'feat'])).rejects.toThrow()
    expect(await getConflictState(ctx, ctx.config.course(course.id)!)).toBeNull()
    const state = (await getCourseStatus(ctx, course.id)).state
    expect(state.kind === 'error' && state.message).toContain('没完成的合并')
  })
})

describe('default folder for new courses', () => {
  it('new courses go to the chosen default folder; existing ones stay', async () => {
    const api = createSettingsApi(ctx)
    const first = await addCourse(ctx, { originUrl: ORIGIN, upstreamUrl: UPSTREAM })
    const dest = join(root, 'all-courses')
    mkdirSync(dest)
    expect((await api.setReposRoot(dest))).toMatchObject({ reposRoot: dest, reposRootDefault: false })
    expect(reposRoot(ctx)).toBe(dest)
    expect(ctx.config.course(first.id)?.localPath).toBe(first.localPath)
    const second = await addCourse(ctx, { originUrl: 'https://github.com/student/upstream', upstreamUrl: null })
    expect(second.localPath).toBe(join(dest, second.id))

    await expect(api.setReposRoot(join(root, 'missing'))).rejects.toThrow('找不到这个文件夹')
    await expect(api.setReposRoot(first.localPath)).rejects.toThrow('仓库里面')
    expect((await api.setReposRoot(null))).toMatchObject({ reposRoot: ctx.paths.repos, reposRootDefault: true })
  })
})
