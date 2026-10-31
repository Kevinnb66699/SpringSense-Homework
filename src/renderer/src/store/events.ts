import { onAppEvent } from '../lib/api'
import { useAssignments } from './assignments'
import { useClassmates } from './classmates'
import { useCourses } from './courses'
import { useManual } from './manualAssignments'
import { useMemos } from './memos'
import { useRefresh } from './refresh'
import { useSettings } from './settings'
import { useTeacherFeedback } from './teacherFeedback'
import { useUpdate } from './update'

/** 首次加载各 store 并订阅主进程事件；返回取消订阅函数。由 AppLayout 挂载时调用一次。 */
export function connectStores(): () => void {
  void useAssignments.getState().load()
  void useCourses.getState().load()
  void useSettings.getState().load()
  void useRefresh.getState().load()
  void useUpdate.getState().load()
  void useClassmates.getState().load()
  void useMemos.getState().load()
  void useManual.getState().load()
  void useTeacherFeedback.getState().load()
  // 连接 / 断开 / 换了 GitHub Token：同学的提交情况要重新查（设置接口直接返回新的 SettingsView，没有事件）
  const offSettings = useSettings.subscribe((s, prev) => {
    const a = s.view?.github
    const b = prev.view?.github
    if (a?.hasToken !== b?.hasToken || a?.login !== b?.login) void useClassmates.getState().load()
  })
  const offEvents = onAppEvent((e) => {
    switch (e.type) {
      case 'assignments-changed':
        useAssignments.getState().scheduleLoad()
        useManual.getState().scheduleLoadFolders()
        break
      case 'course-status':
        useCourses.getState().applyStatus(e.status)
        break
      case 'courses-changed':
        void useCourses.getState().load()
        void useClassmates.getState().load()
        void useTeacherFeedback.getState().load()
        break
      case 'classmates-changed':
        void useClassmates.getState().load()
        break
      case 'memos-changed':
        void useMemos.getState().load()
        break
      case 'manual-assignments-changed':
        void useManual.getState().load()
        break
      case 'feedback-changed':
        void useTeacherFeedback.getState().load()
        break
      case 'refresh-state':
        useRefresh.getState().setState(e.state)
        break
      case 'auto-refresh-state':
        useRefresh.getState().setAuto(e.state)
        break
      case 'settings-changed':
        void useSettings.getState().load()
        break
      case 'update-state':
        useUpdate.getState().setState(e.state)
        break
    }
  })
  return () => {
    offEvents()
    offSettings()
  }
}
