import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Empty, Spin, Tabs } from 'antd'
import type { AssignmentInfo, AssignmentOverride } from '@shared/types'
import AssignmentCard, { type AssignmentCardAction } from '../components/AssignmentCard'
import OnboardingChecklist from '../components/OnboardingChecklist'
import CourseBanners from '../components/dashboard/CourseBanners'
import DashboardFilters from '../components/dashboard/DashboardFilters'
import DeadlineModal from '../components/dashboard/DeadlineModal'
import { useSyncCourse } from '../components/courses/useSyncCourse'
import { api, ApiError } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAssignments } from '../store/assignments'
import { useCourses } from '../store/courses'
import { useSettings } from '../store/settings'

/**
 * AssignmentInfo 里没有原始 override，按当前值还原：手动截止时间看 deadlineSource，
 * hidden 只在与默认值（!isAssignment）不同时写入，archived 只在为 true 时写入；title 不提供编辑。
 */
function currentOverride(a: AssignmentInfo): AssignmentOverride {
  const o: AssignmentOverride = {}
  if (a.deadlineSource === 'manual') o.deadline = a.deadline
  if (a.hidden !== !a.isAssignment) o.hidden = a.hidden
  if (a.archived) o.archived = true
  return o
}

export default function DashboardPage(): React.JSX.Element {
  const navigate = useNavigate()
  const fb = useFeedback()
  const syncCourse = useSyncCourse()
  const { items, loaded, error, filter, setFilter, upsert, load } = useAssignments()
  const { statuses, loaded: coursesLoaded, error: coursesError, syncing } = useCourses()
  const view = useSettings((s) => s.view)
  const [editing, setEditing] = useState<AssignmentInfo | null>(null)
  const [extracting, setExtracting] = useState<string[]>([])

  if (coursesLoaded && !coursesError && statuses.length === 0) {
    return (
      <OnboardingChecklist
        githubLogin={view?.github.login ?? null}
        hasCourses={false}
        deepseekConfigured={!!view?.deepseek.hasKey}
        onConnectGithub={() => navigate('/settings')}
        onAddCourse={() => navigate('/courses', { state: { openAdd: true } })}
        onConfigureDeepseek={() => navigate('/settings')}
      />
    )
  }

  const save = async (a: AssignmentInfo, override: AssignmentOverride, done: string): Promise<boolean> => {
    try {
      upsert(await api.assignments.setOverride(a.key, override))
      fb.success(done)
      return true
    } catch (err) {
      fb.error(err)
      return false
    }
  }

  const reextract = async (a: AssignmentInfo): Promise<void> => {
    setExtracting((ks) => [...ks, a.key])
    try {
      upsert(await api.assignments.reextract(a.key))
      fb.success('已重新提取')
    } catch (err) {
      fb.error(err, '重新提取失败')
    } finally {
      setExtracting((ks) => ks.filter((k) => k !== a.key))
    }
  }

  const onAction = (a: AssignmentInfo, action: AssignmentCardAction): void => {
    const o = currentOverride(a)
    switch (action) {
      case 'editDeadline':
        setEditing(a)
        break
      case 'clearDeadline':
        delete o.deadline
        void save(a, o, '已清除手动设置的截止时间')
        break
      case 'reextract':
        void reextract(a)
        break
      case 'toggleArchived':
        if (a.archived) delete o.archived
        else o.archived = true
        void save(a, o, a.archived ? '已取消归档' : '已归档')
        break
      case 'toggleHidden': {
        const hidden = !a.hidden
        if (hidden === !a.isAssignment) delete o.hidden
        else o.hidden = hidden
        void save(a, o, hidden ? '已隐藏，打开"显示已隐藏的项目"可以找回' : '已恢复显示')
        break
      }
    }
  }

  // 已移除课程的筛选项忽略
  const courseIds = filter.courseIds.filter((id) => statuses.some((s) => s.course.id === id))
  const visible = items.filter(
    (a) => (filter.showHidden || !a.hidden) && (courseIds.length === 0 || courseIds.includes(a.courseId))
  )
  const ongoing = visible.filter((a) => a.category === 'ongoing')
  const history = visible.filter((a) => a.category === 'history')
  const shown = filter.tab === 'ongoing' ? ongoing : history

  return (
    <>
      <CourseBanners
        statuses={statuses}
        syncing={syncing}
        onResolve={(id) => navigate(`/conflicts/${encodeURIComponent(id)}`)}
        onRetry={(id) => void syncCourse(id)}
        onShowDetail={(s) => {
          if (s.state.kind === 'error') fb.error(new ApiError(s.state.message, s.state.detail), '同步失败')
        }}
      />
      <Tabs
        activeKey={filter.tab}
        onChange={(k) => setFilter({ tab: k as 'ongoing' | 'history' })}
        items={[
          { key: 'ongoing', label: `进行中 (${ongoing.length})` },
          { key: 'history', label: `历史作业 (${history.length})` }
        ]}
        tabBarExtraContent={
          <DashboardFilters
            courses={statuses.map((s) => ({ id: s.course.id, name: s.course.name }))}
            selected={courseIds}
            showHidden={filter.showHidden}
            onSelectedChange={(ids) => setFilter({ courseIds: ids })}
            onShowHiddenChange={(showHidden) => setFilter({ showHidden })}
          />
        }
      />
      {error && (
        <Alert
          type="error"
          showIcon
          title={`读取作业列表失败：${error}`}
          action={<Button size="small" onClick={() => void load()}>重试</Button>}
          style={{ marginBottom: 16 }}
        />
      )}
      {!loaded ? (
        <Spin style={{ display: 'block', margin: '80px auto' }} />
      ) : shown.length === 0 ? (
        <Empty style={{ marginTop: 80 }} description={filter.tab === 'ongoing' ? '没有进行中的作业' : '没有历史作业'} />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 }}>
          {shown.map((a) => (
            <AssignmentCard
              key={a.key}
              item={a}
              canReextract={!!view?.deepseek.hasKey}
              extracting={extracting.includes(a.key)}
              onOpen={() => navigate(`/assignment/${encodeURIComponent(a.courseId)}/${encodeURIComponent(a.dir)}`)}
              onAction={(action) => onAction(a, action)}
            />
          ))}
        </div>
      )}
      {editing && (
        <DeadlineModal
          subject={`${editing.courseName} · ${editing.title}`}
          initial={editing.deadline}
          onCancel={() => setEditing(null)}
          onOk={async (deadline) => {
            if (await save(editing, { ...currentOverride(editing), deadline }, '截止时间已更新')) setEditing(null)
          }}
        />
      )}
    </>
  )
}
