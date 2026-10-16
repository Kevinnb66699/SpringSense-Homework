import { useEffect, useRef } from 'react'
import { onSaveAllRequest, setUnsaved } from '../lib/api'

/**
 * 有未保存的编辑时：通知主进程（关闭窗口/退出前询问，并可请求全部保存），并拦截页面重载。
 * dirty 用于通知主进程；isDirtyNow 在页面卸载前同步检查最新状态；saveAll 返回是否全部保存成功。
 */
export function useUnsavedGuard(dirty: boolean, isDirtyNow: () => boolean, saveAll: () => Promise<boolean>): void {
  const ref = useRef({ isDirtyNow, saveAll })
  ref.current = { isDirtyNow, saveAll }

  useEffect(() => {
    setUnsaved(dirty)
  }, [dirty])

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!ref.current.isDirtyNow()) return
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    const off = onSaveAllRequest(() => ref.current.saveAll())
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      off()
      setUnsaved(false)
    }
  }, [])
}
