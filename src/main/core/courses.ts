// OWNER: courses-sync agent. 以下为跨模块依赖的签名桩，实现时保持签名不变。
import type { Course, CourseInspectResult, CourseStatus } from '@shared/types'
import type { AppContext } from './context'

/** 解析链接 + 调 GitHub API 判断是否 fork、找到课程库（同协议）、默认分支 */
export async function inspectCourseUrl(_ctx: AppContext, _originUrl: string): Promise<CourseInspectResult> {
  throw new Error('未实现')
}

/** 校验 GitHub 链接、生成 Course、写入配置、clone（见 cloneCourse），返回 Course */
export async function addCourse(_ctx: AppContext, _input: { originUrl: string; upstreamUrl: string | null; name?: string }): Promise<Course> {
  throw new Error('未实现')
}

/** clone course.originUrl 到 course.localPath，添加 upstream 远端并 fetch，设置提交身份。URL 可以是本地路径（测试用）。 */
export async function cloneCourse(_ctx: AppContext, _course: Course): Promise<void> {
  throw new Error('未实现')
}

export async function getCourseStatus(_ctx: AppContext, _courseId: string): Promise<CourseStatus> {
  throw new Error('未实现')
}

export async function listCourseStatuses(_ctx: AppContext): Promise<CourseStatus[]> {
  throw new Error('未实现')
}

/** 计算课程状态并发送 { type: 'course-status' } 事件；任何模块改变了仓库状态后都应调用 */
export async function emitCourseStatus(_ctx: AppContext, _courseId: string): Promise<void> {
  throw new Error('未实现')
}
