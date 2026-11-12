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
import CourseCard from '../../src/renderer/src/components/courses/CourseCard'
import LocalChangesList from '../../src/renderer/src/components/courses/LocalChangesList'
import AutoRefreshSection, { intervalLabel, waitingLabel } from '../../src/renderer/src/components/settings/AutoRefreshSection'
import ReminderSection from '../../src/renderer/src/components/settings/ReminderSection'
import MemoChecklist from '../../src/renderer/src/components/memos/MemoChecklist'
import { MemoDetails } from '../../src/renderer/src/components/memos/MemoDetailsPopover'
import MemoRow from '../../src/renderer/src/components/memos/MemoRow'
import DashboardFilters from '../../src/renderer/src/components/dashboard/DashboardFilters'
import { FeedbackBody } from '../../src/renderer/src/components/feedback/FeedbackViewer'
import { conflictLabels } from '../../src/renderer/src/components/conflict/labels'
import type { AssignmentInfo, ChangedFile, CommitInfo, ConflictFile, CourseStatus, FileNode, LocalChanges, Memo } from '@shared/types'

dayjs.locale('zh-cn')

const NOW = new Date('2026-10-16T10:35:00+08:00')
const noop = (): void => {}
const html = (node: React.ReactNode): string => renderToStaticMarkup(<ConfigProvider theme={lightTheme}>{node}</ConfigProvider>)
/** 去掉 React 在相邻文字之间插的 <!-- -->，按看到的文字断言 */
const plain = (out: string): string => out.replace(/<!-- -->/g, '')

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
  extraction: 'done',
  time: { aiMinutes: null, aiBasis: null, ai: 'done', manualMinutes: null, spentMs: 0 }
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
  it('可以指定悬停提示（顶栏里代号可能被截短）', () => {
    expect(html(<CourseTag courseId="someone__my-physics-homework" courseName="my-physics-homework" />)).not.toContain('title=')
    const out = html(<CourseTag courseId="someone__my-physics-homework" courseName="my-physics-homework" title="my-physics-homework" />)
    expect(out).toContain('title="my-physics-homework"')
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
    expect(t('unpushed')).toContain('待推送 · 老师还看不到')
    expect(t('unpushed')).toContain('title="已经提交了，但还只在这台电脑上。打开作业，在「提交」里点「重试推送」上传到 GitHub"')
    expect(t('editing', 2)).not.toContain('title=')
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
  it('课程默认：角标「课程默认」；手动设成没有截止时间：「没有截止时间」，不再显示「手动设置」按钮', () => {
    const course = html(<DeadlineCountdown deadline="2026-10-22T08:00:00+08:00" deadlineSource="course" now={NOW} />)
    expect(course).toContain('10月22日 周四 08:00 截止')
    expect(course).toContain('课程默认')
    const optedOut = html(<DeadlineCountdown deadline={null} deadlineSource="manual" now={NOW} onSetDeadline={noop} />)
    expect(optedOut).toContain('没有截止时间')
    expect(optedOut).toContain('你设置了这个作业没有截止时间')
    expect(optedOut).not.toContain('未注明截止时间')
    expect(optedOut.match(/手动设置/g)).toHaveLength(1)
    const pill = html(<DeadlineCountdown variant="pill" deadline="2026-10-22T08:00:00+08:00" deadlineSource="course" now={NOW} />)
    expect(pill).toContain('截止 · 课程默认"')
  })
  it('顶栏胶囊用短写法', () => {
    const out = html(<DeadlineCountdown variant="pill" deadline="2026-10-17T21:00:00+08:00" deadlineSource="ai" now={NOW} />)
    expect(out.replace(/<[^>]+>/g, '')).toContain('还剩 1 天 10 小时 · 周六 21:00')
    // 窄的时候只截短后面的日期
    expect(out).toMatch(/还剩 1 天 10 小时<span class="[^"]*pillDate[^"]*"> · 周六 21:00<\/span>/)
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
  it('备忘不在卡片上（改到了「备忘录」页）：旧版本留下的 memo 字段也不显示', () => {
    const out = html(<AssignmentCard item={{ ...phy1, memo: '第 3 题还没做完' } as AssignmentInfo} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).not.toContain('备忘')
    expect(out).not.toContain('第 3 题还没做完')
  })
  it('不到 24 小时：卡片描边变红', () => {
    const out = html(<AssignmentCard item={{ ...phy1, deadline: '2026-10-16T23:59:00+08:00' }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toMatch(/class="[^"]*urgent/)
  })
  it('同学的提交：查到了显示「同学已提交 x/N」，查不了显示入口，隐藏的作业不显示', () => {
    const card = (classmates: { submitted: number; total: number | null; unavailable?: boolean; checking?: boolean; unchecked?: number }, item = phy1): string =>
      html(<AssignmentCard item={item} now={NOW} onOpen={noop} onAction={noop} classmates={classmates} onOpenClassmates={noop} />)
    expect(card({ submitted: 3, total: 12 })).toContain('同学已提交 3/12')
    expect(card({ submitted: 3, total: 12 })).toContain('12 位同学里有 3 位在这个文件夹里提交了改动')
    expect(card({ submitted: 0, total: null, unavailable: true })).toContain('同学的提交')
    expect(card({ submitted: 0, total: null, unavailable: true })).toContain('点开看原因')
    // 正在查 / 上次没查到（比如 Token 失效）
    expect(card({ submitted: 0, total: null, checking: true })).toContain('正在查询同学的提交情况')
    expect(card({ submitted: 0, total: null, checking: false })).toContain('上次没有查到同学的提交情况，点开看原因')
    // 有同学这次没查到：数字可能偏少，灰色
    expect(card({ submitted: 3, total: 12, unchecked: 9 })).toContain('还有 9 位同学这次没查到，数字可能偏少')
    expect(card({ submitted: 3, total: 12, unchecked: 9 })).toMatch(/class="[^"]*classmatesMuted/)
    expect(card({ submitted: 3, total: 12 })).not.toMatch(/class="[^"]*classmatesMuted/)
    expect(card({ submitted: 3, total: 12 }, { ...phy1, hidden: true })).not.toContain('同学已提交 3/12')
    expect(html(<AssignmentCard item={phy1} now={NOW} onOpen={noop} onAction={noop} />)).not.toContain('同学的提交')
  })

  it('老师的评语：有没看过的显示醒目的「新评语」，都看过了是不显眼的「评语」；隐藏的作业也显示（评语多半在交完、隐藏了之后才来），没有评语时不显示', () => {
    const card = (feedback: { fresh: boolean; count: number; unseen: number } | null, item = phy1): string =>
      html(<AssignmentCard item={item} now={NOW} onOpen={noop} onAction={noop} feedback={feedback} onOpenFeedback={noop} />)
    expect(plain(card({ fresh: true, count: 1, unseen: 1 }))).toContain('>新评语</button>')
    expect(card({ fresh: true, count: 1, unseen: 1 })).toMatch(/class="[^"]*feedbackNew/)
    expect(card({ fresh: true, count: 1, unseen: 1 })).toContain('title="老师给了新的评语，点开查看"')
    // 读屏时说出是哪个作业的评语
    expect(card({ fresh: true, count: 1, unseen: 1 })).toContain('aria-label="新评语：万有引力作业"')
    // 几份里只有一部分没看过：说清楚
    expect(card({ fresh: true, count: 2, unseen: 1 })).toContain('老师的评语（共 2 份，1 份没看过），点开查看')
    expect(card({ fresh: false, count: 2, unseen: 0 })).toContain('title="老师的评语（共 2 份），点开查看"')
    expect(plain(card({ fresh: false, count: 1, unseen: 0 }))).toContain('>评语</button>')
    expect(card({ fresh: false, count: 1, unseen: 0 })).toContain('aria-label="评语：万有引力作业"')
    expect(card({ fresh: false, count: 1, unseen: 0 })).not.toMatch(/class="[^"]*feedbackNew/)
    expect(card({ fresh: true, count: 1, unseen: 1 }, { ...phy1, hidden: true })).toContain('aria-label="新评语：万有引力作业"')
    expect(card(null)).not.toContain('评语')
  })

  it('用时：AI 的预计 + 已花的时间；自己的预计优先；都没有时不显示', () => {
    const time = { ...phy1.time, aiMinutes: 125, aiBasis: '3 道计算题', spentMs: 45 * 60e3 + 30e3 }
    const out = html(<AssignmentCard item={{ ...phy1, time }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(out).toContain('预计约 2 小时 · 已花 45 分钟')
    expect(out).toContain('title="AI 根据作业要求估计：3 道计算题"')
    const mine = html(<AssignmentCard item={{ ...phy1, time: { ...time, manualMinutes: 180, spentMs: 0 } }} now={NOW} onOpen={noop} onAction={noop} />)
    expect(mine).toContain('预计 3 小时（你的估计）')
    expect(mine).not.toContain('已花')
    expect(mine).toContain('title="你自己的估计（AI 预计约 2 小时）"')
    expect(html(<AssignmentCard item={phy1} now={NOW} onOpen={noop} onAction={noop} />)).not.toContain('预计')
    // 已隐藏的不显示
    expect(html(<AssignmentCard item={{ ...phy1, time, hidden: true }} now={NOW} onOpen={noop} onAction={noop} />)).not.toContain('预计约')
  })
})

describe('老师的评语', () => {
  const feedback = { courseId: 'c1', courseName: '物理 I', path: 'assignment-04/feedback.pdf', dir: 'assignment-04', blob: 'a'.repeat(40), author: 'M RY', date: '2026-10-16T10:00:00+08:00', subject: 'feedback', seen: false, notified: true }
  const body = (data: { kind: 'binary' | 'large'; size: number }, url: string | null): string =>
    plain(
      html(
        <FeedbackBody
          v={{ current: feedback, content: { loading: false, data: { ...data, blob: feedback.blob } }, webUrl: () => url, openWeb: noop, retry: noop, linkBase: () => '', openFile: noop }}
        />
      )
    )

  it('评语窗口：不是文本、太大的不预览；作业库在 GitHub 上时给「在 GitHub 上查看」', () => {
    const web = 'https://github.com/student/2026-PHY1/blob/main/assignment-04/feedback.pdf'
    expect(body({ kind: 'binary', size: 2048 }, web)).toContain('feedback.pdf · 2.0 KB，这种文件不能在应用里预览')
    expect(body({ kind: 'binary', size: 2048 }, web)).toContain('在 GitHub 上查看')
    expect(body({ kind: 'large', size: 6 * 1024 * 1024 }, web)).toContain('文件太大（超过 5 MB），不在应用里预览')
    expect(body({ kind: 'large', size: 6 * 1024 * 1024 }, web)).toContain('在 GitHub 上查看')
    expect(body({ kind: 'binary', size: 2048 }, null)).toContain('这种文件不能在应用里预览')
    expect(body({ kind: 'binary', size: 2048 }, null)).not.toContain('在 GitHub 上查看')
  })

  it('看板上的「老师的评语」：有评语才显示，带着没看过的份数', () => {
    const bar = (fb: { count: number; unseen: number } | null): string =>
      plain(
        html(
          <DashboardFilters
            tab="history"
            counts={null}
            courses={[]}
            selected={[]}
            showHidden={false}
            hiddenCount={0}
            onTabChange={noop}
            onSelectedChange={noop}
            onShowHiddenChange={noop}
            feedback={fb}
            onOpenFeedback={noop}
          />
        )
      )
    expect(bar({ count: 3, unseen: 1 })).toContain('title="老师的评语：共 3 份，1 份没看过"')
    expect(bar({ count: 3, unseen: 1 })).toMatch(/老师的评语<span class="[^"]*feedbackCount[^"]*">1<\/span>/)
    expect(bar({ count: 3, unseen: 0 })).toContain('title="老师的评语：共 3 份"')
    expect(bar({ count: 3, unseen: 0 })).not.toContain('feedbackCount')
    expect(bar(null)).not.toContain('老师的评语')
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
    // 备忘录在作业看板和课程管理之间
    expect(out.indexOf('作业看板')).toBeLessThan(out.indexOf('备忘录'))
    expect(out.indexOf('备忘录')).toBeLessThan(out.indexOf('课程管理'))
    expect(out).toContain('aria-current="page"')
    expect(out).toContain('Kevinnb66699')
    expect(out).toContain('width:60%')
  })
  it('未连接 GitHub', () => {
    expect(html(<AppLayout navKey={null} title="解决冲突" github={null} onNavigate={noop}>x</AppLayout>)).toContain('未连接')
  })
  it('头像：有地址时显示图片（不能拖走），没有时显示首字母', () => {
    const withAvatar = html(<AppLayout navKey="/" title="x" github={{ login: 'octo', avatarUrl: 'https://github.com/octo.png?size=64' }} onNavigate={noop}>x</AppLayout>)
    expect(withAvatar).toMatch(/<img[^>]*src="https:\/\/github\.com\/octo\.png\?size=64"[^>]*draggable="false"/)
    // 图片还没加载出来：先显示首字母，图片盖在上面但不显示
    expect(withAvatar).toMatch(/aria-hidden="true">O<img/)
    expect(withAvatar).not.toMatch(/<img[^>]*class="[^"]*avatarLoaded/)
    const initial = html(<AppLayout navKey="/" title="x" github={{ login: 'octo' }} onNavigate={noop}>x</AppLayout>)
    expect(initial).not.toContain('<img')
    expect(initial).toMatch(/aria-hidden="true">O<\/span>/)
    // 左上角的 logo 仍然在
    expect(initial).toContain('aria-label="SpringSense Homework"')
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
    expect(html(<RefreshButton running={false} lastAt={last} nextAt={null} problems={[]} now={NOW} onRefresh={noop} />)).not.toContain('下次自动刷新')
  })
  it('有课需要处理时，「N 门课需要处理」上也显示下一次自动刷新；推迟时显示在等什么', () => {
    const last = '2026-10-16T10:32:00+08:00'
    const problems = [{ courseId: 'Kevinnb66699__2026-AIM', courseName: '2026-AIM', kind: 'error' as const, message: '同步失败：网络错误' }]
    const out = html(<RefreshButton running={false} lastAt={last} nextAt="2026-10-16T11:02:00+08:00" problems={problems} now={NOW} onRefresh={noop} />)
    expect(out).toContain('1 门课需要处理')
    expect(out).toContain('title="1 门课需要处理 · 下次自动刷新 11:02"')
    const waiting = '没联网，联网后再自动刷新'
    const next = { nextAt: '2026-10-16T11:02:00+08:00', nextWaiting: waiting }
    for (const list of [problems, []]) {
      const out = html(<RefreshButton running={false} lastAt={last} {...next} problems={list} now={NOW} onRefresh={noop} />)
      expect(out).toContain(list.length ? `title="1 门课需要处理 · ${waiting}"` : `title="${waiting}"`)
      expect(out).not.toContain('11:02')
    }
  })
  it('顶栏挤时只剩图标的刷新按钮：悬停看上次、下次刷新或同步进度', () => {
    const last = '2026-10-16T10:32:00+08:00'
    expect(html(<RefreshButton running={false} lastAt={last} nextAt="2026-10-16T11:02:00+08:00" problems={[]} now={NOW} onRefresh={noop} />)).toContain(
      'title="上次刷新 10:32 · 下次自动刷新 11:02"'
    )
    expect(html(<RefreshButton running={false} lastAt={null} problems={[]} now={NOW} onRefresh={noop} />)).toContain('title="还没有刷新过"')
    const busy = html(<RefreshButton running progress={{ done: 3, total: 5 }} lastAt={last} nextAt="2026-10-16T11:02:00+08:00" problems={[]} now={NOW} onRefresh={noop} />)
    expect(busy).toContain('title="正在同步 3/5 门课"')
    expect(busy).not.toContain('11:02')
  })
})

describe('ReminderSection', () => {
  it('开着但一个提前量都没选：标题徽标说清楚，不说「已关闭」', () => {
    const r = (enabled: boolean, leadMinutes: number[]): string =>
      html(<ReminderSection reminders={{ enabled, leadMinutes }} onChange={async () => true} onTest={async () => null} />)
    expect(r(true, [1440])).toContain('已开启')
    expect(r(false, [1440])).toContain('已关闭')
    expect(r(true, [])).toContain('没选提前量')
    expect(r(true, [])).not.toContain('已关闭')
    // 备忘的提醒不归这个开关管
    expect(r(false, [1440])).toContain('备忘录里给备忘设的提醒不受这个开关影响')
  })
})

describe('备忘录：MemoChecklist / MemoRow / MemoDetails', () => {
  const memo: Memo = {
    id: 'm1',
    title: '问助教实验数据',
    content: '第 3 题的数据\n周五之前',
    done: false,
    createdAt: '2026-10-16T09:00:00+08:00',
    updatedAt: '2026-10-16T09:00:00+08:00',
    remindAt: '2026-10-17T20:00:00+08:00'
  }
  const row = (m: Memo, extra: Partial<React.ComponentProps<typeof MemoRow>> = {}): string =>
    plain(
      html(
        <MemoRow
          memo={m}
          title={m.title}
          notes={m.content}
          now={NOW}
          detailsOpen={false}
          images={[]}
          dropHandlers={{}}
          inputRef={noop}
          checkRef={noop}
          onTitleChange={noop}
          onTitleKeyDown={noop}
          onTitleBlur={noop}
          onTitlePaste={noop}
          onToggleDone={noop}
          onOpenImage={noop}
          onAddImage={noop}
          onDetailsOpenChange={noop}
          onDetailsClose={noop}
          onNotesChange={noop}
          onRemindChange={noop}
          onDelete={noop}
          {...extra}
        />
      )
    )
  const details = (m: Memo, extra: Partial<React.ComponentProps<typeof MemoDetails>> = {}): string =>
    plain(html(<MemoDetails memo={m} notes={m.content} now={NOW} onNotesChange={noop} onRemindChange={noop} onAddImage={noop} onDelete={noop} onClose={noop} {...extra} />))

  it('一组：一行一条，最下面一行直接打字新建；「已完成」那一组没有新建的一行；自动排序时已完成的在新建那一行下面', () => {
    const line = { value: '', inputRef: noop, onChange: noop, onKeyDown: noop, onBlur: noop, onPaste: noop }
    const out = html(
      <MemoChecklist label="备忘" newLine={line}>
        <span>一条</span>
      </MemoChecklist>
    )
    expect(out).toMatch(/role="list" aria-label="备忘"[^>]*><span>一条<\/span><\/div>/)
    expect(out).toMatch(/<textarea[^>]*aria-label="新建备忘"[^>]*placeholder="新建备忘…"/)
    // 上面的备忘挪到下面去时，新建那一行跟着滑
    expect(out).toContain('data-motion-key="new"')
    expect(out).not.toContain('已完成的备忘')
    expect(html(<MemoChecklist label="已完成的备忘">{null}</MemoChecklist>)).not.toContain('新建备忘')
    const sorted = html(
      <MemoChecklist label="备忘" newLine={line} after={{ label: '已完成的备忘', children: <span>完成的一条</span> }}>
        <span>一条</span>
      </MemoChecklist>
    )
    expect(sorted).toMatch(/aria-label="备忘"[^>]*><span>一条<\/span>[\s\S]*aria-label="新建备忘"[\s\S]*role="list" aria-label="已完成的备忘"[^>]*><span>完成的一条<\/span>/)
  })

  it('图片：标题下面一排缩略图（按加的先后，点了看大图），已完成的也有；右边「添加图片」；拖着文件经过时这一行有标记', () => {
    const images = [
      { name: 'a.png', url: 'hwfile://memo/m1/a.png' },
      { name: 'b.jpg', url: 'hwfile://memo/m1/b.jpg' }
    ]
    const out = row(memo, { images })
    expect(out).toMatch(/role="group" aria-label="图片"/)
    expect(out).toMatch(/aria-label="图片 1"[^>]*><img src="hwfile:\/\/memo\/m1\/a.png"[^>]*><\/button><button[^>]*aria-label="图片 2"[^>]*><img src="hwfile:\/\/memo\/m1\/b.jpg"/)
    expect(out).toContain('aria-label="添加图片"')
    expect(row({ ...memo, done: true }, { images })).toContain('aria-label="图片 2"')
    expect(row(memo)).not.toContain('aria-label="图片"')
    expect(row(memo, { dropping: true })).toMatch(/class="[^"]*dropInto/)
    expect(row(memo)).not.toMatch(/dropInto/)
    expect(row(memo)).toContain('data-motion-key="m1"')
  })

  it('一条：圆形的勾、直接能改的标题、提醒时间的小标签、备注的第一行、ⓘ；没被提醒打开不高亮', () => {
    const out = row(memo)
    expect(out).toContain('id="memo-m1"')
    expect(out).toMatch(/role="listitem" aria-label="问助教实验数据"/)
    expect(out).toMatch(/role="checkbox" aria-checked="false" aria-label="完成"[^>]*><\/button>/)
    expect(out).toMatch(/<textarea[^>]*aria-label="标题"[^>]*>问助教实验数据<\/textarea>/)
    expect(out).toContain('10月17日 周六 20:00 提醒')
    expect(out).toMatch(/<span class="[^"]*notes[^"]*">第 3 题的数据\n周五之前<\/span>/)
    expect(out).toContain('aria-label="备注和提醒"')
    // 没打开弹层：弹层里的东西不在
    expect(out).not.toContain('删除')
    expect(out).not.toContain('data-highlighted')
    // 正在改的标题、备注：显示正在改的
    expect(row(memo, { title: '问助教要实验数据', notes: '新的备注' })).toMatch(/>问助教要实验数据<\/textarea>[\s\S]*>新的备注</)
  })

  it('完成了（实心的勾、不提醒）/ 已提醒 / 当时已完成没有提醒 / 没有提醒和备注 / 点提醒打开的高亮', () => {
    const done = row({ ...memo, done: true })
    expect(done).toMatch(/role="checkbox" aria-checked="true" aria-label="完成"[^>]*><svg/)
    expect(done).toContain('已完成，不提醒')
    expect(row({ ...memo, remindedFor: '2026-10-17T12:00:00.000Z', remindAt: '2026-10-17T12:00:00.000Z' })).toContain('10月17日 周六 20:00 已提醒')
    // 到点时已完成（没发通知），后来取消完成了：照实说，不说「已提醒」
    const skipped = { ...memo, remindedFor: '2026-10-17T12:00:00.000Z', remindAt: '2026-10-17T12:00:00.000Z', remindSkipped: true }
    expect(row(skipped)).toContain('10月17日 周六 20:00 已过（当时已完成，没有提醒）')
    expect(row(skipped)).not.toContain('已提醒')
    expect(row({ ...skipped, done: true })).toContain('已完成，不提醒')
    const bare = row({ ...memo, content: '', remindAt: null })
    expect(bare).not.toMatch(/class="[^"]*(remind|notes|meta)/)
    expect(row(memo, { highlighted: true })).toContain('data-highlighted="true"')
  })

  it('ⓘ 弹层：备注、提醒时间、添加图片、删除，搬自作业备忘的才有「打开作业」；选了已经过了的时间说马上提醒', () => {
    const out = details(memo)
    expect(out).toMatch(/<textarea[^>]*aria-label="备注"[^>]*>第 3 题的数据\n周五之前<\/textarea>/)
    expect(out).toContain('value="2026-10-17 20:00"')
    expect(out).toContain('添加图片')
    expect(out).toContain('删除')
    expect(out).toContain('到了提醒时间会发一条系统通知')
    expect(out).not.toContain('打开作业')
    expect(details(memo, { onOpenAssignment: noop })).toContain('打开作业')
    const passed = { ...memo, remindAt: '2026-10-16T10:30:00+08:00' }
    expect(details(passed)).toContain('这个时间已经过了，马上提醒。')
    // 提醒过了 / 已完成的：不说马上提醒
    expect(details({ ...passed, remindedFor: passed.remindAt })).not.toContain('马上提醒')
    expect(details({ ...passed, done: true })).not.toContain('马上提醒')
    expect(details({ ...memo, remindAt: null })).toContain('placeholder="提醒时间（可以不设）"')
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
    const ok = html(<SubmitPanel {...base} phase="success" resultSha="a1b2c3d" />)
    expect(ok).toContain('a1b2c3d')
    // 不传 onOpenWeb / onOpenCommit：没有「在 GitHub 上查看」，sha 只是文字
    expect(ok).not.toContain('在 GitHub 上查看')
    expect(ok).not.toMatch(/<button[^>]*>a1b2c3d/)
    const failed = html(<SubmitPanel {...base} phase="failed" pushError="网络超时" onShowDetail={noop} />)
    expect(failed).toContain('已经提交在这台电脑上，但没能推送到 GitHub：网络超时')
    expect(failed).toContain('改动不会丢，但老师还看不到。网络恢复后点「重试推送」就行。')
    const conflict = html(<SubmitPanel {...base} inConflict onGoConflict={noop} />)
    expect(conflict).toContain('这门课有未解决的冲突')
    expect(conflict).toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*class="ant-btn-icon"/)
  })
  it('推送成功：「在 GitHub 上查看」打开作业文件夹，sha 打开这次提交', () => {
    const out = html(<SubmitPanel {...base} phase="success" resultSha="a1b2c3d" onOpenWeb={noop} onOpenCommit={noop} />)
    expect(out).toContain('已提交到你的作业库')
    expect(out).toContain('在 GitHub 上查看')
    expect(out).toMatch(/<button[^>]*title="在 GitHub 上查看这次提交"[^>]*>a1b2c3d<\/button>/)
    // 只重试推送（没有新提交）：没有 sha，仍然可以去 GitHub 看
    const pushOnly = plain(html(<SubmitPanel {...base} phase="success" resultSha={null} onOpenWeb={noop} />))
    expect(pushOnly).toContain('刚刚')
    expect(pushOnly).toContain('在 GitHub 上查看')
    expect(pushOnly).not.toContain('这次提交')
  })
  it('有没推送的提交：说清楚只在这台电脑上、老师看不到、点哪里', () => {
    const one = plain(html(<SubmitPanel {...base} unpushedCount={1} lastPushError="网络超时" onShowDetail={noop} />))
    expect(one).toContain('有 1 次提交还没推送到 GitHub')
    expect(one).toContain('上次推送失败：网络超时。这次提交现在只在这台电脑上，老师还看不到。点「重试推送」上传到你的作业库。')
    expect(one).toContain('重试推送')
    expect(one).not.toContain('保存在这台电脑上')
    const two = plain(html(<SubmitPanel {...base} unpushedCount={2} />))
    expect(two).toContain('有 2 次提交还没推送到 GitHub')
    expect(two).toContain('这些提交现在只在这台电脑上')
    expect(two).not.toContain('上次推送失败')
    // 没推送的提交不是这个作业的：不说是「这次提交」老师看不到
    const elsewhere = plain(html(<SubmitPanel {...base} unpushedCount={1} unpushedElsewhere />))
    expect(elsewhere).toContain('这门课还有这次提交不在这个作业里，只在这台电脑上、老师还看不到；点「重试推送」会一起上传。')
    expect(elsewhere).not.toContain('这次提交现在只在这台电脑上')
  })
  it('仓库根目录的 .gitignore（忽略规则）：和作业的改动放在一组，后面说明会一起提交', () => {
    const rules: ChangedFile = { path: '.gitignore', status: 'modified', inAssignment: false, ignoreRules: true }
    const out = plain(html(<SubmitPanel {...base} files={[...files, rules]} selected={[...base.selected, '.gitignore']} />))
    expect(out).toContain('忽略规则，会和作业一起提交')
    expect(out).toContain('已选 3 / 4')
    expect(out).toContain('aria-label="选择 .gitignore"')
    expect(out).not.toContain('aria-label="作业文件夹外的改动"')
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
  it('合并作业库的提交（刷新时合并老师推上来的评语等）不说成合并课程更新', () => {
    const merge = (subject: string): CommitInfo => ({ ...commits[0], sha: 'c'.repeat(40), subject, isMerge: true, files: [] })
    const origin = html(<HistoryTimeline commits={[merge('合并远端作业库的提交（origin/main）')]} now={NOW} onRevert={noop} />)
    expect(origin).toContain('合并作业库的提交')
    expect(origin).not.toContain('合并课程更新')
    expect(html(<HistoryTimeline commits={[merge('合并课程库更新（upstream/main）')]} now={NOW} onRevert={noop} />)).toContain('合并课程更新')
  })
})

describe('冲突页文案：合并的是作业库', () => {
  it('右边那一栏说是作业库上的内容（老师的批注等），不像是你在别处提交的', () => {
    expect(conflictLabels({ kind: 'merge', source: 'origin' }).incomingCaption).toBe('作业库上的内容（比如老师的批注）')
    expect(conflictLabels({ kind: 'merge', source: 'upstream' }).incomingCaption).toBe('老师更新后的内容')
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

describe('课程卡片：本地还没交上去的改动', () => {
  const status = (patch: Partial<CourseStatus> = {}): CourseStatus => ({
    course: {
      id: 'Kevinnb66699__2026-PHY1',
      name: '物理 I',
      originUrl: 'https://github.com/Kevinnb66699/2026-PHY1.git',
      protocol: 'https',
      owner: 'Kevinnb66699',
      repo: '2026-PHY1',
      upstreamUrl: null,
      upstreamSource: null,
      branch: 'main',
      upstreamBranch: 'main',
      localPath: '/Users/kevin/repos/Kevinnb66699__2026-PHY1',
      addedAt: '2026-09-20T00:00:00.000Z'
    },
    state: { kind: 'ok' },
    lastSyncAt: null,
    unpushedCommits: 0,
    myUnpushedCommits: 0,
    behindUpstream: 0,
    behindOrigin: 0,
    dirtyFiles: 0,
    stashPending: false,
    ...patch
  })
  const card = (s: CourseStatus, localOpen = false): string =>
    plain(
      html(
        <CourseCard
          status={s}
          syncing={false}
          restoring={false}
          onSync={noop}
          onRestoreStash={noop}
          onReveal={noop}
          onEdit={noop}
          onRemove={noop}
          onResolveConflict={noop}
          onShowError={noop}
          onOpenUrl={noop}
          localOpen={localOpen}
          onToggleLocal={noop}
          localDetails={<div>展开的列表</div>}
        />
      )
    )

  it('说清楚是没提交还是没推送；合并进来、还没推送的老师的提交不提', () => {
    expect(card(status())).toContain('没有还没提交的改动')
    expect(card(status({ unpushedCommits: 3 }))).toContain('没有还没提交的改动')
    expect(card(status({ unpushedCommits: 3 }))).not.toContain('查看是哪些')
    const out = card(status({ dirtyFiles: 2, unpushedCommits: 3, myUnpushedCommits: 1 }))
    expect(out).toContain('有 2 个文件改了还没提交；1 次提交还没推送到 GitHub，老师还看不到')
    expect(out).not.toContain('未推送')
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*>查看是哪些/)
    expect(out).not.toContain('展开的列表')
  })
  it('定时刷新没合并的新提交：课程库的、作业库的（老师的评语等）都说，作业库的说明刷新时合并', () => {
    expect(card(status({ behindUpstream: 2 }))).toContain('课程库有 2 个新提交')
    const origin = card(status({ behindOrigin: 1 }))
    expect(origin).toContain('作业库有 1 个新提交')
    expect(origin).toContain('title="作业库里有新的提交（比如老师的评语），刷新时合并"')
    expect(card(status({ behindUpstream: 2, behindOrigin: 1 }))).toContain('课程库有 2 个、作业库有 1 个新提交')
    expect(card(status())).not.toContain('新提交')
  })
  it('「立即同步」的提示：作业库和课程库都拉取', () => {
    expect(card(status())).toContain('title="从作业库和课程库拉取最新内容"')
    expect(card(status({ behindOrigin: 1 }))).toContain('title="从作业库和课程库拉取最新内容"')
  })
  it('还有自动暂存的修改时，「查看是哪些」放在整句话（和恢复按钮）后面，不插在句子中间', () => {
    const out = card(status({ dirtyFiles: 2, stashPending: true }))
    expect(out).toMatch(/有 2 个文件改了还没提交；还有被自动暂存、尚未恢复的修改.*恢复暂存的修改.*查看是哪些/)
  })
  it('展开后显示列表；没下载到本地时没有「查看是哪些」', () => {
    const out = card(status({ dirtyFiles: 1 }), true)
    expect(out).toMatch(/<button[^>]*aria-expanded="true"[^>]*>收起/)
    expect(out).toContain('展开的列表')
    expect(card(status({ dirtyFiles: 1, state: { kind: 'not_cloned' } }), true)).not.toContain('展开的列表')
  })

  const data: LocalChanges = {
    files: [
      { path: 'assignment-04/答案.md', status: 'modified', dir: 'assignment-04' },
      { path: 'assignment-04/assets/图1.png', status: 'untracked', dir: 'assignment-04' },
      { path: 'assignment-04/old.md', status: 'deleted', dir: 'assignment-04' },
      { path: 'assignment-04/新名字.md', oldPath: 'assignment-04/旧名字.md', status: 'renamed', dir: 'assignment-04' },
      { path: 'notes.txt', status: 'untracked', dir: null }
    ],
    totalFiles: 42,
    commits: [{ sha: 'a'.repeat(40), shortSha: 'aaaaaaa', subject: '完成万有引力作业', date: '2026-10-15T21:12:00+08:00' }],
    totalCommits: 3,
    pushDir: 'assignment-04'
  }
  const list = (view: Parameters<typeof LocalChangesList>[0]['view']): string =>
    plain(html(<LocalChangesList view={view} onOpenFile={noop} onGoPush={noop} onRetry={noop} />))

  it('列出文件和状态，作业文件夹里的能点，多的显示「还有 N 个」；还没推送的提交和去推送', () => {
    const out = list({ loading: false, error: null, data })
    expect(out).toContain('改了还没提交的文件')
    expect(out).toMatch(/<button[^>]*title="在作业 assignment-04 里打开"[^>]*>.*?assignment-04\/答案\.md.*?已修改/)
    expect(out).toContain('新文件')
    expect(out).toContain('已删除')
    expect(out).toMatch(/assignment-04\/旧名字\.md → <\/span>assignment-04\/新名字\.md/)
    expect(out).toContain('已重命名')
    // 不在作业文件夹里的文件不能点
    expect(out).toMatch(/<div[^>]*title="不在作业文件夹里[^"]*"[^>]*>.*?notes\.txt/)
    expect(out).toContain('还有 37 个')
    expect(out).toContain('还没推送的提交')
    expect(out).toContain('完成万有引力作业')
    expect(out).toContain('还有 2 次')
    expect(out).toContain('这些提交只在这台电脑上，老师在 GitHub 上还看不到。')
    expect(out).toContain('去推送')
  })
  it('读取中 / 读失败可以重试 / 已经都交上去了', () => {
    expect(list({ loading: true, error: null, data: null })).toContain('正在读取…')
    const failed = list({ loading: false, error: '仓库损坏', data: null })
    expect(failed).toContain('读不出列表：仓库损坏')
    expect(failed).toContain('重试')
    expect(list({ loading: false, error: null, data: { files: [], totalFiles: 0, commits: [], totalCommits: 0, pushDir: null } })).toContain('现在没有还没提交或推送的改动了')
    // 这门课没有作业文件夹（应用里没有能推送的地方）：照实说，指去打开文件夹用终端推送，不给按钮
    const noDir = list({ loading: false, error: null, data: { ...data, totalFiles: 0, files: [], pushDir: null } })
    expect(noDir).toContain('这门课里没有作业文件夹，没法在应用里推送：可以点「打开文件夹」，在终端里用 git push 上传。')
    expect(noDir).not.toContain('任意一个作业')
    expect(noDir).not.toContain('去推送')
  })
  it('已经有列表时：重新读取中、读失败（可以重试）也显示出来，列表照旧', () => {
    const reloading = list({ loading: true, error: null, data })
    expect(reloading).toContain('正在读取…')
    expect(reloading).toContain('assignment-04/答案.md')
    const failed = list({ loading: false, error: '仓库损坏', data })
    expect(failed).toContain('读不出最新的列表（下面的可能已经过时）：仓库损坏')
    expect(failed).toMatch(/仓库损坏.*重试/)
    expect(failed).toContain('assignment-04/答案.md')
    expect(failed).not.toContain('正在读取…')
    expect(list({ loading: false, error: null, data })).not.toMatch(/正在读取…|读不出/)
  })
  it('有冲突还没解决时：提示先去解决冲突，而不是去提交', () => {
    const out = plain(html(<LocalChangesList view={{ loading: false, error: null, data }} inConflict onOpenFile={noop} onGoPush={noop} onRetry={noop} />))
    expect(out).toContain('这门课有冲突还没解决，先点右上角的「去解决」，处理完才能提交。')
    expect(out).not.toContain('「提交并推送」')
    expect(list({ loading: false, error: null, data })).toContain('在作业的「提交」里点「提交并推送」，老师才能看到。')
  })
})
