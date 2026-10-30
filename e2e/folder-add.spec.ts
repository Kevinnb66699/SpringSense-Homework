// 从文件夹添加课程（离线）：选放着几门课的上级文件夹，从每个仓库的 .git 认出作业库（origin）和课程库（upstream，或老师组织下的同名仓库），
// 新课程直接用这些仓库添加、已添加的课程改用找到的文件夹、不像作业库的默认不勾、没有 origin 的跳过。
// 本地裸仓库扮演 GitHub 上的仓库（url.insteadOf），其余 github.com 地址都指向不存在的本地路径；GitHub API 指向不可达的地址；系统对话框换成固定路径。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { addCourseViaUi, launchApp, nav } from './app'

const ORG = 'SpringSense-Innovation-Institute'
const student = (repo: string): string[] => [`https://github.com/e2e-student/${repo}.git`, `git@github.com:e2e-student/${repo}.git`]
const teacher = (owner: string, repo: string): string[] => [`https://github.com/${owner}/${repo}.git`, `git@github.com:${owner}/${repo}.git`]

test('从文件夹添加：认出几门课，新课程用你的仓库添加，已添加的课程改用你的文件夹', async () => {
  const root = mkdtempSync(join(tmpdir(), 'folder-add-'))
  const gitconfig = join(root, 'gitconfig')
  const remote = (name: string): string => join(root, 'remote', `${name}.git`)
  const map: [string, string[]][] = [
    [remote('origin-AAA'), student('2026-AAA')],
    [remote('origin-BBB'), student('2026-BBB')],
    [remote('origin-CCC'), student('2026-CCC')],
    [remote('upstream-AAA'), teacher('e2e-teacher', '2026-AAA')],
    // BBB 没设 upstream：靠老师组织下的同名仓库认出来
    [remote('upstream-BBB'), teacher(ORG, '2026-BBB')],
    [remote('upstream-CCC'), teacher('e2e-teacher', '2026-CCC')]
  ]
  writeFileSync(
    gitconfig,
    `[user]\n\tname = E2E Student\n\temail = e2e@example.com\n[init]\n\tdefaultBranch = main\n` +
      map.map(([to, from]) => `[url "${to}"]\n${from.map((f) => `\tinsteadOf = ${f}\n`).join('')}`).join('') +
      // 其余 github.com 上的地址（猜同名课程库时会试）都指向不存在的地方，不访问网络
      `[url "${join(root, 'nowhere')}/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n`
  )
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig } }).trim()
  // 每门课：老师的课程库（一个作业）+ 学生 fork 的作业库
  for (const repo of ['AAA', 'BBB', 'CCC']) {
    const work = join(root, 'teacher', repo)
    mkdirSync(join(work, 'assignment-01'), { recursive: true })
    writeFileSync(join(work, 'assignment-01', 'README.md'), `# ${repo} 作业 1\n\n截止时间：2099 年 1 月 1 日 21:00\n`)
    git(root, 'init', '-q', '--bare', '-b', 'main', remote(`upstream-${repo}`))
    git(work, 'init', '-q', '-b', 'main')
    git(work, 'add', '-A')
    git(work, 'commit', '-qm', 'Publish')
    git(work, 'push', '-q', remote(`upstream-${repo}`), 'HEAD:main')
    git(root, 'clone', '-q', '--bare', remote(`upstream-${repo}`), remote(`origin-${repo}`))
  }
  // 用户自己的课程文件夹
  const parent = join(root, 'Course')
  mkdirSync(parent)
  git(parent, 'clone', '-q', student('2026-AAA')[1], '2026-AAA')
  git(join(parent, '2026-AAA'), 'remote', 'add', 'upstream', teacher('e2e-teacher', '2026-AAA')[1])
  writeFileSync(join(parent, '2026-AAA', 'draft.md'), '还没写完\n')
  // BBB 在下面第二层（放着几门课的文件夹里再分一层）
  const bbbDir = join(parent, 'Semester 2', '2026-BBB')
  mkdirSync(join(parent, 'Semester 2'))
  git(parent, 'clone', '-q', student('2026-BBB')[0], bbbDir)
  git(parent, 'clone', '-q', student('2026-CCC')[0], '2026-CCC')
  // 不是作业库的仓库、没有 origin 的仓库、普通文件夹
  mkdirSync(join(parent, 'dotfiles'))
  git(join(parent, 'dotfiles'), 'init', '-q', '-b', 'main')
  git(join(parent, 'dotfiles'), 'commit', '-q', '--allow-empty', '-m', 'init')
  git(join(parent, 'dotfiles'), 'remote', 'add', 'origin', 'https://github.com/e2e-student/dotfiles.git')
  mkdirSync(join(parent, 'scratch'))
  git(join(parent, 'scratch'), 'init', '-q', '-b', 'main')
  mkdirSync(join(parent, 'notes'))

  const userData = join(root, 'userData')
  const { app, page } = await launchApp({ userData, env: { GIT_CONFIG_GLOBAL: gitconfig, SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_NO_AUTO_REFRESH: '1' } })
  const pickNext = (folders: string[]): Promise<void> =>
    app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as typeof dialog.showOpenDialog
    }, folders)
  try {
    // 看板的引导清单：从文件夹添加… → 到课程页直接弹出选文件夹的对话框（这里取消了：留在课程页）
    await app.evaluate(({ dialog }) => {
      const g = globalThis as { __picks?: number; __pickMessage?: string }
      dialog.showOpenDialog = (async (...args: unknown[]) => {
        g.__picks = (g.__picks ?? 0) + 1
        g.__pickMessage = (args[args.length - 1] as { message?: string }).message
        return { canceled: true, filePaths: [] }
      }) as typeof dialog.showOpenDialog
    })
    await page.getByRole('button', { name: '从文件夹添加…' }).click()
    await expect(page.getByText('还没有课程')).toBeVisible()
    await expect.poll(() => app.evaluate(() => (globalThis as { __picks?: number }).__picks)).toBe(1)
    // macOS 不显示对话框标题：提示（会往下找两层）放在 message 里
    expect(await app.evaluate(() => (globalThis as { __pickMessage?: string }).__pickMessage)).toContain('会往下找两层')
    // 还没有课程：两种添加方式并排，各一个按钮
    await expect(page.getByRole('button', { name: '添加课程' })).toBeVisible()
    await expect(page.getByRole('button', { name: '从文件夹添加…' })).toBeVisible()

    // CCC 之前用粘贴链接添加过（放在应用自带的位置）
    await addCourseViaUi(page, student('2026-CCC')[0], teacher('e2e-teacher', '2026-CCC')[0], /无法连接 GitHub|手动填写课程库/)
    type Saved = { id: string; localPath: string; upstreamUrl: string | null; reused?: boolean }
    const config = (): { courses?: Saved[]; reusedCourses?: Saved[] } => JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8'))
    const oldCCC = config().courses?.find((c) => c.id === 'e2e-student__2026-CCC')?.localPath
    expect(oldCCC).toContain(userData)

    // 课程页：从文件夹添加…（选上级文件夹）
    await nav(page, '课程管理').click()
    await pickNext([parent])
    await page.getByRole('button', { name: '从文件夹添加…' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('在选的文件夹里找到的课程')).toBeVisible()
    // AAA：你仓库里的 upstream；BBB：同名课程库，认出来后自动勾上；dotfiles：GitHub 连不上、也没有同名课程库，不勾，并说出真正的原因
    const aaa = dialog.getByRole('checkbox', { name: '添加 e2e-student/2026-AAA' })
    const bbb = dialog.getByRole('checkbox', { name: '添加 e2e-student/2026-BBB' })
    const dot = dialog.getByRole('checkbox', { name: '添加 e2e-student/dotfiles' })
    await expect(aaa).toBeChecked()
    await expect(dialog.getByText(`找到了老师组织下的同名课程库 ${ORG}/2026-BBB`, { exact: false })).toBeVisible({ timeout: 30_000 })
    await expect(bbb).toBeChecked()
    await expect(dialog.getByText(/没能检测它的课程库（无法连接 GitHub.*），默认不添加；是作业库的话勾上它/)).toBeVisible({ timeout: 30_000 })
    await expect(dot).not.toBeChecked()
    await expect(dialog.getByText(/用你电脑上已有的这个仓库（分支 main，1 个未提交的修改会保留）/)).toBeVisible()
    // CCC：已添加，改用这个文件夹
    await expect(dialog.getByRole('checkbox', { name: '「2026-CCC」改用这个文件夹' })).toBeChecked()
    await expect(dialog.getByText(/现在用的是/)).toBeVisible()
    // 没有 origin 的跳过（普通文件夹不列）
    await expect(dialog.getByRole('list', { name: '不添加的文件夹' }).getByText(/scratch · 这个仓库没有 origin 远端/)).toBeVisible()
    await expect(dialog.getByText(/notes/)).toHaveCount(0)
    await page.screenshot({ path: 'test-results/folder-add-scan.png' })

    await dialog.getByRole('button', { name: '开始 · 3 门课' }).click()
    await expect(dialog.getByText('全部好了，新作业会出现在看板上')).toBeVisible({ timeout: 60_000 })
    await expect(dialog.getByText('已改用这个文件夹')).toBeVisible()
    await expect(dialog.getByText(/已添加，发现 1 个作业/)).toHaveCount(2)
    await page.screenshot({ path: 'test-results/folder-add-done.png' })
    await dialog.getByRole('button', { name: '完成' }).click()

    // 三门课都用你的文件夹；dotfiles 没添加；你的仓库：origin、草稿不动，BBB 补上了 upstream
    const all = [...(config().courses ?? []), ...(config().reusedCourses ?? [])]
    const byId = Object.fromEntries(all.map((c) => [c.id, c]))
    expect(Object.keys(byId).sort()).toEqual(['e2e-student__2026-AAA', 'e2e-student__2026-BBB', 'e2e-student__2026-CCC'])
    for (const repo of ['AAA', 'BBB', 'CCC'])
      expect(byId[`e2e-student__2026-${repo}`]).toMatchObject({ localPath: repo === 'BBB' ? bbbDir : join(parent, `2026-${repo}`), reused: true })
    expect(byId['e2e-student__2026-AAA'].upstreamUrl).toBe(teacher('e2e-teacher', '2026-AAA')[1])
    expect(byId['e2e-student__2026-BBB'].upstreamUrl).toBe(teacher(ORG, '2026-BBB')[0])
    expect(git(bbbDir, 'config', '--get', 'remote.upstream.url')).toBe(teacher(ORG, '2026-BBB')[0])
    expect(git(join(parent, '2026-AAA'), 'config', '--get', 'remote.origin.url')).toBe(student('2026-AAA')[1])
    expect(existsSync(join(parent, '2026-AAA', 'draft.md'))).toBe(true)
    // CCC 原来的文件夹还在
    expect(existsSync(join(oldCCC!, '.git'))).toBe(true)
    await expect(page.getByText('3 门课')).toBeVisible()

    // 添加课程弹窗第一步也能从文件夹添加；再选一次：都已经在用这些文件夹
    await pickNext([parent])
    await page.getByRole('button', { name: '添加课程' }).click()
    await dialog.getByRole('button', { name: '从文件夹添加…' }).click()
    const others = dialog.getByRole('list', { name: '不添加的文件夹' })
    for (const repo of ['AAA', 'BBB', 'CCC']) await expect(others.getByText(`「2026-${repo}」已经在用这个文件夹`)).toBeVisible()
    await expect(dialog.getByText('勾选要添加、或改用这个文件夹的课程')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^开始/ })).toBeDisabled()
    // 取消对话框：留在原来的地方
    await app.evaluate(({ dialog: d }) => {
      d.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as typeof d.showOpenDialog
    })
    await dialog.getByRole('button', { name: '重新选择…' }).click()
    await expect(dialog.getByText('在选的文件夹里找到的课程')).toBeVisible()
  } finally {
    await app.close()
  }
})
