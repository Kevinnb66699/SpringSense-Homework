import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { TeacherFeedback, TeacherFeedbackContent } from '@shared/types'
import { toFileUrl } from '@shared/fileUrl'
import { blobWebUrl } from '@shared/githubUrl'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useAssignments } from '../store/assignments'
import { useCourses } from '../store/courses'
import { useManual } from '../store/manualAssignments'
import { feedbackKey, useTeacherFeedback } from '../store/teacherFeedback'
import { errorText, parentDir } from './fileKind'
import type { Loaded } from './useClassmateViewer'

/** 评语所在的文件夹是哪个作业：title = 作业标题（老师的作业、你手动添加的作业）；known = 能在作业工作区里打开 */
export function useFeedbackPlace(): (courseId: string, dir: string) => { title: string | null; known: boolean } {
  const assignments = useAssignments((s) => s.items)
  const folders = useManual((s) => s.folders)
  return (courseId, dir) => {
    if (!dir) return { title: null, known: false }
    const a = assignments.find((x) => x.courseId === courseId && x.dir === dir) ?? Object.values(folders).find((x) => x.courseId === courseId && x.dir === dir)
    return { title: a ? a.title || a.dir : null, known: !!a }
  }
}

/**
 * 评语窗口（只读）：打开的是哪份评语（store 里的 viewing）、同一个文件夹里的其它评语（可以切换）、内容（作业库上的版本，主进程用 git 读，
 * 不读你电脑上的文件）。读出来了就记为看过这个版本。「打开作业」进作业工作区，「在 GitHub 上查看」打开作业库网页上的这个文件
 */
export function useFeedbackViewer() {
  const navigate = useNavigate()
  const fb = useFeedback()
  const place = useFeedbackPlace()
  const target = useTeacherFeedback((s) => s.viewing)
  const items = useTeacherFeedback((s) => s.items)
  const statuses = useCourses((s) => s.statuses)
  const [contentOf, setContentOf] = useState<{ key: string; value: Loaded<TeacherFeedbackContent> } | null>(null)
  const [attempt, setAttempt] = useState(0)

  const files = target ? items.filter((f) => f.courseId === target.courseId && f.dir === target.dir) : []
  const current = (target && files.find((f) => f.path === target.path)) || null
  const courseId = current?.courseId ?? null
  const path = current?.path ?? null
  const key = current ? `${feedbackKey(current)}\0${attempt}` : null
  const content: Loaded<TeacherFeedbackContent> | null = key ? (contentOf?.key === key ? contentOf.value : { loading: true }) : null

  useEffect(() => {
    if (!courseId || !path || !key) return
    let cancelled = false
    setContentOf({ key, value: { loading: true } })
    api.feedback
      .read(courseId, path)
      .then((data) => {
        if (cancelled) return
        setContentOf({ key, value: { loading: false, data } })
        // 打开了就算看过（读到的这个版本）
        void useTeacherFeedback.getState().markSeen(courseId, path, data.blob)
      })
      .catch((err) => !cancelled && setContentOf({ key, value: { loading: false, error: errorText(err) } }))
    return () => {
      cancelled = true
    }
  }, [courseId, path, key])

  const course = target ? statuses.find((s) => s.course.id === target.courseId)?.course : undefined
  const webUrl = (p: string): string | null => (course ? blobWebUrl(course.originUrl, course.branch, p) : null)
  const where = target ? place(target.courseId, target.dir) : { title: null, known: false }
  const close = (): void => useTeacherFeedback.getState().close()

  return {
    open: !!target,
    target,
    /** 这个文件夹里的评语（新的在前） */
    files,
    /** 正在看的那份；被删掉了（作业库上已经没有了）为 null */
    current,
    content,
    courseName: course?.name ?? current?.courseName ?? null,
    /** 作业标题；不是作业文件夹（放在仓库根目录、课程库里没有的文件夹）为 null */
    title: where.title,
    /** 能在作业工作区里打开 */
    canOpenAssignment: where.known,
    select: (f: TeacherFeedback): void => {
      if (target) useTeacherFeedback.getState().open(target.courseId, target.dir, f.path)
    },
    retry: (): void => setAttempt((n) => n + 1),
    close,
    /** Markdown 里相对路径的前缀（图片等，按你电脑上的文件夹找） */
    linkBase: (p: string): string => (target ? toFileUrl(target.courseId, parentDir(p)).replace(/\/?$/, '/') : ''),
    webUrl,
    /** 在 GitHub 上查看（作业库网页上的这个文件） */
    openWeb: (p: string): void => {
      const url = webUrl(p)
      if (url) void api.app.openExternal(url).catch((err) => fb.error(err, '打开链接失败'))
      else fb.warning('这门课的作业库不在 GitHub 上，没有网页可以打开')
    },
    /** Markdown 里指向仓库里文件的链接：是这个文件夹里的另一份评语就切过去，否则在 GitHub 上看（作业库上的版本） */
    openFile: (p: string): void => {
      const other = files.find((f) => f.path === p)
      if (other && target) useTeacherFeedback.getState().open(target.courseId, target.dir, other.path)
      else {
        const url = webUrl(p)
        if (url) void api.app.openExternal(url).catch((err) => fb.error(err, '打开链接失败'))
      }
    },
    /** 进作业工作区（关掉评语窗口、提示和「老师的评语」列表） */
    openAssignment: (): void => {
      if (!target || !where.known) return
      useTeacherFeedback.getState().close()
      useTeacherFeedback.getState().closePrompt()
      useTeacherFeedback.getState().closeList()
      void navigate(`/assignment/${encodeURIComponent(target.courseId)}/${encodeURIComponent(target.dir)}`)
    }
  }
}

export type FeedbackViewerState = ReturnType<typeof useFeedbackViewer>
