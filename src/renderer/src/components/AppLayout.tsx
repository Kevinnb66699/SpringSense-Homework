import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button, Flex, Layout, Menu, Typography } from 'antd'
import { AppstoreOutlined, BookOutlined, GithubOutlined, SettingOutlined } from '@ant-design/icons'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'
import { connectStores } from '../store/events'
import { useRefresh } from '../store/refresh'
import { useSettings } from '../store/settings'
import RefreshButton, { type RefreshFailure, type RefreshNotice } from './RefreshButton'

const NAV = [
  { key: '/', icon: <AppstoreOutlined />, label: '作业看板' },
  { key: '/courses', icon: <BookOutlined />, label: '课程管理' },
  { key: '/settings', icon: <SettingOutlined />, label: '设置' }
]

function pageOf(pathname: string): { title: string; navKey: string | null; fullBleed: boolean } {
  if (pathname.startsWith('/assignment/')) return { title: '作业工作区', navKey: '/', fullBleed: true }
  if (pathname.startsWith('/conflicts/')) return { title: '解决冲突', navKey: null, fullBleed: true }
  if (pathname === '/courses') return { title: '课程管理', navKey: '/courses', fullBleed: false }
  if (pathname === '/settings') return { title: '设置', navKey: '/settings', fullBleed: false }
  return { title: '作业看板', navKey: '/', fullBleed: false }
}

interface ShellProps {
  title: string
  navKey: string | null
  githubLogin: string | null
  /** 工作区/冲突页自己管理内边距和滚动 */
  fullBleed: boolean
  headerExtra: React.ReactNode
  onNavigate(path: string): void
  children: React.ReactNode
}

/** 外壳的纯展示部分：左侧导航 + 顶栏 + 内容区 */
export function AppShell({ title, navKey, githubLogin, fullBleed, headerExtra, onNavigate, children }: ShellProps): React.JSX.Element {
  return (
    <Layout style={{ height: '100%' }}>
      <Layout.Sider theme="light" width={200} style={{ borderInlineEnd: '1px solid rgba(5, 5, 5, 0.06)' }}>
        <Flex vertical style={{ height: '100%' }}>
          <Typography.Title level={5} style={{ margin: '20px 24px 12px' }}>
            SpringSense Homework
          </Typography.Title>
          <Menu
            mode="inline"
            items={NAV}
            selectedKeys={navKey ? [navKey] : []}
            onClick={(e) => onNavigate(e.key)}
            style={{ flex: 1, borderInlineEnd: 'none' }}
          />
          <Button
            type="text"
            icon={<GithubOutlined />}
            onClick={() => onNavigate('/settings')}
            style={{ margin: 12, justifyContent: 'flex-start' }}
          >
            {githubLogin ? `@${githubLogin}` : '未连接 GitHub'}
          </Button>
        </Flex>
      </Layout.Sider>
      <Layout style={{ minWidth: 0 }}>
        <Layout.Header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            paddingInline: 24,
            background: 'transparent',
            borderBottom: '1px solid rgba(5, 5, 5, 0.06)'
          }}
        >
          <Typography.Title level={4} style={{ margin: 0 }}>
            {title}
          </Typography.Title>
          {headerExtra}
        </Layout.Header>
        <Layout.Content style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: fullBleed ? 0 : 24 }}>{children}</Layout.Content>
      </Layout>
    </Layout>
  )
}

/** 应用外壳：挂载时建立一次 store 的事件订阅，并接上全局刷新按钮 */
export default function AppLayout({ children }: { children: React.ReactNode }): React.JSX.Element {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const fb = useFeedback()
  const login = useSettings((s) => s.view?.github.login ?? null)
  const statuses = useCourses((s) => s.statuses)
  const refreshState = useRefresh((s) => s.state)
  const results = useRefresh((s) => s.results)

  useEffect(() => connectStores(), [])

  // 手动刷新过就用其结果；否则（启动时的自动刷新）用课程状态里的错误
  const names = new Map(statuses.map((s) => [s.course.id, s.course.name]))
  const failures: RefreshFailure[] = results
    ? results
        .filter((r) => !r.ok)
        .map((r) => ({
          courseId: r.courseId,
          courseName: names.get(r.courseId) ?? r.courseId,
          error: r.error ?? (r.conflict ? '有文件冲突，需要先解决' : '同步失败'),
          detail: r.detail
        }))
    : refreshState.lastError
      ? statuses.flatMap((s) =>
          s.state.kind === 'error'
            ? [{ courseId: s.course.id, courseName: s.course.name, error: s.state.message, detail: s.state.detail }]
            : []
        )
      : []
  const notices: RefreshNotice[] = (results ?? []).flatMap((r) =>
    r.notice ? [{ courseId: r.courseId, courseName: names.get(r.courseId) ?? r.courseId, notice: r.notice }] : []
  )

  const onRefresh = async (): Promise<void> => {
    try {
      const res = await useRefresh.getState().refreshAll()
      if (res.every((r) => r.ok)) fb.success(res.some((r) => r.notice) ? '刷新完成，有需要留意的提示，点刷新按钮左边的图标查看' : '刷新完成')
    } catch (err) {
      fb.error(err, '刷新失败')
    }
  }

  const page = pageOf(pathname)
  return (
    <AppShell
      title={page.title}
      navKey={page.navKey}
      fullBleed={page.fullBleed}
      githubLogin={login}
      onNavigate={(path) => navigate(path)}
      headerExtra={
        <RefreshButton
          running={refreshState.running}
          progress={refreshState.progress}
          lastAt={refreshState.lastAt}
          failureTitle={refreshState.lastError}
          failures={failures}
          notices={notices}
          onRefresh={() => void onRefresh()}
        />
      }
    >
      {children}
    </AppShell>
  )
}
