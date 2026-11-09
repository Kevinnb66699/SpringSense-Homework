import { useState } from 'react'
import { Button, Checkbox, Input, Switch } from 'antd'
import type { ChangedFile, FileGitStatus } from './types'
import { cx, formatShortTime, splitPath } from './format'
import { GIT_MARKS } from './gitStatus'
import { IconAlertTriangle, IconCheck, IconCheckCircle, IconCloudCheck, IconCloudOff, IconExternal, IconFolder, IconSparkles, IconSpinner, IconUndo, IconUpload } from './icons'
import HelpHint from '../components/guide/HelpHint'
import styles from './SubmitPanel.module.css'

/** idle 填写中；running 提交中（看 step）；success 已推送；failed 已在本地提交但推送失败 */
export type SubmitPhase = 'idle' | 'running' | 'success' | 'failed'

export interface SubmitPanelProps {
  /** 作业文件夹名，用来把路径显示成相对路径 */
  dir: string
  /** 要显示的改动（容器按「显示作业文件夹外的改动」过滤好） */
  files: ChangedFile[]
  /** 勾选的 path */
  selected: string[]
  /** 作业文件夹外的改动数，显示在开关旁 */
  outsideCount?: number
  showOutside: boolean
  message: string
  /** 提交说明下面的小字，如「根据改动自动生成，可以修改」 */
  messageHint?: string
  /** 「提交到你的作业库 Kevinnb66699/2026-PHY1」 */
  repoLabel?: string
  loading?: boolean
  error?: string | null
  /** 这门课有未解决的冲突：禁用提交 */
  inConflict?: boolean
  /** 我还有几次提交没推送到 GitHub（只在这台电脑上，老师看不到；只在 idle 时提示） */
  unpushedCount?: number
  /** 没推送的提交不是这个作业的（这门课别处的）：换一种说法 */
  unpushedElsewhere?: boolean
  /** 上次推送失败的原因，如「网络超时」 */
  lastPushError?: string | null
  phase: SubmitPhase
  /** running 时：0 添加 → 1 提交 → 2 推送 */
  step?: 0 | 1 | 2
  /** success 时的短 sha */
  resultSha?: string | null
  /** failed 时的原因 */
  pushError?: string | null
  /** 正在重试推送 */
  pushing?: boolean
  /** running 时正在提交的文件（不传则用勾选的文件） */
  runningFiles?: ChangedFile[]
  /** 没有改动时下面那行小字（默认「在左边编辑或添加文件后，改动会出现在这里」） */
  emptyText?: string
  /** 没有改动时显示「最近一次提交：10月15日 21:12 · 已推送」 */
  lastCommit?: { date: string; pushed: boolean } | null
  now?: Date
  onToggle(path: string, checked: boolean): void
  onToggleAll(checked: boolean): void
  onShowOutsideChange(value: boolean): void
  onMessageChange(value: string): void
  onSubmit(): void
  onPush(): void
  onDiscard(file: ChangedFile): void
  onDismissResult(): void
  onShowDetail?(): void
  onGoConflict?(): void
  /** 推送成功后「在 GitHub 上查看」：打开作业库里的这个作业文件夹（不传则不显示） */
  onOpenWeb?(): void
  /** 推送成功后点短 sha：打开这次提交的页面（不传则 sha 只是文字；只重试推送时没有 sha） */
  onOpenCommit?(): void
  /** 「AI 检查」：提交前让 AI 对照作业要求检查一遍（不传则不显示） */
  onAiCheck?(): void
}

const STEPS = ['添加', '提交', '推送（push）'] as const
const STEP_TEXT = ['正在添加改动的文件…', '正在提交（commit）…', '正在推送到你的作业库（push）…'] as const

const DISCARD_HINT: Record<FileGitStatus, string> = {
  modified: '文件会回到上次提交时的样子。',
  added: '这个新文件会被移到废纸篓。',
  untracked: '这个新文件会被移到废纸篓。',
  deleted: '文件会恢复回来。',
  renamed: '会改回原来的名字。',
  conflicted: '冲突里的改动会丢掉。'
}

/** 作业工作区右栏「提交」：改动列表 + 提交说明 + 提交并推送，进度和结果在原位显示 */
export default function SubmitPanel(p: SubmitPanelProps): React.JSX.Element {
  const [confirming, setConfirming] = useState<string | null>(null)
  const selected = new Set(p.selected)
  const checkedCount = p.files.filter((f) => selected.has(f.path)).length
  const allChecked = p.files.length > 0 && checkedCount === p.files.length
  const canSubmit = !p.inConflict && checkedCount > 0 && p.message.trim().length > 0
  // 仓库根目录的 .gitignore（忽略规则）和作业的改动放在一起：提交作业时一起提交
  const inside = p.files.filter((f) => f.inAssignment || f.ignoreRules)
  const outside = p.files.filter((f) => !f.inAssignment && !f.ignoreRules)
  const running = p.runningFiles ?? p.files.filter((f) => selected.has(f.path))

  /** 作业文件夹内的显示成相对路径；外面的前面加 ../ */
  const displayPath = (f: ChangedFile, path = f.path): { dir: string; name: string } => {
    const sp = splitPath(path, p.dir)
    return f.inAssignment ? sp : { dir: `../${sp.dir}`, name: sp.name }
  }

  const row = (f: ChangedFile): React.JSX.Element => {
    const mark = GIT_MARKS[f.status]
    const { dir, name } = displayPath(f)
    const old = f.oldPath ? displayPath(f, f.oldPath) : null
    const asking = confirming === f.path
    return (
      <div key={f.path} className={cx(styles.fileRow, asking && styles.fileRowAsking, !f.inAssignment && styles.outside)}>
        {asking ? (
          <>
            <span className={styles.askText}>
              丢弃「{name}」的改动？{DISCARD_HINT[f.status]}
            </span>
            <button type="button" className={styles.textBtn} onClick={() => setConfirming(null)}>
              取消
            </button>
            <button
              type="button"
              className={styles.dangerBtn}
              onClick={() => {
                setConfirming(null)
                p.onDiscard(f)
              }}
            >
              丢弃
            </button>
          </>
        ) : (
          <>
            <Checkbox checked={selected.has(f.path)} onChange={(e) => p.onToggle(f.path, e.target.checked)} aria-label={`选择 ${f.path}`} />
            <span className={cx(styles.mark, styles[`mark_${mark.tone}`])} title={mark.label}>
              {mark.letter}
            </span>
            <span className={cx(styles.path, f.status === 'deleted' && styles.pathDeleted)} title={f.path}>
              {old && (
                <span className={styles.pathOld}>
                  {old.dir}
                  {old.name} →{' '}
                </span>
              )}
              <span className={styles.pathDir}>{dir}</span>
              {name}
            </span>
            {f.ignoreRules && <span className={styles.rulesNote}>忽略规则，会和作业一起提交</span>}
            <button type="button" className={styles.discard} title="丢弃此改动" onClick={() => setConfirming(f.path)}>
              <IconUndo size={13} />
              丢弃此改动
            </button>
          </>
        )}
      </div>
    )
  }

  return (
    <section className={styles.panel} aria-label="提交">
      <div className={styles.scroll}>
        {p.inConflict && (
          <div className={cx(styles.notice, styles.noticeWarn)} role="alert">
            <IconAlertTriangle size={16} className={styles.noticeIcon} />
            <div className={styles.noticeBody}>
              <strong className={styles.noticeTitle}>这门课有未解决的冲突</strong>
              <span>先把冲突处理完才能提交，你的改动都还在。</span>
              {p.onGoConflict && (
                <div className={styles.noticeActions}>
                  <button type="button" className={cx(styles.smallBtn, styles.smallWarn)} onClick={p.onGoConflict}>
                    去解决
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {!!p.unpushedCount && p.phase === 'idle' && (
          <div className={cx(styles.notice, styles.noticeDanger)} role="status">
            <IconCloudOff size={16} className={styles.noticeIcon} />
            <div className={styles.noticeBody}>
              <strong className={styles.noticeTitle}>有 {p.unpushedCount} 次提交还没推送到 GitHub</strong>
              <span>
                {p.lastPushError ? `上次推送失败：${p.lastPushError}。` : ''}
                {p.unpushedElsewhere
                  ? `这门课还有${p.unpushedCount > 1 ? '这些' : '这次'}提交不在这个作业里，只在这台电脑上、老师还看不到；点「重试推送」会一起上传。`
                  : `${p.unpushedCount > 1 ? '这些提交' : '这次提交'}现在只在这台电脑上，老师还看不到。点「重试推送」上传到你的作业库。`}
              </span>
              <div className={styles.noticeActions}>
                <button type="button" className={cx(styles.smallBtn, styles.smallDanger)} disabled={p.pushing} onClick={p.onPush}>
                  {p.pushing && <IconSpinner size={12} className={styles.spin} />}
                  {p.pushing ? '推送中…' : '重试推送'}
                </button>
                {p.onShowDetail && (
                  <button type="button" className={styles.textBtnDanger} onClick={p.onShowDetail}>
                    查看详情
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {p.loading ? (
          <div className={styles.group} aria-busy="true">
            <div className={styles.groupHead}>
              <span className={cx(styles.sk, styles.skHead)} />
            </div>
            {[72, 56, 64].map((w) => (
              <div key={w} className={styles.fileRow}>
                <span className={cx(styles.sk, styles.skBox)} />
                <span className={cx(styles.sk, styles.skLine)} style={{ width: `${w}%` }} />
              </div>
            ))}
          </div>
        ) : p.error ? (
          <div className={cx(styles.notice, styles.noticeDanger)} role="alert">
            <IconAlertTriangle size={16} className={styles.noticeIcon} />
            <div className={styles.noticeBody}>
              <strong className={styles.noticeTitle}>读不出改动列表</strong>
              <span>{p.error}</span>
            </div>
          </div>
        ) : p.phase === 'running' ? (
          <div className={cx(styles.group, styles.groupRunning)} role="group" aria-label="正在提交的文件">
            <div className={styles.groupHead}>正在提交下面 {running.length} 个文件</div>
            {running.map((f) => {
              const mark = GIT_MARKS[f.status]
              const { dir, name } = displayPath(f)
              return (
                <div key={f.path} className={styles.fileRow}>
                  <span className={cx(styles.mark, styles[`mark_${mark.tone}`])} title={mark.label}>
                    {mark.letter}
                  </span>
                  <span className={cx(styles.path, f.status === 'deleted' && styles.pathDeleted)} title={f.path}>
                    <span className={styles.pathDir}>{dir}</span>
                    {name}
                  </span>
                </div>
              )
            })}
          </div>
        ) : p.files.length === 0 ? (
          <div className={styles.empty}>
            <span className={styles.emptyIcon}>
              <IconCheck size={22} strokeWidth={2.2} />
            </span>
            <span className={styles.emptyTitle}>没有需要提交的改动</span>
            <span className={styles.emptyText}>{p.emptyText ?? '在左边编辑或添加文件后，改动会出现在这里'}</span>
            {p.lastCommit && (
              <span className={styles.lastCommit}>
                {p.lastCommit.pushed ? <IconCloudCheck size={13} /> : <IconCloudOff size={13} />}
                最近一次提交：{formatShortTime(p.lastCommit.date, p.now ?? new Date())} · {p.lastCommit.pushed ? '已推送' : '未推送'}
              </span>
            )}
          </div>
        ) : inside.length > 0 ? (
          <div className={styles.group} role="group" aria-label="改动的文件">
            <div className={styles.groupHead}>
              <Checkbox
                checked={allChecked}
                indeterminate={checkedCount > 0 && !allChecked}
                onChange={(e) => p.onToggleAll(e.target.checked)}
              >
                全选
              </Checkbox>
              <span className={styles.grow} />
              <span className={styles.count}>
                已选 {checkedCount} / {p.files.length}
              </span>
            </div>
            {inside.map(row)}
          </div>
        ) : null}

        {p.phase !== 'running' && (
          // 「?」放在 <label> 外面：不然它的名字（「说明：…」）也算进开关的名字里
          <div className={styles.outsideSwitch}>
            <label className={styles.outsideLabel}>
              <Switch size="small" checked={p.showOutside} onChange={p.onShowOutsideChange} />
              显示作业文件夹外的改动{p.outsideCount ? `（${p.outsideCount}）` : ''}
            </label>
            <HelpHint id="submitOutside" />
          </div>
        )}
        {p.phase !== 'running' && p.showOutside && !p.outsideCount && <span className={styles.outsideHint}>作业文件夹外没有改动</span>}
        {p.phase !== 'running' && outside.length > 0 && (
          <div className={styles.group} role="group" aria-label="作业文件夹外的改动">
            <div className={cx(styles.groupHead, styles.groupHeadOutside)}>
              <IconFolder size={14} />
              <span className={styles.groupTitle}>作业文件夹外</span>
              <span className={styles.grow} />
              {!inside.length && (
                <Checkbox
                  checked={allChecked}
                  indeterminate={checkedCount > 0 && !allChecked}
                  onChange={(e) => p.onToggleAll(e.target.checked)}
                  aria-label="全选"
                />
              )}
              <span className={styles.count}>{outside.length} 个</span>
            </div>
            {outside.map(row)}
          </div>
        )}
      </div>

      <footer className={styles.composer}>
        {p.phase === 'idle' && (
          <>
            <label className={styles.label} htmlFor="ss-commit-message">
              提交说明
            </label>
            <Input.TextArea
              id="ss-commit-message"
              value={p.message}
              onChange={(e) => p.onMessageChange(e.target.value)}
              autoSize={{ minRows: 3, maxRows: 6 }}
              placeholder="写一句这次改了什么"
            />
            {p.messageHint && <span className={styles.hint}>{p.messageHint}</span>}
            {p.onAiCheck && (
              <Button block icon={<IconSparkles size={16} />} onClick={p.onAiCheck} className={styles.aiCheck}>
                AI 检查
              </Button>
            )}
            <Button type="primary" size="large" block icon={<IconUpload size={16} />} disabled={!canSubmit} onClick={p.onSubmit} className={styles.submit}>
              提交并推送
            </Button>
            {p.repoLabel && <span className={styles.repo}>提交到你的作业库 {p.repoLabel}</span>}
          </>
        )}

        {p.phase === 'running' && (
          <div className={styles.progress} role="status" aria-live="polite">
            <div className={styles.steps}>
              {STEPS.map((label, i) => {
                const step = p.step ?? 0
                const state = i < step ? 'done' : i === step ? 'active' : 'pending'
                return (
                  <div key={label} className={styles.stepWrap}>
                    <div className={cx(styles.step, styles[`step_${state}`])}>
                      <span className={styles.stepDot}>
                        {state === 'done' ? (
                          <IconCheck size={14} strokeWidth={3} />
                        ) : state === 'active' ? (
                          <IconSpinner size={14} strokeWidth={2.8} className={styles.spin} />
                        ) : (
                          i + 1
                        )}
                      </span>
                      <span className={styles.stepLabel}>{label}</span>
                    </div>
                    {i < STEPS.length - 1 && <span className={cx(styles.stepLine, i < step && styles.stepLineDone)} aria-hidden="true" />}
                  </div>
                )
              })}
            </div>
            <div className={styles.stepText}>{STEP_TEXT[p.step ?? 0]}</div>
          </div>
        )}

        {p.phase === 'success' && (
          <div className={cx(styles.result, styles.resultOk)} role="status">
            <IconCheckCircle size={20} className={styles.resultIcon} />
            <div className={styles.resultBody}>
              <div className={styles.resultTitle}>已提交到你的作业库</div>
              <div className={styles.resultText}>
                {p.resultSha &&
                  (p.onOpenCommit ? (
                    <button type="button" className={cx(styles.mono, styles.shaLink)} title="在 GitHub 上查看这次提交" onClick={p.onOpenCommit}>
                      {p.resultSha}
                    </button>
                  ) : (
                    <span className={styles.mono}>{p.resultSha}</span>
                  ))}
                {p.resultSha && ' · '}刚刚
              </div>
              {p.onOpenWeb && (
                <button type="button" className={cx(styles.textBtnOk, styles.webLink)} onClick={p.onOpenWeb}>
                  <IconExternal size={13} />
                  在 GitHub 上查看
                </button>
              )}
            </div>
            <button type="button" className={styles.textBtnOk} onClick={p.onDismissResult}>
              知道了
            </button>
          </div>
        )}

        {p.phase === 'failed' && (
          <div className={cx(styles.result, styles.resultFail)} role="alert">
            <div className={styles.resultRow}>
              <IconCloudOff size={20} className={styles.resultIcon} />
              <div className={styles.resultBody}>
                <div className={styles.resultTitle}>已经提交在这台电脑上，但没能推送到 GitHub{p.pushError ? `：${p.pushError}` : ''}</div>
                <div className={styles.resultText}>改动不会丢，但老师还看不到。网络恢复后点「重试推送」就行。</div>
              </div>
            </div>
            <div className={styles.resultActions}>
              <Button danger type="primary" size="small" loading={p.pushing} onClick={p.onPush}>
                重试推送
              </Button>
              {p.onShowDetail && (
                <button type="button" className={styles.textBtnDanger} onClick={p.onShowDetail}>
                  查看详情
                </button>
              )}
              <span className={styles.grow} />
              <button type="button" className={styles.textBtnMuted} onClick={p.onDismissResult}>
                稍后再说
              </button>
            </div>
          </div>
        )}
      </footer>
    </section>
  )
}
