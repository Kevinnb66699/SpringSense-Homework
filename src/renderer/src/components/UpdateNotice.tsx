import { useNavigate } from 'react-router-dom'
import UpdatePill from '../ui/UpdatePill'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useUpdate } from '../store/update'

/** 顶栏的更新提示：新版本下载好了 →「重启以更新」；需要新安装包 → 打开下载页（没有下载地址就去设置页看说明） */
export default function UpdateNotice(): React.JSX.Element | null {
  const navigate = useNavigate()
  const fb = useFeedback()
  const state = useUpdate((s) => s.state)
  if (!state?.version) return null
  if (state.status === 'ready')
    return <UpdatePill kind="ready" version={state.version} onClick={() => void api.app.restartToUpdate().catch((err) => fb.error(err))} />
  if (state.status === 'installer-required') {
    const url = state.installerUrl
    return (
      <UpdatePill
        kind="installer"
        version={state.version}
        onClick={() => (url ? void api.app.openExternal(url).catch((err) => fb.error(err)) : navigate('/settings'))}
      />
    )
  }
  return null
}
