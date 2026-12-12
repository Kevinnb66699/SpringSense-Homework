// 手动作业在作业库里的文件夹（#18）：卡片上的「打开」和提交状态、工作区里不能 AI 检查的说明（试渲染，按北京时间断言）
declare const process: { env: Record<string, string | undefined> }
process.env.TZ = 'Asia/Shanghai'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConfigProvider } from 'antd'
import { manualCards, MANUAL_NO_AI_CHECK, type ManualAssignment } from '@shared/manualAssignments'
import AiCheckPanel from '../../src/renderer/src/components/workspace/AiCheckPanel'
import { sendList } from '../../src/renderer/src/hooks/aiCheckFiles'
import ManualAssignmentCard from '../../src/renderer/src/ui/ManualAssignmentCard'
import { latestManualCards } from '../../src/renderer/src/store/teacherFeedback'
import { lightTheme } from '../../src/renderer/src/theme'

const NOW = new Date('2026-10-26T09:00:00+08:00')
const noop = (): void => {}
const html = (node: React.ReactNode): string => renderToStaticMarkup(<ConfigProvider theme={lightTheme}>{node}</ConfigProvider>).replace(/<!-- -->/g, '')

const item: ManualAssignment = {
  id: 'm-1',
  title: '每周物理练习',
  note: '',
  courseId: 'student__2026-PHY1',
  schedule: { kind: 'weekly', weekdays: [4], time: '21:00' },
  since: '2026-10-26T01:00:00.000Z',
  done: {},
  folder: { courseId: 'student__2026-PHY1', dir: '每周物理练习', created: true },
  createdAt: '2026-10-26T01:00:00.000Z',
  updatedAt: '2026-10-26T01:00:00.000Z'
}
const card = manualCards(item, NOW)[0]

describe('ManualAssignmentCard：作业库里的文件夹', () => {
  it('能打开时有「打开」，建好了显示提交状态；「完成」照样在', () => {
    const out = html(
      <ManualAssignmentCard card={card} now={NOW} canOpen folder={{ status: 'submitted', changedFiles: 0, lastSubmittedAt: '2026-10-26T08:30:00+08:00' }} onAction={noop} />
    )
    expect(out).toContain('aria-label="打开「每周物理练习」在作业库里的文件夹"')
    expect(out).toContain('已提交 · 08:30')
    expect(out).toMatch(/aria-label="完成「每周物理练习」.+截止的这一期"/)
    const editing = html(<ManualAssignmentCard card={card} now={NOW} canOpen folder={{ status: 'editing', changedFiles: 1, lastSubmittedAt: null }} onAction={noop} />)
    expect(editing).toContain('编辑中 · 1 个文件未提交')
  })

  it('不能打开（不属于任何课、课不在了、还没下载）：没有「打开」和提交状态', () => {
    const out = html(<ManualAssignmentCard card={card} now={NOW} onAction={noop} />)
    expect(out).not.toContain('在作业库里的文件夹')
    expect(out).not.toContain('已提交')
    // 整张卡也不能点：标题里没有按钮
    expect(out).toMatch(/<h3 class="[^"]*title[^"]*">每周物理练习<\/h3>/)
  })

  it('能打开时整张卡都能点（#33）：标题是铺满卡片的按钮，名字就是标题（不加 aria-label）', () => {
    const out = html(<ManualAssignmentCard card={card} now={NOW} canOpen onAction={noop} />)
    expect(out).toMatch(/<h3 class="[^"]*title[^"]*"><button type="button" class="[^"]*open[^"]*">每周物理练习<\/button><\/h3>/)
  })

  it('文件夹是每一期共用的：历史里的（完成了的、没完成的）不显示提交状态，进行中的（包括已截止的）才显示', () => {
    // 10-01 起每周四：10-29 这一期、10-22 已截止、10-15 完成了、10-08 和 10-01 没完成
    const cards = manualCards({ ...item, since: '2026-09-30T00:00:00+08:00', done: { '2026-10-15T21:00': '2026-10-15T20:00:00+08:00' } }, NOW)
    expect(cards.map((c) => c.state)).toEqual(['current', 'overdue', 'done', 'missed', 'missed'])
    const folder = { status: 'editing' as const, changedFiles: 1, lastSubmittedAt: null }
    for (const c of cards) {
      const out = html(<ManualAssignmentCard card={c} now={NOW} canOpen folder={folder} onAction={noop} />)
      if (c.category === 'ongoing') expect(out).toContain('编辑中 · 1 个文件未提交')
      else expect(out).not.toContain('编辑中')
    }
  })
})

describe('ManualAssignmentCard：老师在作业库里这个文件夹放的评语', () => {
  it('有没看过的是「新评语」，都看过了是「评语」（读屏时带上作业名）；没有评语、没有打开评语的办法时不显示', () => {
    const tag = (feedback: { fresh: boolean; count: number; unseen: number } | null, canView = true): string =>
      html(<ManualAssignmentCard card={card} now={NOW} canOpen feedback={feedback} onOpenFeedback={canView ? noop : undefined} onAction={noop} />)
    expect(tag({ fresh: true, count: 1, unseen: 1 })).toContain('aria-label="新评语：每周物理练习"')
    expect(tag({ fresh: true, count: 1, unseen: 1 })).toMatch(/class="[^"]*feedbackNew/)
    expect(tag({ fresh: false, count: 1, unseen: 0 })).toContain('aria-label="评语：每周物理练习"')
    expect(tag({ fresh: false, count: 1, unseen: 0 })).not.toMatch(/class="[^"]*feedbackNew/)
    expect(tag(null)).not.toContain('评语')
    expect(tag({ fresh: true, count: 1, unseen: 1 }, false)).not.toContain('评语')
  })

  it('文件夹每一期共用：评语只标在每个作业最新的一张卡片上（这一期，没有就是最近的一期）', () => {
    const weekly = manualCards({ ...item, since: '2026-09-30T00:00:00+08:00', done: { '2026-10-15T21:00': '2026-10-15T20:00:00+08:00' } }, NOW)
    // 已经完成了的一次性作业：只有一张（在历史里）
    const deadline = '2026-10-20T21:00:00+08:00'
    const once = manualCards({ ...item, id: 'm-2', schedule: { kind: 'once', deadline }, done: { [new Date(deadline).toISOString()]: '2026-10-20T20:00:00+08:00' } }, NOW)
    expect(once.map((c) => c.category)).toEqual(['history'])
    expect(weekly.map((c) => c.state)).toEqual(['current', 'overdue', 'done', 'missed', 'missed'])
    expect([...latestManualCards([...weekly, ...once])]).toEqual([weekly[0].key, once[0].key])
  })
})

describe('AiCheckPanel：不能 AI 检查', () => {
  it('只显示原因，没有「开始检查」和要发送的内容', () => {
    const out = html(
      <AiCheckPanel
        dir="每周物理练习"
        preview={null}
        list={sendList(null, '每周物理练习')}
        previewLoading={false}
        previewError={null}
        running={false}
        result={null}
        error={null}
        unavailable={MANUAL_NO_AI_CHECK}
        onStart={noop}
        onCancel={noop}
        onFileChecked={noop}
        onFolderChecked={noop}
        onOpenFile={noop}
        onConfigureAi={noop}
      />
    )
    expect(out).toContain('这份作业不能用 AI 检查')
    expect(out).toContain(MANUAL_NO_AI_CHECK)
    expect(out).not.toContain('开始检查')
    expect(out).not.toContain('会发送的内容')
  })
})
