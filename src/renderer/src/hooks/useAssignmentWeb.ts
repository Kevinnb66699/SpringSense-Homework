import { commitWebUrl, treeWebUrl } from '@shared/githubUrl'
import { api } from '../lib/api'
import { useFeedback } from '../lib/feedback'
import { useCourses } from '../store/courses'

/** 按钮写的是「在 GitHub 上查看」：作业库在别的网站（gitee 等）时不给链接 */
const onGithub = (url: string | null): string | null => (url?.startsWith('https://github.com/') ? url : null)

/** 作业在 GitHub 网页上的位置（推送成功后「在 GitHub 上查看」）：作业库里这个作业文件夹、某次提交；open 用系统浏览器打开 */
export function useAssignmentWeb(courseId: string, dir: string) {
  const feedback = useFeedback()
  const course = useCourses((s) => s.statuses.find((x) => x.course.id === courseId)?.course)
  return {
    /** github.com/你/作业库/tree/分支/作业文件夹；认不出作业库链接、不在 GitHub 上时 null */
    folderUrl: course ? onGithub(treeWebUrl(course.originUrl, course.branch, dir)) : null,
    /** 这次提交的页面（只推送、没有新提交时没有 sha） */
    commitUrl: (sha: string | null | undefined): string | null => (course && sha ? onGithub(commitWebUrl(course.originUrl, sha)) : null),
    open: (url: string): void => void api.app.openExternal(url).catch((err) => feedback.error(err, '打开链接失败'))
  }
}
