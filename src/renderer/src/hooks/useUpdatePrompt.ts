import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useUpdate } from '../store/update'

/** 已经弹过的版本（这台电脑上记着最近的一些，退出再打开也不再弹） */
const PROMPTED_KEY = 'ss.update.prompted'
const PROMPTED_MAX = 20

const readPrompted = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(PROMPTED_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
const writePrompted = (version: string): void => {
  try {
    localStorage.setItem(PROMPTED_KEY, JSON.stringify([...readPrompted().filter((v) => v !== version), version].slice(-PROMPTED_MAX)))
  } catch {
    // 存不了（隐私模式等）：这次运行里照样只弹一次（见 done）
  }
}

export interface UpdatePromptView {
  /** ready：下载好了，重启就能用；installer：要下载新安装包 */
  kind: 'ready' | 'installer'
  version: string
  notes: string | null
}

/**
 * 新版本下载好（或需要新安装包）时弹一次窗：每个版本只弹一次，点「稍后」后顶栏的「重启以更新」还在；
 * 正在看设置页时不弹（那里本来就显示着同样的说明和按钮），也算弹过了
 */
export function useUpdatePrompt() {
  const state = useUpdate((s) => s.state)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const fb = useFeedback()
  const [shown, setShown] = useState<UpdatePromptView | null>(null)
  /** 这次运行里弹过的版本（localStorage 存不了时也不会关了又弹） */
  const done = useRef(new Set<string>())

  const kind = state?.status === 'ready' ? 'ready' : state?.status === 'installer-required' ? 'installer' : null
  const version = kind ? (state?.version ?? null) : null
  const notes = state?.notes ?? null
  useEffect(() => {
    if (!kind || !version || done.current.has(version) || readPrompted().includes(version)) return
    done.current.add(version)
    writePrompted(version)
    if (pathname === '/settings' || pathname.startsWith('/settings/')) return
    setShown({ kind, version, notes })
  }, [kind, version, notes, pathname])

  // 弹着的时候状态变了（又检查出更新的版本、或者已经不是这个版本了）：关掉，新的版本按上面的规则再弹
  const stale = !!shown && (shown.kind !== kind || shown.version !== version)
  useEffect(() => {
    // 上面同一轮里可能已经换成了新版本的弹窗：只关掉确实过时的
    if (stale) setShown((s) => (s && (s.kind !== kind || s.version !== version) ? null : s))
  }, [stale, kind, version])

  const close = (): void => setShown(null)
  const primary = (): void => {
    const s = useUpdate.getState().state
    close()
    if (s?.status === 'ready') void api.app.restartToUpdate().catch((err) => fb.error(err))
    else if (s?.status === 'installer-required')
      s.installerUrl ? void api.app.openExternal(s.installerUrl).catch((err) => fb.error(err)) : void navigate('/settings')
  }

  return { prompt: stale ? null : shown, later: close, primary }
}
