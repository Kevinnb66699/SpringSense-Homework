import type { TeacherFeedback as Feedback } from '@shared/types'
import { useFeedbackPrompt } from '../../hooks/useFeedbackPrompt'
import { useClosingModal } from '../../hooks/useClosingModal'
import { useFeedbackPlace, useFeedbackViewer } from '../../hooks/useFeedbackViewer'
import FeedbackPromptModal, { type FeedbackPromptItem } from './FeedbackPromptModal'
import FeedbackViewer from './FeedbackViewer'

/**
 * 老师的评语：刷新后弹出的「老师给了新的评语」、看板上点开的「老师的评语」（全部评语）和评语窗口（卡片上的「评语」也打开它）。
 * 在应用外壳里挂一次，任何页面都会弹
 */
export default function TeacherFeedback(): React.JSX.Element {
  const prompt = useFeedbackPrompt()
  const viewer = useFeedbackViewer()
  const place = useFeedbackPlace()
  const rows = (list: Feedback[]): FeedbackPromptItem[] => list.map((f) => ({ feedback: f, title: place(f.courseId, f.dir).title }))
  // 关的时候留到关闭的动画放完，内容停在关之前的样子（useClosingModal）
  const fresh = useClosingModal(prompt.open, rows(prompt.items))
  const all = useClosingModal(prompt.list.open, rows(prompt.list.items))
  const shown = useClosingModal(viewer.open, viewer)
  return (
    <>
      {fresh.mounted && <FeedbackPromptModal open={prompt.open} afterClose={fresh.afterClose} items={fresh.value} onView={prompt.view} onClose={prompt.close} />}
      {all.mounted && <FeedbackPromptModal all open={prompt.list.open} afterClose={all.afterClose} items={all.value} onView={prompt.view} onClose={prompt.list.close} />}
      {/* 在提示后面渲染：从提示里点「查看」时盖在提示上面，关掉评语还回到提示 */}
      {shown.mounted && <FeedbackViewer v={shown.value} open={viewer.open} afterClose={shown.afterClose} />}
    </>
  )
}
