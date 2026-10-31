import UpdatePromptDialog from '../ui/UpdatePromptDialog'
import { useUpdatePrompt } from '../hooks/useUpdatePrompt'

/** 新版本下载好了弹一次窗（每个版本一次，见 useUpdatePrompt）；放在全局布局里，在哪个页面都能弹 */
export default function UpdatePrompt(): React.JSX.Element | null {
  const { prompt, later, primary } = useUpdatePrompt()
  if (!prompt) return null
  return <UpdatePromptDialog open kind={prompt.kind} version={prompt.version} notes={prompt.notes} onPrimary={primary} onLater={later} />
}
