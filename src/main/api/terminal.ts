import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { UserError } from '../core/errors'
import type { TerminalManager } from '../core/terminal'

/** key = `${courseId}/${dir}`：作业文件夹（终端从这里开始）；不是已添加课程里的作业文件夹就报错 */
function assignmentFolder(ctx: AppContext, key: unknown): string {
  if (typeof key !== 'string') throw new UserError('参数不对')
  const slash = key.indexOf('/')
  const dir = slash > 0 ? key.slice(slash + 1) : ''
  if (!dir || dir.includes('/') || dir === '.' || dir === '..') throw new UserError('参数不对')
  const course = ctx.config.course(key.slice(0, slash))
  if (!course) throw new UserError('找不到这门课')
  const folder = join(course.localPath, dir)
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(`找不到作业文件夹：${folder}`)
  return folder
}

export function createTerminalApi(ctx: AppContext, terminals: TerminalManager): Api['terminal'] {
  return {
    open: async (key, size) => terminals.open(key, assignmentFolder(ctx, key), size ?? { cols: 80, rows: 24 }),
    write: async (id, data) => terminals.write(id, data),
    resize: async (id, cols, rows) => terminals.resize(id, cols, rows),
    close: async (id) => terminals.close(id),
    ack: async (id, chars) => terminals.ack(id, chars),
    detach: async (id) => terminals.detach(id)
  }
}
