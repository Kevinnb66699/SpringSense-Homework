// 仓库链接 → GitHub 网页地址（推送成功后「在 GitHub 上查看」、课程卡片上的链接）和头像地址
import { describe, expect, it } from 'vitest'
import { blobWebUrl, commitWebUrl, githubAvatarUrl, repoWebUrl, sameRepoUrl, treeWebUrl } from '@shared/githubUrl'

describe('repoWebUrl', () => {
  it.each([
    ['https://github.com/Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    ['git@github.com:Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    ['ssh://git@github.com/Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    // ~/.ssh/config 里的主机别名、走 443 端口的 ssh.github.com：网页都在 github.com
    ['git@github-school:Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    ['git@github.com-work:Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    ['git@work.github.com:Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    ['ssh://git@ssh.github.com:443/Kevinnb66699/2026-PHY1.git', 'https://github.com/Kevinnb66699/2026-PHY1'],
    // 别的网站保持原样
    ['https://gitee.com/someone/repo.git', 'https://gitee.com/someone/repo']
  ])('%s', (url, web) => {
    expect(repoWebUrl(url)).toBe(web)
  })

  it('认不出来的返回 null', () => {
    expect(repoWebUrl(null)).toBeNull()
    expect(repoWebUrl('')).toBeNull()
    expect(repoWebUrl('/local/path/repo.git')).toBeNull()
    // 名字里没有 github 的 SSH 主机别名（可能是学校的 GitLab）：不知道是哪个网站，不给链接，免得打开 github.com 上别人的仓库
    expect(repoWebUrl('git@gitlab-school:o/r.git')).toBeNull()
    expect(repoWebUrl('git@localhost:o/r.git')).toBeNull()
  })

  it('和 sameRepoUrl 认的主机别名一致', () => {
    for (const url of ['git@github-school:o/r.git', 'ssh://git@ssh.github.com:443/o/r'])
      expect(sameRepoUrl(url, 'https://github.com/o/r')).toBe(true)
  })
})

describe('treeWebUrl / commitWebUrl', () => {
  const origin = 'git@github-school:Kevinnb66699/2026-PHY1.git'

  it('作业文件夹：分支和文件夹每一段分别编码（空格、中文），保留 /', () => {
    expect(treeWebUrl(origin, 'main', 'assignment-03')).toBe('https://github.com/Kevinnb66699/2026-PHY1/tree/main/assignment-03')
    expect(treeWebUrl(origin, 'main', '第 3 次作业/附件 #1')).toBe(
      'https://github.com/Kevinnb66699/2026-PHY1/tree/main/%E7%AC%AC%203%20%E6%AC%A1%E4%BD%9C%E4%B8%9A/%E9%99%84%E4%BB%B6%20%231'
    )
    expect(treeWebUrl(origin, 'feature/作业 二', 'hw')).toBe('https://github.com/Kevinnb66699/2026-PHY1/tree/feature/%E4%BD%9C%E4%B8%9A%20%E4%BA%8C/hw')
    // 没有文件夹：分支首页
    expect(treeWebUrl(origin, 'main', '')).toBe('https://github.com/Kevinnb66699/2026-PHY1/tree/main')
  })

  it('认不出来的仓库、空分支返回 null', () => {
    expect(treeWebUrl('/local/repo', 'main', 'hw')).toBeNull()
    expect(treeWebUrl(origin, '', 'hw')).toBeNull()
  })

  it('文件页面（老师的评语）：路径每一段分别编码；没有文件、认不出来的仓库返回 null', () => {
    expect(blobWebUrl(origin, 'main', 'assignment-1/REVIEW.md')).toBe('https://github.com/Kevinnb66699/2026-PHY1/blob/main/assignment-1/REVIEW.md')
    expect(blobWebUrl(origin, 'main', '作业 一/评语 #1.md')).toBe('https://github.com/Kevinnb66699/2026-PHY1/blob/main/%E4%BD%9C%E4%B8%9A%20%E4%B8%80/%E8%AF%84%E8%AF%AD%20%231.md')
    expect(blobWebUrl(origin, 'main', '')).toBeNull()
    expect(blobWebUrl(origin, '', 'a.md')).toBeNull()
    expect(blobWebUrl('/local/repo', 'main', 'a.md')).toBeNull()
  })

  it('提交页面用完整 sha；不是 sha 的不拼链接', () => {
    const sha = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
    expect(commitWebUrl('ssh://git@ssh.github.com:443/Kevinnb66699/2026-PHY1.git', sha)).toBe(`https://github.com/Kevinnb66699/2026-PHY1/commit/${sha}`)
    expect(commitWebUrl(origin, '../../evil')).toBeNull()
    expect(commitWebUrl('/local/repo', sha)).toBeNull()
  })
})

describe('githubAvatarUrl', () => {
  it('github.com/用户名.png，2 倍屏尺寸；用户名编码', () => {
    expect(githubAvatarUrl('Kevinnb66699')).toBe('https://github.com/Kevinnb66699.png?size=64')
    expect(githubAvatarUrl('a b/../c?d')).toBe('https://github.com/a%20b%2F..%2Fc%3Fd.png?size=64')
    // 设置里的账号卡片是 40px
    expect(githubAvatarUrl('Kevinnb66699', 80)).toBe('https://github.com/Kevinnb66699.png?size=80')
  })
})
