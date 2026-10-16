import type { ConflictState } from '@shared/types'

export interface ConflictLabels {
  mine: string
  incoming: string
  keepMine: string
  takeIncoming: string
  /** 传入的一方删除了文件、我这边修改过 */
  incomingDeleted: string
  /** 我这边删除了文件、传入的一方修改过 */
  mineDeleted: string
  /** 共同祖先里没有、只有我这边有（对方移动/重命名了文件夹，git 把我的文件跟着移了过来） */
  onlyMine: string
  /** 共同祖先里没有、只有传入的一方有 */
  onlyIncoming: string
}

/** 按冲突类型（merge/stash）与来源（课程库/远端作业库）给出界面文案 */
export function conflictLabels(state: Pick<ConflictState, 'kind' | 'source'>): ConflictLabels {
  if (state.kind === 'stash') {
    return {
      mine: '你未提交的修改',
      incoming: '更新后的版本',
      keepMine: '保留我未提交的修改',
      takeIncoming: '采用更新后的版本',
      incomingDeleted: '更新后的版本中已删除此文件，你未提交的修改改动过它。',
      mineDeleted: '你未提交的修改中删除了此文件，但更新后的版本修改过它。',
      onlyMine: '这个文件只存在于你未提交的修改中（更新后的版本移动或重命名了文件夹，你的文件被跟着移到了这里），建议保留。',
      onlyIncoming: '这个文件只存在于更新后的版本中（你移动或重命名过文件夹，新文件被跟着移到了这里），建议保留。'
    }
  }
  const from = state.source === 'upstream' ? '课程库' : '远端作业库'
  return {
    mine: '我的版本',
    incoming: `${from}的版本`,
    keepMine: '保留我的',
    takeIncoming: `采用${from}的`,
    incomingDeleted: `${from}已删除此文件，你修改过它。`,
    mineDeleted: `你删除了此文件，但${from}修改过它。`,
    onlyMine: `这个文件只存在于你这边（${from}移动或重命名了文件夹，你的文件被跟着移到了这里），建议保留。`,
    onlyIncoming: `这个文件只存在于${from}的一边（你移动或重命名过文件夹，${from}新增的文件被跟着移到了这里），建议保留。`
  }
}

export function conflictIntro(state: ConflictState, courseName: string): string {
  const n = state.files.length
  const tail = '逐个选择要保留的版本，全部处理完后点「完成合并」。'
  if (state.kind === 'stash') return `恢复你之前未提交的修改时，有 ${n} 个文件和 ${courseName} 的更新冲突。${tail}`
  if (state.source === 'origin')
    return `合并 ${courseName} 远端作业库里的提交（例如在别的电脑上提交过）时，有 ${n} 个文件和你的修改冲突。${tail}`
  return `拉取 ${courseName} 课程库更新时，有 ${n} 个文件和你的修改冲突。${tail}`
}
