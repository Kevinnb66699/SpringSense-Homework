import { githubAvatarUrl } from '@shared/githubUrl'
import { githubConnection } from '../lib/connection'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import UiAppLayout, { type NavKey } from '../ui/AppLayout'
import { useAssignments } from '../store/assignments'
import { useCourses } from '../store/courses'
import { connectStores } from '../store/events'
import { useManual } from '../store/manualAssignments'
import { useRefresh } from '../store/refresh'
import { useSettings } from '../store/settings'
import { api } from '../lib/api'
import { useAppEvent } from '../lib/useAppEvent'
import { useAgentNotices } from '../hooks/useAgentNotices'
import TeacherFeedback from './feedback/TeacherFeedback'
import GuideTour from './guide/GuideTour'
import HelpButton from './guide/HelpButton'
import GlobalRefresh from './RefreshButton'
import UpdateNotice from './UpdateNotice'
import UpdatePrompt from './UpdatePrompt'
import WallpaperLayer from './wallpaper/WallpaperLayer'

function pageOf(pathname: string): { title: string; navKey: NavKey | null; fullBleed: boolean } {
  if (pathname.startsWith('/assignment/')) return { title: '作业工作区', navKey: '/', fullBleed: true }
  if (pathname.startsWith('/conflicts/')) return { title: '解决冲突', navKey: null, fullBleed: true }
  if (pathname === '/plaza') return { title: '作业广场', navKey: '/plaza', fullBleed: false }
  if (pathname === '/memos') return { title: '备忘录', navKey: '/memos', fullBleed: false }
  if (pathname === '/notes') return { title: '笔记', navKey: '/notes', fullBleed: true }
  if (pathname === '/courses') return { title: '课程管理', navKey: '/courses', fullBleed: false }
  if (pathname === '/appearance') return { title: '外观与壁纸', navKey: '/appearance', fullBleed: false }
  if (pathname === '/settings') return { title: '设置', navKey: '/settings', fullBleed: false }
  if (pathname === '/guide') return { title: '使用指南', navKey: null, fullBleed: false }
  return { title: '作业看板', navKey: '/', fullBleed: false }
}

/** path 是作业工作区的路由（/assignment/<课程>/<文件夹>，编码过的），那个作业还在（课程没移除、文件夹没删） */
function assignmentExists(path: string): boolean {
  const [, , courseId, dir] = path.split('/').map(decodeURIComponent)
  // 刚移除的课程：作业列表要过一会儿才重新读，先看课程在不在
  if (!useCourses.getState().statuses.some((s) => s.course.id === courseId)) return false
  return [...useAssignments.getState().items, ...Object.values(useManual.getState().folders)].some((a) => a.courseId === courseId && a.dir === dir)
}

interface HeaderSlots {
  main: HTMLDivElement | null
  extra: HTMLDivElement | null
  /** PageHeader 挂载时占用顶栏左侧，返回释放函数 */
  claim(): () => void
}

const HeaderSlotContext = createContext<HeaderSlots | null>(null)

/**
 * 页面自定义顶栏（工作区、冲突页、笔记页用）：title 替换默认的页面标题（如「‹ 看板 | PHY1 标题 倒计时 状态」），
 * extra 放在全局刷新左边（如「在 Finder 中打开」）。不渲染 PageHeader 的页面显示默认标题。
 */
export function PageHeader({ title, extra }: { title?: React.ReactNode; extra?: React.ReactNode }): React.JSX.Element | null {
  const slots = useContext(HeaderSlotContext)
  const custom = title !== undefined
  const claim = slots?.claim
  useLayoutEffect(() => (custom && claim ? claim() : undefined), [custom, claim])
  if (!slots) return null
  return (
    <>
      {custom && slots.main && createPortal(title, slots.main)}
      {extra != null && slots.extra && createPortal(extra, slots.extra)}
    </>
  )
}

/** 应用外壳：挂载时建立一次 store 的事件订阅；左侧图标导航 + 顶栏（页面标题 + 全局刷新） */
export default function AppLayout({ children }: { children: React.ReactNode }): React.JSX.Element {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const conn = githubConnection(useSettings((s) => s.view))
  const refresh = useRefresh((s) => s.state)
  const [main, setMain] = useState<HTMLDivElement | null>(null)
  const [extra, setExtra] = useState<HTMLDivElement | null>(null)
  const [claims, setClaims] = useState(0)

  useEffect(() => connectStores(), [])
  // AI 工具（MCP / 命令行）改了东西：轻提示一下
  useAgentNotices()
  // 点了截止提醒的系统通知：打开那个作业；点了备忘提醒：打开备忘录、定位到那条备忘（工作区里没保存的修改离开页面时会自动保存）
  useAppEvent(['open-assignment', 'open-memo', 'open-board'], (e) => {
    if (e.type === 'open-assignment') navigate(`/assignment/${encodeURIComponent(e.courseId)}/${encodeURIComponent(e.dir)}`)
    else if (e.type === 'open-memo') navigate(`/memos?memo=${encodeURIComponent(e.id)}`)
    else if (e.type === 'open-board') {
      // 看板上可能还选着别的分类、别的课：换回「进行中」「全部」，提醒的那个作业才看得见
      useAssignments.getState().setFilter({ tab: 'ongoing', courseIds: [] })
      navigate('/')
    }
  })
  // 界面已经正常显示：告诉主进程这个版本启动成功（热更新的新版本据此确认可用，否则会退回旧版本）
  useEffect(() => {
    api.app.reportReady().catch((err) => console.error('reportReady failed', err))
  }, [])

  const claim = useCallback(() => {
    setClaims((n) => n + 1)
    return () => setClaims((n) => n - 1)
  }, [])
  const slots = useMemo(() => ({ main, extra, claim }), [main, extra, claim])

  const page = pageOf(pathname)
  // 「作业看板」这一栏停在哪（看板主页，或打开着的作业）：从别的栏目点回来时回到那里；已经在这一栏里再点就回看板主页。只记这次运行期间
  const board = useRef('/')
  if (page.navKey === '/') board.current = pathname
  const onNavigate = (key: NavKey): void => void navigate(key === '/' && page.navKey !== '/' && assignmentExists(board.current) ? board.current : key)
  const p = refresh.progress
  const progress = refresh.running ? (p && p.total > 0 ? p.done / p.total : 0) : null
  return (
    <HeaderSlotContext.Provider value={slots}>
      <WallpaperLayer />
      <UpdatePrompt />
      <div className="app-shell">
        <UiAppLayout
          navKey={page.navKey}
          title={page.title}
          github={conn.login ? { login: conn.login, avatarUrl: githubAvatarUrl(conn.login), via: conn.via ?? undefined } : null}
          progress={progress}
          fullBleed={page.fullBleed}
          customHeader={claims > 0}
          headerSlotRef={setMain}
          headerExtraSlotRef={setExtra}
          headerExtra={
            <>
              <UpdateNotice />
              <GlobalRefresh />
              <HelpButton />
            </>
          }
          onNavigate={onNavigate}
        >
          {children}
        </UiAppLayout>
      </div>
      <TeacherFeedback />
      <GuideTour />
    </HeaderSlotContext.Provider>
  )
}
