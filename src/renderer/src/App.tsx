import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import CustomCssHost from './components/appearance/CustomCssHost'
import ThemeTrialBar from './components/appearance/ThemeTrialBar'
import { FeedbackHost } from './lib/feedback'
import ConflictPage from './pages/ConflictPage'
import CoursesPage from './pages/CoursesPage'
import DashboardPage from './pages/DashboardPage'
import GuidePage from './pages/GuidePage'
import AppearancePage from './pages/AppearancePage'
import MemosPage from './pages/MemosPage'
import NotesPage from './pages/NotesPage'
import PlazaPage from './pages/PlazaPage'
import SettingsPage from './pages/SettingsPage'
import WorkspacePage from './pages/WorkspacePage'

// 路由（固定，页面由各自模块实现）：
//   /                                作业看板
//   /assignment/:courseId/:dir       作业工作区（dir 需 encodeURIComponent）
//   /plaza                           作业广场（?item=<编号>：选中这一条）
//   /memos                           备忘录（?memo=<id>：定位到这条，点了备忘提醒时）
//   /notes                           笔记（这台电脑上的一个文件夹，和课程无关）
//   /courses                         课程管理
//   /settings                        设置
//   /conflicts/:courseId             解决冲突
//   /guide                           使用指南（不在导航栏里，从顶栏「?」进来；state.module：滚到这一部分）
export default function App(): React.JSX.Element {
  return (
    <AppLayout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/assignment/:courseId/:dir" element={<WorkspacePage />} />
        <Route path="/plaza" element={<PlazaPage />} />
        <Route path="/memos" element={<MemosPage />} />
        <Route path="/notes" element={<NotesPage />} />
        <Route path="/courses" element={<CoursesPage />} />
        <Route path="/appearance" element={<AppearancePage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/conflicts/:courseId" element={<ConflictPage />} />
        <Route path="/guide" element={<GuidePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {/* 错误详情弹窗（轻提示里的「查看详情」、横幅里的「查看详情」都打开它） */}
      <FeedbackHost />
      {/* 外观壁纸 → 自定义 CSS：用到整个应用上 */}
      <CustomCssHost />
      {/* 试用主题工坊的主题时：保留，还是到时间自动撤销（离开外观壁纸也在） */}
      <ThemeTrialBar />
    </AppLayout>
  )
}
