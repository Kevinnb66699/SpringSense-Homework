import { onAppEvent } from '../lib/api'
import { useAssignments } from './assignments'
import { useCourses } from './courses'
import { useRefresh } from './refresh'
import { useSettings } from './settings'

/** 首次加载各 store 并订阅主进程事件；返回取消订阅函数。由 AppLayout 挂载时调用一次。 */
export function connectStores(): () => void {
  void useAssignments.getState().load()
  void useCourses.getState().load()
  void useSettings.getState().load()
  void useRefresh.getState().load()
  return onAppEvent((e) => {
    switch (e.type) {
      case 'assignments-changed':
        useAssignments.getState().scheduleLoad()
        break
      case 'course-status':
        useCourses.getState().applyStatus(e.status)
        break
      case 'courses-changed':
        void useCourses.getState().load()
        break
      case 'refresh-state':
        useRefresh.getState().setState(e.state)
        break
    }
  })
}
