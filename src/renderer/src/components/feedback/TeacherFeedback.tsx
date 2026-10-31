import { useFeedbackPrompt } from '../../hooks/useFeedbackPrompt'
import { useFeedbackPlace, useFeedbackViewer } from '../../hooks/useFeedbackViewer'
import FeedbackPromptModal from './FeedbackPromptModal'
import FeedbackViewer from './FeedbackViewer'

/** 老师的评语：刷新后弹出的「老师给了新的评语」和评语窗口（卡片上的「评语」也打开它）。在应用外壳里挂一次，任何页面都会弹 */
export default function TeacherFeedback(): React.JSX.Element {
  const prompt = useFeedbackPrompt()
  const viewer = useFeedbackViewer()
  const place = useFeedbackPlace()
  return (
    <>
      {prompt.open && (
        <FeedbackPromptModal
          items={prompt.items.map((f) => ({ feedback: f, title: place(f.courseId, f.dir).title }))}
          onView={prompt.view}
          onClose={prompt.close}
        />
      )}
      {/* 在提示后面渲染：从提示里点「查看」时盖在提示上面，关掉评语还回到提示 */}
      {viewer.open && <FeedbackViewer v={viewer} />}
    </>
  )
}
