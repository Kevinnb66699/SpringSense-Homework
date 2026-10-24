// 设计交付物（design/handoff）的展示组件试渲染，按北京时间断言。
declare const process: { env: Record<string, string | undefined> }
process.env.TZ = 'Asia/Shanghai'
// 试渲染：用示例数据把每个组件渲染成 HTML，检查关键文字和状态。示例数据只在这里，组件内部没有。
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import { ConfigProvider } from 'antd'
import { lightTheme } from '../../src/renderer/src/theme'
import {
  AppLayout,
  AssignmentCard,
  ConflictFileList,
  CourseTag,
  DeadlineCountdown,
  ErrorDetailDialog,
  FileTreeRow,
  HistoryTimeline,
  RefreshButton,
  SubmissionStatusTag,
  SubmitPanel
} from '../../src/renderer/src/ui'
import AutoRefreshSection, { intervalLabel, waitingLabel } from '../../src/renderer/src/components/settings/AutoRefreshSection'
import type { AssignmentInfo, ChangedFile, CommitInfo, ConflictFile, FileNode } from '@shared/types'

dayjs.locale('zh-cn')

const NOW = new Date('2026-10-16T10:35:00+08:00')
const noop = (): void => {}
const html = (node: React.ReactNode): string => renderToStaticMarkup(<ConfigProvider theme={lightTheme}>{node}</ConfigProvider>)

const phy1: AssignmentInfo = {
  key: 'Kevinnb66699__2026-PHY1/assignment-04',
  courseId: 'Kevinnb66699__2026-PHY1',
  courseName: '物理 I',
  dir: 'assignment-04',
  title: '万有引力作业',
  summary: '用牛顿万有引力定律计算卫星轨道，并画出轨道半径与周期的关系图。',
  requirements: ['提交单个 Markdown 文件，命名 assignment-04.md', '图片放在 assets/ 里'],
  deadline: '2026-10-18T21:00:00+08:00',
  deadlineText: '截止时间：本周日 21:00',
  deadlineSource: 'ai',
  isAssignment: true,
  publishedAt: null,
  updatedAt: null,
  override: {},
  hidden: false,
  archived: false,
  status: 'not_submitted',
  lastSubmittedAt: null,
  changedFiles: 0,
  category: 'ongoing',
  extraction: 'done'
}

describe('CourseTag', () => {
  it('显示课程代号，用课程色', () => {
    const out = html(<CourseTag courseId="Kevinnb66699__2026-PHY1" courseName="物理 I" />)
    expect(out).toContain('>PHY1<')
    expect(out).toContain('var(--ss-course-phy1)')
    expect(out).toContain('title="物理 I"')
  })
  it('不认识的课程用备用色', () => {
    expect(html(<CourseTag courseId="someone__2027-BIO2" />)).toMatch(/var\(--ss-course-extra\d\)/)
  })
})

describe('SubmissionStatusTag', () => {
  it('五种状态的文字', () => {
    const t = (s: AssignmentInfo['status'], changedFiles = 0, lastSubmittedAt: string | null = null): string =>
      html(<SubmissionStatusTag status={s} changedFiles={changedFiles} lastSubmittedAt={lastSubmittedAt} now={NOW} />)
    expect(t('not_submitted')).toContain('未开始')
    expect(t('editing', 2)).toContain('编辑中 · 2 个文件未提交')
    expect(t('submitted', 0, '2026-10-15T22:10:00+08:00')).toContain('已提交 · 昨天 22:10')
    expect(t('submitted', 0, '2026-10-12T20:41:00+08:00')).toContain('已提交 · 10月12日 20:41')
    expect(t('modified_after_submit', 1)).toContain('提交后有修改')
    expect(t('unpushed')).toContain('待推送 · 上次推送失败')
  })
})

describe('DeadlineCountdown', () => {
  it('不到 24 小时：红色、闹钟、今天', () => {
    const out = html(<DeadlineCountdown deadline="2026-10-16T23:59:00+08:00" deadlineSource="regex" deadlineText="截止日期：2026-10-16 23:59" now={NOW} />)
    expect(out).toContain('还剩 13 小时 24 分')
    expect(out).toContain('今天 23:59 截止')
    expect(out).toContain('block_urgent')
    expect(out).toContain('规则识别')
  })
  it('1–3 天：橙色', () => {
    expect(html(<DeadlineCountdown deadline="2026-10-18T21:00:00+08:00" now={NOW} />)).toContain('block_soon')
  })
  it('已截止 / 没有截止时间', () => {
    expect(html(<DeadlineCountdown deadline="2026-09-29T21:00:00+08:00" now={NOW} />)).toContain('已截止 16 天')
    const none = html(<DeadlineCountdown deadline={null} now={NOW} onSetDeadline={noop} />)
    expect(none).toContain('未注明截止时间')
    expect(none).toContain('手动设置')
  })
  it('顶栏胶囊用短写法', () => {
    const out = html(<DeadlineCountdown variant="pill" deadline="2026-10-17T21:00:00+08:00" deadlineSource="ai" now={NOW} />)
    expect(out).toContain('还剩 1 天 10 小时 · 周六 21:00')
    expect(out).toContain('title="10月17日 周六 21:00 截止 · AI 提取"')
  })
})

describe('AssignmentCard', () => {
  it('正常：标题、摘要、提交要求、截止时间、状态', () => {
    const out = html(<AssignmentCard item={phy1} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toContain('万有引力作业')
    expect(out).toContain('提交要求 · 2 条')
    expect(out).toContain('还剩 2 天 10 小时')
    expect(out).toContain('10月18日 周日 21:00 截止')
    expect(out).toContain('未开始')
    expect(out).toContain('aria-label="更多操作"')
  })
  it('AI 提取中：骨架屏', () => {
    const out = html(<AssignmentCard item={{ ...phy1, extraction: 'pending', title: 'assignment-04' }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toContain('AI 提取中')
    expect(out).toContain('aria-busy="true"')
    expect(out).not.toContain('还剩 2 天')
  })
  it('提取失败：警告 + 重试', () => {
    const out = html(<AssignmentCard item={{ ...phy1, extraction: 'failed', title: 'assignment-04' }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toContain('没能读出作业标题和摘要')
    expect(out).toContain('重试')
  })
  it('已隐藏：取消隐藏，不显示截止时间', () => {
    const out = html(<AssignmentCard item={{ ...phy1, hidden: true }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toContain('已隐藏')
    expect(out).toContain('取消隐藏')
    expect(out).not.toContain('还剩')
  })
  it('不到 24 小时：卡片描边变红', () => {
    const out = html(<AssignmentCard item={{ ...phy1, deadline: '2026-10-16T23:59:00+08:00' }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toMatch(/class="[^"]*urgent/)
  })
})

describe('AppLayout', () => {
  it('导航、标题、账号', () => {
    const out = html(
      <AppLayout navKey="/" title="作业看板" github={{ login: 'Kevinnb66699' }} onNavigate={noop} progress={0.6}>
        内容
      </AppLayout>
    )
    expect(out).toContain('作业看板')
    expect(out).toContain('课程管理')
    expect(out).toContain('aria-current="page"')
    expect(out).toContain('Kevinnb66699')
    expect(out).toContain('width:60%')
  })
  it('未连接 GitHub', () => {
    expect(html(<AppLayout navKey={null} title="解决冲突" github={null} onNavigate={noop}>x</AppLayout>)).toContain('未连接')
  })
})

describe('RefreshButton', () => {
  it('空闲 / 刷新中 / 部分失败', () => {
    expect(html(<RefreshButton running={false} lastAt="2026-10-16T10:32:00+08:00" problems={[]} now={NOW} onRefresh={noop} />)).toContain('上次刷新 10:32')
    const busy = html(<RefreshButton running progress={{ done: 3, total: 5 }} lastAt={null} problems={[]} now={NOW} onRefresh={noop} />)
    expect(busy).toContain('正在同步 3/5 门课')
    expect(busy).toContain('刷新中')
    const partial = html(
      <RefreshButton
        running={false}
        lastAt="2026-10-16T10:35:00+08:00"
        problems={[
          { courseId: 'Kevinnb66699__2026-AIM', courseName: '2026-AIM', kind: 'error', message: '同步失败：网络错误' },
          { courseId: 'Kevinnb66699__2026-PHY1', courseName: '物理 I', kind: 'conflict', message: '课程库的更新和你的修改冲突（2 个文件）' }
        ]}
        okCount={3}
        now={NOW}
        onRefresh={noop}
      />
    )
    expect(partial).toContain('2 门课需要处理')
  })
  it('鼠标停在「上次刷新」上时显示下一次自动刷新的时间；没排上就不显示', () => {
    const last = '2026-10-16T10:32:00+08:00'
    expect(html(<RefreshButton running={false} lastAt={last} nextAt="2026-10-16T11:02:00+08:00" problems={[]} now={NOW} onRefresh={noop} />)).toContain(
      'title="下次自动刷新 11:02"'
    )
    expect(html(<RefreshButton running={false} lastAt={last} nextAt={null} problems={[]} now={NOW} onRefresh={noop} />)).not.toContain('title=')
  })
  it('有课需要处理时，「N 门课需要处理」上也显示下一次自动刷新；推迟时显示在等什么', () => {
    const last = '2026-10-16T10:32:00+08:00'
    const problems = [{ courseId: 'Kevinnb66699__2026-AIM', courseName: '2026-AIM', kind: 'error' as const, message: '同步失败：网络错误' }]
    const out = html(<RefreshButton running={false} lastAt={last} nextAt="2026-10-16T11:02:00+08:00" problems={problems} now={NOW} onRefresh={noop} />)
    expect(out).toContain('1 门课需要处理')
    expect(out).toContain('title="下次自动刷新 11:02"')
    const waiting = '没联网，联网后再自动刷新'
    const next = { nextAt: '2026-10-16T11:02:00+08:00', nextWaiting: waiting }
    for (const list of [problems, []]) {
      const out = html(<RefreshButton running={false} lastAt={last} {...next} problems={list} now={NOW} onRefresh={noop} />)
      expect(out).toContain(`title="${waiting}"`)
      expect(out).not.toContain('11:02')
    }
  })
})

describe('AutoRefreshSection', () => {
  const save = async (): Promise<boolean> => true
  it('选中的间隔、上次和下次刷新的时间；关闭时说明什么时候还会刷新', () => {
    const on = html(<AutoRefreshSection minutes={30} nextAt="2026-10-16T11:05:00+08:00" lastAt="2026-10-16T10:35:00+08:00" running={false} now={NOW} onChange={save} />)
    expect(on).toContain('多久刷新一次')
    expect(on).toContain('每 30 分钟（推荐）')
    expect(on).toContain('上次刷新 10:35 · 下次大约 11:05')
    expect(on).toContain('会晚一点再刷新')
    const off = html(<AutoRefreshSection minutes={0} nextAt={null} lastAt={null} running={false} now={NOW} onChange={save} />)
    expect(off).toContain('还没有刷新过')
    expect(off).toContain('已关闭：只在打开窗口和点顶栏「刷新」时刷新。')
    expect(html(<AutoRefreshSection minutes={60} nextAt={null} lastAt={null} running now={NOW} onChange={save} />)).toContain('正在刷新…')
    expect([0, 15, 30, 60, 180].map(intervalLabel)).toEqual(['关闭', '每 15 分钟', '每 30 分钟', '每 1 小时', '每 3 小时'])
  })
  it('到点了但先不刷新：显示在等什么，不显示（会一直往后挪的）时间', () => {
    const at = { nextAt: '2026-10-16T11:05:00+08:00', lastAt: '2026-10-16T10:35:00+08:00' }
    const out = html(<AutoRefreshSection minutes={30} {...at} waiting="unsaved" running={false} now={NOW} onChange={save} />)
    expect(out).toContain('上次刷新 10:35 · 编辑器里有没保存的修改，保存后再自动刷新')
    expect(out).not.toContain('11:05')
    expect((['offline', 'unsaved', 'busy', 'no-window'] as const).map(waitingLabel)).toEqual([
      '没联网，联网后再自动刷新',
      '编辑器里有没保存的修改，保存后再自动刷新',
      '正在同步或提交，完成后再自动刷新',
      '打开窗口后再自动刷新'
    ])
  })
})

describe('FileTreeRow', () => {
  const file = (name: string, gitStatus?: FileNode['gitStatus']): FileNode => ({ name, path: `assignment-03/${name}`, type: 'file', gitStatus })
  it('改动标记', () => {
    const m = html(<FileTreeRow node={file('2. 数值动力学作业.md', 'modified')} depth={1} selected onClick={noop} />)
    expect(m).toContain('title="已修改"')
    expect(m).toContain('>M<')
    expect(m).toContain('aria-selected="true"')
    expect(m).toContain('padding-left:40px')
    expect(html(<FileTreeRow node={file('草稿图.png', 'deleted')} depth={2} onClick={noop} />)).toContain('>D<')
    expect(html(<FileTreeRow node={file('README.md', 'conflicted')} depth={1} onClick={noop} />)).toContain('>!<')
  })
  it('文件夹：展开状态和里面有改动的橙点', () => {
    const out = html(<FileTreeRow node={{ name: 'assets', path: 'assignment-03/assets', type: 'dir' }} depth={1} expanded hasChangesInside onClick={noop} />)
    expect(out).toContain('aria-expanded="true"')
    expect(out).toContain('title="里面有改动"')
  })
})

describe('SubmitPanel', () => {
  const files: ChangedFile[] = [
    { path: 'assignment-03/2. 数值动力学作业.md', status: 'modified', inAssignment: true },
    { path: 'assignment-03/assets/角速度曲线.png', status: 'untracked', inAssignment: true },
    { path: 'assignment-03/我的答案.md', status: 'added', inAssignment: true }
  ]
  const base = {
    dir: 'assignment-03',
    files,
    selected: files.slice(0, 2).map((f) => f.path),
    showOutside: false,
    message: '提交 assignment-03：新增 2 个文件，修改 1 个文件',
    messageHint: '根据改动自动生成，可以修改',
    repoLabel: 'Kevinnb66699/2026-PHY1',
    phase: 'idle' as const,
    onToggle: noop,
    onToggleAll: noop,
    onShowOutsideChange: noop,
    onMessageChange: noop,
    onSubmit: noop,
    onPush: noop,
    onDiscard: noop,
    onDismissResult: noop
  }
  it('填写中', () => {
    const out = html(<SubmitPanel {...base} />)
    expect(out).toContain('已选 2 / 3')
    expect(out).toContain('提交并推送')
    expect(out).toContain('提交到你的作业库 Kevinnb66699/2026-PHY1')
    expect(out).toContain('assets/')
    expect(out).toContain('丢弃此改动')
  })
  it('空 / 提交中 / 成功 / 推送失败 / 有冲突', () => {
    expect(html(<SubmitPanel {...base} files={[]} selected={[]} />)).toContain('没有需要提交的改动')
    expect(html(<SubmitPanel {...base} phase="running" step={1} />)).toContain('正在提交（commit）…')
    expect(html(<SubmitPanel {...base} phase="success" resultSha="a1b2c3d" />)).toContain('a1b2c3d')
    expect(html(<SubmitPanel {...base} phase="failed" pushError="网络超时" onShowDetail={noop} />)).toContain('已在本地提交，但推送失败：网络超时')
    const conflict = html(<SubmitPanel {...base} inConflict onGoConflict={noop} />)
    expect(conflict).toContain('这门课有未解决的冲突')
    expect(conflict).toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*class="ant-btn-icon"/)
  })
  it('有没推送的提交', () => {
    expect(html(<SubmitPanel {...base} unpushedCount={1} lastPushError="网络超时" onShowDetail={noop} />)).toContain('上次推送失败：网络超时。')
  })
})

describe('HistoryTimeline', () => {
  const commits: CommitInfo[] = [
    {
      sha: 'b'.repeat(40),
      shortSha: '9c41e2a',
      body: '',
      authorEmail: 'student@example.com',
      subject: '提交 assignment-03：新增 1 个文件，修改 1 个文件',
      authorName: 'Kevinnb66699',
      date: '2026-10-15T21:12:00+08:00',
      isMerge: false,
      isMine: true,
      pushed: true,
      files: [
        { path: 'assignment-03/我的答案.md', status: 'added' },
        { path: 'assignment-03/2. 数值动力学作业.md', status: 'modified' }
      ]
    },
    {
      sha: 'a'.repeat(40),
      shortSha: '4a1b0e2',
      body: '',
      authorEmail: 'student@example.com',
      subject: 'Publish assignment 03 for PHY1',
      authorName: 'teacher',
      date: '2026-10-08T16:05:00+08:00',
      isMerge: false,
      isMine: false,
      pushed: true,
      files: [{ path: 'assignment-03/README.md', status: 'added' }]
    }
  ]
  it('课程发布、我的提交、撤回按钮、未提交的改动', () => {
    const out = html(<HistoryTimeline commits={commits} courseId="Kevinnb66699__2026-PHY1" myInitial="K" uncommittedCount={2} now={NOW} onRevert={noop} onGoSubmit={noop} />)
    expect(out).toContain('课程发布 · 老师')
    expect(out).toContain('我的提交')
    expect(out).toContain('撤回此次提交')
    expect(out).toContain('有 2 个文件还没提交')
    expect(out).toContain('10月8日 16:05')
    expect(out).toContain('已推送')
  })
  it('撤回过的提交、空状态', () => {
    const out = html(<HistoryTimeline commits={commits} revertedShas={[commits[0].sha]} now={NOW} onRevert={noop} />)
    expect(out).toContain('已撤回')
    expect(out).not.toContain('撤回此次提交')
    expect(html(<HistoryTimeline commits={[]} onRevert={noop} />)).toContain('还没有与这个作业有关的提交')
  })
})

describe('ConflictFileList', () => {
  const files: ConflictFile[] = [
    { path: 'assignment-02/README.md', binary: false, mineExists: true, incomingExists: true, resolved: false, baseExists: true },
    { path: 'assignment-02/实验装置.png', binary: true, mineExists: true, incomingExists: true, resolved: true, baseExists: true },
    { path: 'assignment-02/旧数据.csv', binary: false, mineExists: true, incomingExists: false, resolved: false, baseExists: true }
  ]
  it('待处理 / 已解决 / 一方删除', () => {
    const out = html(
      <ConflictFileList
        files={files}
        selected="assignment-02/README.md"
        onSelect={noop}
        hunkCounts={{ 'assignment-02/README.md': 2 }}
        resolutions={{ 'assignment-02/实验装置.png': 'incoming' }}
        footnote="其他文件已经自动合并好了，不用管。"
      />
    )
    expect(out).toContain('2 处冲突')
    expect(out).toContain('采用了课程库的版本')
    expect(out).toContain('课程库删除了它，你改过')
    expect(out).toContain('aria-current="true"')
    expect(out).toContain('其他文件已经自动合并好了')
  })
})

describe('ErrorDetailDialog', () => {
  it('能渲染（弹窗内容由 antd 挂到 body 上，服务端渲染时不输出也不报错）', () => {
    expect(() =>
      html(
        <ErrorDetailDialog
          open
          title="推送失败：网络超时"
          message="连不上 GitHub。这次提交已经保存在这台电脑上，不会丢。"
          courseId="Kevinnb66699__2026-PHY1"
          context="物理 I · assignment-03 · 今天 10:21"
          command="$ git push origin main"
          output={'ssh: connect to host github.com port 22: Operation timed out\nfatal: Could not read from remote repository.'}
          kind="network"
          primary={{ label: '重试推送', onClick: noop }}
          onClose={noop}
        />
      )
    ).not.toThrow()
  })
})
