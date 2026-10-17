import { Spin } from 'antd'
import type { ConflictChoice, ConflictFile, ConflictKind, FileContent } from '@shared/types'
import type { ConflictResolution, ConflictVersions } from '../../hooks/useConflictResolver'
import { cx, splitPath } from '../../ui/format'
import { isImagePath } from '../../ui/gitStatus'
import { IconCheckCircle, IconPencil } from '../../ui/icons'
import { BinaryFigure, GonePane } from './BinaryPane'
import ConflictCompare, { CodePane } from './ConflictCompare'
import { IconInfo } from './icons'
import type { ConflictLabels } from './labels'
import ManualEditor from './ManualEditor'
import SideHeads, { type PickButton } from './SideHeads'
import styles from './conflict.module.css'

interface Props {
  file: ConflictFile
  kind: ConflictKind
  source: 'upstream' | 'origin'
  labels: ConflictLabels
  versions: ConflictVersions | null
  loading: boolean
  editing: boolean
  draft: string
  /** 文件里的冲突块数（看过才知道） */
  hunks?: number
  /** 这次打开页面期间怎么解决的 */
  resolution?: ConflictResolution
  /** 正在执行的操作 */
  busy: 'resolve' | 'save' | 'complete' | 'abort' | null
  /** 我的头像字母（GitHub 用户名首字母） */
  mineLetter: string
  onDraftChange(value: string): void
  onChoose(choice: ConflictChoice): void
  onStartEdit(): void
  onCancelEdit(): void
  onSaveEdit(): void
}

/** 一个版本的内容：文本按行显示，图片显示图片；没有这个文件时显示占位 */
function Pane({
  path,
  content,
  label,
  gone
}: {
  path: string
  content: FileContent | null
  label: string
  gone: { title: string; text: string; moved?: boolean }
}): React.JSX.Element {
  if (!content) return <GonePane {...gone} />
  if (content.kind === 'text') return <CodePane text={content.content} label={label} />
  return <BinaryFigure path={path} content={content} label={label} />
}

/** 单个冲突文件的处理区：两个版本对比、保留我的 / 采用传入的 / 手动编辑 */
export default function ConflictFileView(props: Props): React.JSX.Element {
  const { file, labels, versions, busy } = props
  const { dir, name } = splitPath(file.path)
  const image = isImagePath(file.path)
  const working = versions?.working ?? null
  const canEdit = !file.binary && working?.kind === 'text'
  // 共同祖先里没有、只有一方有：是那一方新增或被跟着移过来的文件，不是另一方删除了它 → 只提供保留
  const onlySide: ConflictChoice | null = file.baseExists
    ? null
    : file.mineExists && !file.incomingExists
      ? 'mine'
      : !file.mineExists && file.incomingExists
        ? 'incoming'
        : null
  const incomingGone = !onlySide && !file.incomingExists
  const mineGone = !onlySide && !file.mineExists
  const ready = !props.editing && !props.loading && !!versions

  // 文件标题下的一句
  let hint: string
  let warn = false
  if (props.editing) hint = '手动编辑 · 带冲突标记'
  else if (file.resolved) hint = '已处理 · 想换一种处理方式，可以重新选择'
  else if (onlySide) hint = onlySide === 'mine' ? labels.onlyMineHint : labels.onlyIncomingHint
  else if (incomingGone || mineGone) {
    hint = incomingGone ? labels.incomingDeleted : labels.mineDeleted
    warn = true
  } else if (file.binary) hint = image ? '图片没法合并，只能二选一' : '二进制文件没法合并，只能二选一'
  else hint = props.hunks ? `文本文件 · ${props.hunks} 处冲突，选一边保留，或者手动合并` : '文本文件 · 选一边保留，或者手动合并'

  const choose = (c: ConflictChoice) => () => props.onChoose(c)
  const disabled = busy !== null
  const mineAvatar = props.kind === 'stash' ? ({ kind: 'draft' } as const) : ({ kind: 'letter', letter: props.mineLetter } as const)
  const incomingIcon = props.source === 'upstream' ? 'book' : 'github'

  const body = (): React.ReactNode => {
    if (props.loading)
      return (
        <div className={styles.center}>
          <Spin />
        </div>
      )
    if (!versions)
      return (
        <div className={styles.center}>
          <span className={styles.loadError}>无法读取这个文件的内容</span>
        </div>
      )

    // 已解决：说明条 + 可以重新选择 + 现在的内容
    if (file.resolved) {
      const how = props.resolution
      const text = how === 'mine' ? labels.resolvedMine : how === 'incoming' ? labels.resolvedIncoming : how === 'manual' ? '已解决：用你手动合并后的内容。' : '已解决：下面是这个文件现在的内容。'
      return (
        <>
          <div className={styles.resolvedBar} role="status">
            <IconCheckCircle size={16} strokeWidth={2} />
            <span>{text}</span>
          </div>
          <SideHeads
            mineAvatar={mineAvatar}
            incomingIcon={incomingIcon}
            mine={{
              title: labels.mine,
              caption: labels.mineCaption,
              dim: how === 'incoming',
              disabled,
              button: { label: how === 'mine' ? labels.keptMine : labels.keepMine, on: how === 'mine', onClick: choose('mine') }
            }}
            incoming={{
              title: labels.incoming,
              caption: labels.incomingCaption,
              dim: how === 'mine',
              disabled,
              button: {
                label: how === 'incoming' ? labels.tookIncoming : labels.takeIncoming,
                on: how === 'incoming',
                onClick: choose('incoming')
              }
            }}
          />
          <div className={styles.nowLabel}>现在的内容</div>
          <div className={cx(styles.pair, styles.body)}>
            <Pane path={file.path} content={working} label="现在的内容" gone={{ title: '现在没有这个文件', text: '你选的这一边没有这个文件，完成合并后它会从作业文件夹里删掉。' }} />
          </div>
        </>
      )
    }

    const { mine, incoming } = versions
    let mineBtn: PickButton | null
    let incomingBtn: PickButton | null
    if (onlySide) {
      const keep = { label: '保留这个文件', onClick: choose(onlySide) }
      mineBtn = onlySide === 'mine' ? keep : null
      incomingBtn = onlySide === 'incoming' ? keep : null
    } else {
      const suffixMine = incomingGone ? '（留下文件）' : mineGone ? '（删除文件）' : ''
      const suffixIncoming = incomingGone ? '（删除文件）' : mineGone ? '（留下文件）' : ''
      mineBtn = { label: labels.keepMine + suffixMine, onClick: choose('mine') }
      incomingBtn = { label: labels.takeIncoming + suffixIncoming, onClick: choose('incoming') }
    }

    const gone = (side: 'mine' | 'incoming'): { title: string; text: string; moved?: boolean } =>
      onlySide
        ? { title: '这边没有这个文件', text: '不是被删除了：文件夹被移动或重命名过，文件被跟着移到了这里。选「保留这个文件」就好。', moved: true }
        : side === 'incoming'
          ? { title: labels.goneFromIncoming, text: `选「${labels.takeIncoming}」，你电脑上的这份也会被删掉。` }
          : { title: labels.goneFromMine, text: `选「${labels.keepMine}」，这个文件会被删掉。` }

    return (
      <>
        {onlySide && (
          <div className={styles.note}>
            <IconInfo size={14} />
            <span>{onlySide === 'mine' ? labels.onlyMine : labels.onlyIncoming}</span>
          </div>
        )}
        <SideHeads
          mineAvatar={mineAvatar}
          incomingIcon={incomingIcon}
          mine={{
            title: labels.mine,
            caption: mineGone || onlySide === 'incoming' ? '没有这个文件' : labels.mineCaption,
            disabled,
            button: mineBtn
          }}
          incoming={{
            title: labels.incoming,
            caption: incomingGone || onlySide === 'mine' ? '没有这个文件' : labels.incomingCaption,
            disabled,
            button: incomingBtn
          }}
        />
        {mine?.kind === 'text' && incoming?.kind === 'text' ? (
          <ConflictCompare mine={mine.content} incoming={incoming.content} labels={labels} conflicts={props.hunks} />
        ) : (
          <div className={cx(styles.pair, styles.body)}>
            <Pane path={file.path} content={mine} label={labels.mine} gone={gone('mine')} />
            <Pane path={file.path} content={incoming} label={labels.incoming} gone={gone('incoming')} />
          </div>
        )}
      </>
    )
  }

  return (
    <section className={styles.section} aria-label="处理冲突">
      <div className={styles.fileHead}>
        <span className={styles.fileHeadMain}>
          <span className={styles.filePath} title={file.path}>
            <span className={styles.fileDir}>{dir}</span>
            {name}
          </span>
          <span className={cx(styles.fileHint, warn && styles.fileHintWarn)}>{hint}</span>
        </span>
        {ready && canEdit && (
          <button type="button" className={styles.btn} disabled={disabled} onClick={props.onStartEdit}>
            <IconPencil size={14} strokeWidth={2} />
            手动编辑
          </button>
        )}
      </div>
      {props.editing ? (
        <ManualEditor
          draft={props.draft}
          onChange={props.onDraftChange}
          mineFirst={props.kind === 'merge'}
          labels={labels}
          saving={busy === 'save'}
          disabled={disabled}
          onBack={props.onCancelEdit}
          onSave={props.onSaveEdit}
        />
      ) : (
        body()
      )}
    </section>
  )
}
