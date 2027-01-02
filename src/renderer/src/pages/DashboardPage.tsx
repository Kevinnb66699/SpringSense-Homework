import { githubConnection } from '../lib/connection'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ruleLabel } from '@shared/courseDeadline'
import { manualCards, scheduleLabel, type ManualAssignment, type ManualAssignmentInput, type ManualCard } from '@shared/manualAssignments'
import { plazaWriteHint } from '@shared/plaza'
import type { AssignmentInfo, AssignmentOverride } from '@shared/types'
import AssignmentCard, { type AssignmentCardAction } from '../ui/AssignmentCard'
import ManualAssignmentCard, { type ManualCardAction } from '../ui/ManualAssignmentCard'
import { courseCode } from '../ui/courseColors'
import { useNow } from '../ui/useNow'
import ClassmatesModal from '../components/dashboard/ClassmatesModal'
import CourseBanners from '../components/dashboard/CourseBanners'
import DashboardFilters from '../components/dashboard/DashboardFilters'
import { CardGridSkeleton, EmptyAssignments } from '../components/dashboard/DashboardStates'
import DeadlineModal from '../components/dashboard/DeadlineModal'
import EstimateModal from '../components/dashboard/EstimateModal'
import ManualAssignmentModal from '../components/dashboard/ManualAssignmentModal'
import OnboardingChecklist from '../components/dashboard/OnboardingChecklist'
import PlazaPublishModal from '../components/plaza/PlazaPublishModal'
import { useRestoreStash, useSyncCourse } from '../components/courses/useSyncCourse'
import { useClassmateViewer } from '../hooks/useClassmateViewer'
import { useClosingModal } from '../hooks/useClosingModal'
import type { DeadlineResult } from '../hooks/useDeadlineDraft'
import { useManualFolders } from '../hooks/useManualFolders'
import { usePlazaActions } from '../hooks/usePlazaActions'
import { usePlazaSubjects, usePublishToPlaza } from '../hooks/usePublishToPlaza'
import { api, ApiError } from '../lib/api'
import { openErrorDetail, useFeedback } from '../lib/feedback'
import { MINE, useAssignments } from '../store/assignments'
import { cardClassmates, classmatesFor, useClassmates } from '../store/classmates'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'
import { useRefresh } from '../store/refresh'
import { useSettings } from '../store/settings'
import { cardFeedback, latestManualCards, useTeacherFeedback } from '../store/teacherFeedback'
import styles from '../components/dashboard/DashboardPage.module.css'

/** 同学的提交情况多久重新看一次缓存（过期的主进程会在后台重新查） */
const CLASSMATES_POLL_MS = 5 * 60_000
/** 按作业广场更新过的手动作业：这么久之内卡片上提示「已按作业广场更新」 */
const PLAZA_FOLLOWED_MS = 3 * 86_400_000

/** 看板上的一张卡片：课程里的作业，或手动添加的作业的一期 */
type Entry = { kind: 'course'; a: AssignmentInfo } | { kind: 'manual'; c: ManualCard }

/** 把手动作业的卡片按截止时间插进课程作业里（课程作业已经排好）：进行中早的在前，历史晚的在前；没有截止时间的课程作业在最后 */
function mergeByDeadline(course: AssignmentInfo[], manual: ManualCard[], tab: 'ongoing' | 'history'): Entry[] {
  const time = (e: Entry): number | null => {
    const d = e.kind === 'course' ? e.a.deadline : e.c.deadline
    return d ? Date.parse(d) : null
  }
  const before = (x: Entry, y: Entry): boolean => {
    const tx = time(x)
    const ty = time(y)
    if (tx === null) return false
    if (ty === null) return true
    return tab === 'ongoing' ? tx < ty : tx > ty
  }
  const rest: Entry[] = [...manual].sort((x, y) => (tab === 'ongoing' ? 1 : -1) * (Date.parse(x.deadline) - Date.parse(y.deadline))).map((c) => ({ kind: 'manual', c }))
  const out: Entry[] = []
  for (const a of course) {
    const e: Entry = { kind: 'course', a }
    while (rest.length && before(rest[0], e)) out.push(rest.shift()!)
    out.push(e)
  }
  return [...out, ...rest]
}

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
  const manualItems = useManual((s) => s.items)
  const manualLoaded = useManual((s) => s.loaded)
  const manualError = useManual((s) => s.error)
  // 手动作业：添加 / 编辑的弹窗（null = 关着，'new' = 新建）；正在完成 / 撤销的卡片
  const [manualEditing, setManualEditing] = useState<ManualAssignment | 'new' | null>(null)
  const [manualBusy, setManualBusy] = useState<string[]>([])
  // 每一期的卡片按当前时间算：到了截止时间自己换成下一期
  const manualAll = useMemo(() => manualItems.flatMap((m) => manualCards(m, now)), [manualItems, now])
  // 手动作业在作业库里的文件夹：「打开」、提交状态
  const manualFolders = useManualFolders()
  // 作业广场：发布（「…」菜单、添加作业时勾选）
  const plaza = usePlazaActions()
  // 「发布到作业广场」：还没选课的先选一门课（弹窗关的时候放完动画再拿掉）
  const publishing = usePublishToPlaza(plaza)
  // 自己填科目名时提示作业广场上已有的科目名
  const plazaSubjects = usePlazaSubjects()
  const publishModal = useClosingModal(!!publishing.item, publishing.item)
  // 修改截止时间（关的时候放完动画再拿掉）
  const deadlineModal = useClosingModal(!!editing, editing)
  const deadlineCourse = deadlineModal.value ? statuses.find((s) => s.course.id === deadlineModal.value!.courseId) : undefined
  const classmates = useClassmates((s) => s.byCourse)
  const classmatesRefreshing = useClassmates((s) => s.refreshing > 0)
  // 正在看哪个作业的同学提交情况
  const [peers, setPeers] = useState<AssignmentInfo | null>(null)
  const viewer = useClassmateViewer(peers && { courseId: peers.courseId, dir: peers.dir })
  const peersInfo = peers ? classmatesFor(classmates[peers.courseId], peers.dir) : null
  // 老师的评语（作业文件夹里的，历史作业也有：评语一般在交了之后才来）
  const feedbackItems = useTeacherFeedback((s) => s.items)
  const openFeedback = useTeacherFeedback((s) => s.open)
  const openFeedbackList = useTeacherFeedback((s) => s.openList)
  /** 手动作业在作业库里的文件夹（建好了才有） */
  const manualDir = (m: ManualAssignment): string | null => (m.folder?.created && m.folder.courseId === m.courseId ? m.folder.dir : null)

  // 打开看板时、之后每 5 分钟看一次：过期的在后台重新查，不卡住看板
  useEffect(() => {
    void useClassmates.getState().load()
    const timer = setInterval(() => void useClassmates.getState().load(), CLASSMATES_POLL_MS)
    return () => clearInterval(timer)
  }, [])

  // 没有课程（也没有手动添加的作业）时只显示首次使用引导；手动作业还没读出来时先等等，读失败了照常显示看板（上面有出错的提示和重试）
  const noCourses = coursesLoaded && !coursesError && statuses.length === 0
  if (noCourses && !manualLoaded) return <CardGridSkeleton />
  if (noCourses && !manualError && manualItems.length === 0) {
    return (
      <OnboardingChecklist
        github={githubConnection(view)}
        hasCourses={false}
        deepseekConfigured={!!view?.deepseek.hasKey}
        onConnectGithub={() => navigate('/settings')}
        onAddCourse={() => navigate('/courses', { state: { openAdd: true } })}
        onAddFromFolder={() => navigate('/courses', { state: { fromFolders: true } })}
        onConfigureDeepseek={() => navigate('/settings')}
      />
    )
  }

  const save = async (a: AssignmentInfo, override: AssignmentOverride, done: string): Promise<boolean> => {
    try {
      upsert(await api.assignments.setOverride(a.key, override))
      if (done) fb.success(done)
      return true
    } catch (err) {
      fb.error(err, '保存失败')
      return false
    }
  }

  /** 修改截止时间：这个作业的（null = 没有截止时间）；勾了「以后都按这个规则」的同时设成这门课的默认截止时间 */
  const saveDeadline = async (a: AssignmentInfo, { deadline, rule }: DeadlineResult): Promise<boolean> => {
    const done = deadline === null ? '已设为没有截止时间' : '截止时间已更新'
    if (!(await save(a, { ...a.override, deadline }, rule ? '' : done))) return false
    if (!rule) return true
    try {
      useCourses.getState().applyStatus(await api.courses.setDefaultDeadline(a.courseId, rule))
      // 不在北京时间的电脑上写「（北京时间）」：规则的钟点是北京的，不是刚才选的本地钟点
      fb.success(`${done}；${a.courseName} 没写截止时间的作业（包括以前的）都按「${ruleLabel(rule, new Date())}」`)
      return true
    } catch (err) {
      fb.error(err, '这个作业的截止时间已更新，但没能设成这门课的默认')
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

  const setManualDone = async (c: ManualCard, done: boolean): Promise<void> => {
    setManualBusy((ks) => [...ks, c.key])
    try {
      useManual.getState().upsert(await api.manual.setDone(c.item.id, c.cycle, done))
      if (done)
        fb.success(`「${c.item.title}」这一期已完成`, {
          action: { label: '撤销', onClick: () => void setManualDone(c, false) }
        })
      else fb.success('已撤销完成')
    } catch (err) {
      fb.error(err, done ? '没能标为完成' : '没能撤销')
    } finally {
      setManualBusy((ks) => ks.filter((k) => k !== c.key))
    }
  }

  const saveManual = async (input: ManualAssignmentInput, opts: { publish: boolean; subject?: string }): Promise<boolean> => {
    const editing = manualEditing
    try {
      const saved = editing && editing !== 'new' ? await api.manual.update(editing.id, input) : await api.manual.create(input)
      useManual.getState().upsert(saved)
      // 勾了「同时发布到作业广场」：发布成功、失败各有提示（失败了作业照样添加好了）
      if (opts.publish) void plaza.publish(saved, { failTitle: `已添加「${saved.title}」，但没能发布到作业广场`, subject: opts.subject })
      else fb.success(editing && editing !== 'new' ? '已保存' : `已添加「${saved.title}」`)
      setManualEditing(null)
      return true
    } catch (err) {
      fb.error(err, '保存失败')
      return false
    }
  }

  const onManualAction = async (action: ManualCardAction, c: ManualCard): Promise<void> => {
    switch (action) {
      case 'complete':
        return setManualDone(c, true)
      case 'uncomplete':
        return setManualDone(c, false)
      case 'edit':
        setManualEditing(c.item)
        return
      case 'open':
        return manualFolders.open(c.item)
      case 'publish':
        publishing.start(c.item)
        return
      case 'plaza':
        if (c.item.plaza) navigate(`/plaza?item=${c.item.plaza.number}`)
        return
      case 'delete': {
        const ok = await fb.confirm({
          title: '删除这个作业？',
          content: `所有期和完成记录都会删掉，不能恢复。${c.item.folder?.created ? `作业库里的文件夹「${c.item.folder.dir}」和里面的文件留着，不会删。` : ''}`,
          okText: '删除',
          danger: true,
          subject: { title: c.item.title, meta: scheduleLabel(c.item.schedule, now) }
        })
        if (!ok) return
        try {
          await api.manual.delete(c.item.id)
          useManual.getState().drop(c.item.id)
          fb.success('已删除')
        } catch (err) {
          fb.error(err, '删除失败')
        }
      }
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

  // 已移除课程的筛选项忽略；一门课都没有时不显示筛选，「我的」也忽略
  const courseIds = filter.courseIds.filter((id) => (id === MINE ? statuses.length > 0 : statuses.some((s) => s.course.id === id)))
  const inFilter = items.filter((a) => courseIds.length === 0 || courseIds.includes(a.courseId))
  const inTab = (tab: 'ongoing' | 'history'): AssignmentInfo[] => inFilter.filter((a) => a.category === tab)
  // 手动作业：按课程筛选时只看属于这些课的（不属于任何课的算「我的」）
  const manualIn = (tab: 'ongoing' | 'history'): ManualCard[] =>
    manualAll.filter((c) => c.category === tab && (courseIds.length === 0 || courseIds.includes(c.item.courseId ?? MINE)))
  const counts = {
    ongoing: inTab('ongoing').filter((a) => !a.hidden).length + manualIn('ongoing').length,
    history: inTab('history').filter((a) => !a.hidden).length + manualIn('history').length
  }
  const current = inTab(filter.tab)
  const hidden = current.filter((a) => a.hidden)
  // 已隐藏的排在最后（列表本身已按截止时间排好）；手动作业按截止时间插进去
  const shown: Entry[] = [
    ...mergeByDeadline(
      current.filter((a) => !a.hidden),
      manualIn(filter.tab),
      filter.tab
    ),
    ...(filter.showHidden ? hidden.map((a): Entry => ({ kind: 'course', a })) : [])
  ]
  const courseName = (id: string | null): string | undefined => (id ? statuses.find((s) => s.course.id === id)?.course.name : undefined)
  // 作业广场：还没发布过的都能发布（没选课的发布时先选一门课）；刚按作业广场改过的提示一下
  const plazaOf = (m: ManualAssignment): { linked: boolean; canPublish: boolean; followedAt: string | null } => {
    const at = m.plaza?.changedAt
    return {
      linked: !!m.plaza,
      canPublish: !m.plaza,
      followedAt: at && now.getTime() - Date.parse(at) < PLAZA_FOLLOWED_MS ? at : null
    }
  }
  // 手动作业的文件夹每一期共用：评语只标在最新的一张卡片上
  const latestManual = latestManualCards(manualAll)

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
        onAdd={() => setManualEditing('new')}
        feedback={feedbackItems.length ? { count: feedbackItems.length, unseen: feedbackItems.filter((f) => !f.seen).length } : null}
        onOpenFeedback={openFeedbackList}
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
      {manualError && (
        <div className={styles.loadError} role="alert">
          <span>读取手动添加的作业失败：{manualError}</span>
          <button type="button" className={styles.loadRetry} onClick={() => void useManual.getState().load()}>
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
          <EmptyAssignments
            tab={filter.tab}
            filtered={courseIds.map((id) => (id === MINE ? '我的' : courseCode(id)))}
            mineOnly={courseIds.length === 1 && courseIds[0] === MINE}
            onShowAll={() => setFilter({ courseIds: [] })}
          />
        )
      ) : (
        <div className={styles.grid}>
          {shown.map((e) =>
            e.kind === 'manual' ? (
              <ManualAssignmentCard
                key={e.c.key}
                card={e.c}
                courseName={courseName(e.c.item.courseId)}
                now={now}
                busy={manualBusy.includes(e.c.key)}
                canOpen={manualFolders.canOpen(e.c.item)}
                opening={manualFolders.opening(e.c.item)}
                folder={manualFolders.folderOf(e.c, now)}
                feedback={latestManual.has(e.c.key) ? cardFeedback(feedbackItems, e.c.item.courseId, manualDir(e.c.item)) : null}
                onOpenFeedback={(c) => openFeedback(c.item.courseId!, manualDir(c.item)!)}
                plaza={plazaOf(e.c.item)}
                onAction={(action, c) => void onManualAction(action, c)}
              />
            ) : (
              <AssignmentCard
                key={e.a.key}
                item={e.a}
                now={now}
                canReextract={!!view?.deepseek.hasKey && e.a.extraction !== 'skipped'}
                extracting={extracting.includes(e.a.key)}
                onOpen={() => navigate(`/assignment/${encodeURIComponent(e.a.courseId)}/${encodeURIComponent(e.a.dir)}`)}
                onAction={onAction}
                onConfigureAi={() => navigate('/settings')}
                classmates={cardClassmates(classmatesFor(classmates[e.a.courseId], e.a.dir))}
                onOpenClassmates={setPeers}
                feedback={cardFeedback(feedbackItems, e.a.courseId, e.a.dir)}
                onOpenFeedback={(a) => openFeedback(a.courseId, a.dir)}
              />
            )
          )}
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
      {deadlineModal.mounted && deadlineModal.value && (
        <DeadlineModal
          key={deadlineModal.value.key}
          item={deadlineModal.value}
          open={!!editing}
          courseRule={deadlineCourse?.defaultDeadline ?? null}
          courseRepo={!!deadlineCourse?.course.upstreamUrl}
          onCancel={() => setEditing(null)}
          afterClose={deadlineModal.afterClose}
          onOk={async (result) => {
            if (editing && (await saveDeadline(editing, result))) setEditing(null)
          }}
        />
      )}
      {publishModal.mounted && publishModal.value && (
        <PlazaPublishModal
          key={publishModal.value.id}
          open={!!publishing.item}
          item={publishModal.value}
          choices={publishing.choices}
          subjects={plazaSubjects.subjects}
          saving={publishing.saving}
          onOk={(choice) => void publishing.confirm(choice)}
          onCancel={publishing.cancel}
          onWantSubjects={plazaSubjects.want}
          afterClose={publishModal.afterClose}
        />
      )}
      {manualEditing && (
        <ManualAssignmentModal
          initial={manualEditing === 'new' ? undefined : manualEditing}
          courses={statuses.map((s) => ({ id: s.course.id, name: s.course.name }))}
          plaza={view ? { hint: plazaWriteHint(view.github), subjects: plazaSubjects.subjects, onWantSubjects: plazaSubjects.want } : undefined}
          onOpenPlaza={(n) => {
            setManualEditing(null)
            navigate(`/plaza?item=${n}`)
          }}
          onOk={saveManual}
          onCancel={() => setManualEditing(null)}
        />
      )}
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
