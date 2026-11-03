import type { ConflictState } from '@shared/types'

export interface ConflictLabels {
  /** 两栏标题 */
  mine: string
  incoming: string
  /** 两栏标题下的小字 */
  mineCaption: string
  incomingCaption: string
  /** 对方的简称：课程库 / 远端作业库 / 更新后的版本 */
  from: string
  keepMine: string
  takeIncoming: string
  /** 已选好时按钮上的文字（前面带 ✓） */
  keptMine: string
  tookIncoming: string
  /** 传入的一方删除了文件、我这边修改过 */
  incomingDeleted: string
  /** 我这边删除了文件、传入的一方修改过 */
  mineDeleted: string
  /** 共同祖先里没有、只有我这边有（对方移动/重命名了文件夹，git 把我的文件跟着移了过来） */
  onlyMine: string
  /** 共同祖先里没有、只有传入的一方有 */
  onlyIncoming: string
  /** 文件标题下的一句 */
  onlyMineHint: string
  onlyIncomingHint: string
  /** 对方那一栏没有这个文件时的说明 */
  goneFromIncoming: string
  goneFromMine: string
  /** 对比里只有一边有的几行 */
  onlyMineLines: string
  onlyIncomingLines: string
  /** 对比里的一处不同正好是一处冲突时的说明：两边都改了这几行 / 都改了文件末尾 */
  bothChanged(lines: number): string
  bothChangedEnd: string
  /** 已解决的说明条 */
  resolvedMine: string
  resolvedIncoming: string
  /** 手动编辑时每处冲突上方的快捷选择 */
  lensMine: string
  lensIncoming: string
  /** 手动编辑时冲突标记后面显示的名字（代替 HEAD / upstream/main 等 git 的写法） */
  markerMine: string
  markerIncoming: string
  /** 放弃确认框里的「受影响的对象」 */
  abortWhat: string
  abortConsequence: string
}

const theseLines = (n: number): string => (n === 1 ? '这一行' : n === 2 ? '这两行' : '这几行')

/** 按冲突类型（merge/stash）与来源（课程库/远端作业库）给出界面文案 */
export function conflictLabels(state: Pick<ConflictState, 'kind' | 'source'>): ConflictLabels {
  if (state.kind === 'stash') {
    return {
      mine: '你未提交的修改',
      incoming: '更新后的版本',
      mineCaption: '还没提交，只在这台电脑上',
      incomingCaption: state.source === 'upstream' ? '包含刚拉下来的课程更新' : '包含刚合并进来的远端提交',
      from: '更新后的版本',
      keepMine: '保留我的',
      takeIncoming: '采用更新后的',
      keptMine: '已保留我的',
      tookIncoming: '已采用更新后的',
      incomingDeleted: '更新后的版本中已删除此文件，你未提交的修改改动过它',
      mineDeleted: '你未提交的修改中删除了此文件，但更新后的版本修改过它',
      onlyMine: '这个文件只存在于你未提交的修改中（更新后的版本移动或重命名了文件夹，你的文件被跟着移到了这里），建议保留。',
      onlyIncoming: '这个文件只存在于更新后的版本中（你移动或重命名过文件夹，新文件被跟着移到了这里），建议保留。',
      onlyMineHint: '只存在于你这边',
      onlyIncomingHint: '只存在于更新后的版本这边',
      goneFromIncoming: '更新后的版本里没有这个文件',
      goneFromMine: '你未提交的修改里没有这个文件',
      onlyMineLines: '只有你未提交的修改里有这几行',
      onlyIncomingLines: '只有更新后的版本里有这几行',
      bothChanged: (n) => `你的修改和更新后的版本都改了${theseLines(n)}`,
      bothChangedEnd: '你的修改和更新后的版本都改了文件末尾',
      resolvedMine: '已解决：保留你未提交的修改。',
      resolvedIncoming: '已解决：采用更新后的版本，你对这个文件未提交的修改会被替换。',
      lensMine: '采用我的',
      lensIncoming: '采用更新后的',
      markerMine: '你未提交的修改',
      markerIncoming: '更新后的版本',
      abortWhat: '',
      abortConsequence: ''
    }
  }
  const from = state.source === 'upstream' ? '课程库' : '远端作业库'
  const upstream = state.source === 'upstream'
  return {
    mine: '我的版本',
    incoming: `${from}的版本`,
    mineCaption: upstream ? '你作业库里的内容' : '这台电脑上的内容',
    incomingCaption: upstream ? '老师更新后的内容' : '作业库上的内容（比如老师的批注）',
    from,
    keepMine: '保留我的',
    takeIncoming: `采用${from}的`,
    keptMine: '已保留我的',
    tookIncoming: `已采用${from}的`,
    incomingDeleted: `${from}已删除此文件，你修改过它`,
    mineDeleted: `你删除了此文件，但${from}修改过它`,
    onlyMine: `这个文件只存在于你这边（${from}移动或重命名了文件夹，你的文件被跟着移到了这里），建议保留。`,
    onlyIncoming: `这个文件只存在于${from}的一边（你移动或重命名过文件夹，${from}新增的文件被跟着移到了这里），建议保留。`,
    onlyMineHint: '只存在于你这边',
    onlyIncomingHint: `只存在于${from}这边`,
    goneFromIncoming: `${from}里已经没有这个文件`,
    goneFromMine: '你这边已经没有这个文件',
    onlyMineLines: '只有你这边有这几行',
    onlyIncomingLines: `只有${from}有这几行`,
    bothChanged: (n) => `${upstream ? '你和老师' : '两边'}都改了${theseLines(n)}`,
    bothChangedEnd: `${upstream ? '你和老师' : '两边'}都改了文件末尾`,
    resolvedMine: `已解决：保留你的版本，${from}对这个文件的改动不会合进来。`,
    resolvedIncoming: `已解决：采用${from}的版本，你对这个文件的改动会被替换。`,
    lensMine: '采用我的',
    lensIncoming: `采用${from}的`,
    markerMine: '我的版本',
    markerIncoming: `${from}的版本`,
    abortWhat: upstream ? '合并课程库的更新' : '合并远端作业库的提交',
    abortConsequence: upstream
      ? '文件会回到拉取课程更新之前的样子，已经选好的处理结果也会丢掉。老师的这次更新先不合进来，下次刷新时还会提示你。'
      : '文件会回到合并之前的样子，已经选好的处理结果也会丢掉。你的提交还在这台电脑上，下次刷新或推送时会再合并远端作业库。'
  }
}

/** 页面顶部说明条的文字：前半句（加粗课程代号或标题）+ 后半句 */
export function conflictIntro(state: ConflictState, code: string): { lead: string; strong: string; tail: string } {
  const n = state.files.length
  const tail = '逐个选择要保留的版本，全部处理完后点「完成合并」。'
  if (state.kind === 'stash') {
    const what = state.source === 'upstream' ? '刚拉下来的课程更新' : '刚合并进来的远端提交'
    return { lead: '', strong: '恢复你之前未提交的修改时出现冲突', tail: `：有 ${n} 个文件和${what}改到了同一处。${tail}` }
  }
  if (state.source === 'origin')
    return { lead: '合并 ', strong: code, tail: ` 远端作业库里的提交（例如老师在作业库里写的评语、批注，或你在别的电脑上提交过）时，有 ${n} 个文件和你的修改冲突。${tail}` }
  return { lead: '拉取 ', strong: code, tail: ` 课程库更新时，有 ${n} 个文件和你的修改冲突。${tail}` }
}

/** 顶栏副标题 */
export function conflictSubtitle(state: Pick<ConflictState, 'kind' | 'source'>): string {
  if (state.kind === 'stash') return '放回你未提交的修改'
  return state.source === 'upstream' ? '拉取课程库更新' : '合并远端作业库的提交'
}
