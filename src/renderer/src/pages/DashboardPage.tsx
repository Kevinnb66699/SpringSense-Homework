import { githubConnection } from '../lib/connection'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AssignmentInfo, AssignmentOverride } from '@shared/types'
import AssignmentCard, { type AssignmentCardAction } from '../ui/AssignmentCard'
import { courseCode } from '../ui/courseColors'
import { useNow } from '../ui/useNow'
import ClassmatesModal from '../components/dashboard/ClassmatesModal'
import CourseBanners from '../components/dashboard/CourseBanners'
import DashboardFilters from '../components/dashboard/DashboardFilters'
import { CardGridSkeleton, EmptyAssignments } from '../components/dashboard/DashboardStates'
import DeadlineModal from '../components/dashboard/DeadlineModal'
import EstimateModal from '../components/dashboard/EstimateModal'
import MemoModal from '../components/dashboard/MemoModal'
import OnboardingChecklist from '../components/dashboard/OnboardingChecklist'
import { useRestoreStash, useSyncCourse } from '../components/courses/useSyncCourse'
import { useMemoEditor } from '../hooks/useMemoEditor'
import { useClassmateViewer } from '../hooks/useClassmateViewer'
import { api, ApiError } from '../lib/api'
import { openErrorDetail, useFeedback } from '../lib/feedback'
import { useAssignments } from '../store/assignments'
import { cardClassmates, classmatesFor, useClassmates } from '../store/classmates'
import { useCourses } from '../store/courses'
import { useRefresh } from '../store/refresh'
import { useSettings } from '../store/settings'
import styles from '../components/dashboard/DashboardPage.module.css'

/** 同学的提交情况多久重新看一次缓存（过期的主进程会在后台重新查） */
const CLASSMATES_POLL_MS = 5 * 60_000

export default function DashboardPage(): React.JSX.Element {
  const navigate = useNavigate()
  const fb = useFeedback()
  const now = useNow()
  const syncCourse = useSyncCourse()
  const restoreStash = useRestoreStash()
  const { items, loaded, error, filter, setFilter, upsert, load } = useAssignments()
  const { statuses, loaded: coursesLoaded, error: coursesError, syncing, restoring } = useCourses()
  const view = useSettings((s) => s.view)
  const refreshing = useRefresh((s) => s.state.running)
  const [editing, setEditing] = useState<AssignmentInfo | null>(null)
  const [estimating, setEstimating] = useState<AssignmentInfo | null>(null)
  const [extracting, setExtracting] = useState<string[]>([])
  const memo = useMemoEditor(upsert)
  const classmates = useClassmates((s) => s.byCourse)
  const classmatesRefreshing = useClassmates((s) => s.refreshing > 0)
  // 正在看哪个作业的同学提交情况
  const [peers, setPeers] = useState<AssignmentInfo | null>(null)
  const viewer = useClassmateViewer(peers && { courseId: peers.courseId, dir: peers.dir })
  const peersInfo = peers ? classmatesFor(classmates[peers.courseId], peers.dir) : null

  // 打开看板时、之后每 5 分钟看一次：过期的在后台重新查，不卡住看板
  useEffect(() => {
    void useClassmates.getState().load()
    const timer = setInterval(() => void useClassmates.getState().load(), CLASSMATES_POLL_MS)
    return () => clearInterval(timer)
  }, [])

  if (coursesLoaded && !coursesError && statuses.length === 0) {
    return (
      <OnboardingChecklist
        github={githubConnection(view)}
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
      fb.error(err, '保存失败')
      return false
    }
  }

  const saveEstimate = async (a: AssignmentInfo, minutes: number | null, done: string): Promise<boolean> => {
    try {
      upsert(await api.assignments.setEstimate(a.key, minutes))
      fb.success(done)
      return true
    } catch (err) {
      fb.error(err, '保存失败')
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

  const onAction = (action: AssignmentCardAction, a: AssignmentInfo): void => {
    // setOverride 是整体替换：在当前的手动设置上修改
    const o: AssignmentOverride = { ...a.override }
    switch (action) {
      case 'editDeadline':
        setEditing(a)
        break
      case 'clearDeadline':
        delete o.deadline
        void save(a, o, '已清除手动设置的截止时间')
        break
      case 'editMemo':
        memo.open(a)
        break
      case 'editEstimate':
        setEstimating(a)
        break
      case 'clearEstimate':
        void saveEstimate(a, null, a.time.aiMinutes !== null ? '已清除，改回 AI 的预计' : '已清除你的预计用时')
        break
      case 'reextract':
        void reextract(a)
        break
      case 'toggleArchived':
        if (a.archived) delete o.archived
        else o.archived = true
        void save(a, o, a.archived ? '已取消归档' : '已归档，可以在「历史作业」里找到')
        break
      case 'toggleHidden': {
        const hidden = !a.hidden
        if (hidden === !a.isAssignment) delete o.hidden
        else o.hidden = hidden
        void save(a, o, hidden ? '已隐藏，打开「显示已隐藏的项目」可以找回' : '已恢复显示')
        break
      }
    }
  }

  // 已移除课程的筛选项忽略
  const courseIds = filter.courseIds.filter((id) => statuses.some((s) => s.course.id === id))
  const inFilter = items.filter((a) => courseIds.length === 0 || courseIds.includes(a.courseId))
  const inTab = (tab: 'ongoing' | 'history'): AssignmentInfo[] => inFilter.filter((a) => a.category === tab)
  const counts = { ongoing: inTab('ongoing').filter((a) => !a.hidden).length, history: inTab('history').filter((a) => !a.hidden).length }
  const current = inTab(filter.tab)
  const hidden = current.filter((a) => a.hidden)
  // 已隐藏的排在最后（列表本身已按截止时间排好）
  const shown = [...current.filter((a) => !a.hidden), ...(filter.showHidden ? hidden : [])]

  const showSyncDetail = (courseId: string): void => {
    const s = statuses.find((x) => x.course.id === courseId)
    if (s?.state.kind !== 'error') return
    openErrorDetail(new ApiError(s.state.message, s.state.detail), '同步失败', {
      courseId,
      courseName: s.course.name,
      context: s.course.name,
      retry: { label: '重试同步', onClick: () => syncCourse(courseId) }
    })
  }

  return (
    <div className={styles.page}>
      <DashboardFilters
        tab={filter.tab}
        counts={loaded ? counts : null}
        courses={statuses.map((s) => ({ id: s.course.id, name: s.course.name }))}
        selected={courseIds}
        showHidden={filter.showHidden}
        hiddenCount={hidden.length}
        onTabChange={(tab) => setFilter({ tab })}
        onSelectedChange={(ids) => setFilter({ courseIds: ids })}
        onShowHiddenChange={(showHidden) => setFilter({ showHidden })}
      />
      <CourseBanners
        statuses={statuses}
        syncing={syncing}
        restoring={restoring}
        onResolve={(id) => navigate(`/conflicts/${encodeURIComponent(id)}`)}
        onRetry={(id) => void syncCourse(id)}
        onRestoreStash={(id) => void restoreStash(id)}
        onShowDetail={(s) => showSyncDetail(s.course.id)}
      />
      {error && (
        <div className={styles.loadError} role="alert">
          <span>读取作业列表失败：{error}</span>
          <button type="button" className={styles.loadRetry} onClick={() => void load()}>
            重试
          </button>
        </div>
      )}
      {!loaded ? (
        <CardGridSkeleton />
      ) : shown.length === 0 ? (
        // 刷新中先别说"没有作业"，新作业可能马上就拉下来
        refreshing && items.length === 0 ? (
          <CardGridSkeleton count={3} />
        ) : (
          <EmptyAssignments tab={filter.tab} filtered={courseIds.map(courseCode)} onShowAll={() => setFilter({ courseIds: [] })} />
        )
      ) : (
        <div className={styles.grid}>
          {shown.map((a) => (
            <AssignmentCard
              key={a.key}
              item={a}
              now={now}
              canReextract={!!view?.deepseek.hasKey}
              extracting={extracting.includes(a.key)}
              onOpen={() => navigate(`/assignment/${encodeURIComponent(a.courseId)}/${encodeURIComponent(a.dir)}`)}
              onAction={onAction}
              onConfigureAi={() => navigate('/settings')}
              classmates={cardClassmates(classmatesFor(classmates[a.courseId], a.dir))}
              onOpenClassmates={setPeers}
            />
          ))}
        </div>
      )}
      {peers && peersInfo && (
        <ClassmatesModal
          courseId={peers.courseId}
          dir={peers.dir}
          title={peers.title || peers.dir}
          info={peersInfo}
          refreshing={classmatesRefreshing}
          viewer={viewer}
          onRefresh={() => void useClassmates.getState().refresh(peers.courseId)}
          onConfigure={() => {
            setPeers(null)
            navigate('/settings')
          }}
          onOpenExternal={(url) => void api.app.openExternal(url).catch((err) => fb.error(err, '打开链接失败'))}
          onClose={() => setPeers(null)}
        />
      )}
      {editing && (
        <DeadlineModal
          item={editing}
          onCancel={() => setEditing(null)}
          onOk={async (deadline) => {
            if (await save(editing, { ...editing.override, deadline }, '截止时间已更新')) setEditing(null)
          }}
        />
      )}
      {memo.editing && <MemoModal item={memo.editing} onOk={memo.save} onCancel={memo.close} />}
      {estimating && (
        <EstimateModal
          item={estimating}
          onCancel={() => setEstimating(null)}
          onOk={async (minutes) => {
            if (await saveEstimate(estimating, minutes, '预计用时已更新')) setEstimating(null)
          }}
        />
      )}
    </div>
  )
}
