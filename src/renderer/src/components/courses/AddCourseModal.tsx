import { Fragment, useMemo, useState } from 'react'
import { Checkbox, Input, Modal } from 'antd'
import { buildRepoUrl, parseRepoUrl } from '@shared/githubUrl'
import type { GitProtocol } from '@shared/types'
import { ApiError } from '../../lib/api'
import { useFeedback } from '../../lib/feedback'
import { cx } from '../../ui/format'
import { IconAlertCircle, IconArrowRight, IconCheck, IconCheckCircle, IconFolder, IconGithub, IconKey, IconSpinner, IconXCircle } from '../../ui/icons'
import Btn from './Btn'
import { IconDownload, IconInfo } from './icons'
import { panelModalStyles } from './modalStyles'
import { tildePath } from './paths'
import { detectedDiffers, moveConflict, upstreamConflict, type AddCoursesFlow, type AddMode, type AddProgress, type Candidate, type Move } from './useAddCourses'
import styles from './AddCourseModal.module.css'

interface Props {
  flow: AddCoursesFlow
  hasToken: boolean
  /** 保存过 Token 但读不出来，要到设置里重新导入 */
  tokenUnreadable: boolean
  /** SSH 连接是否已测通（GitHub 认出了密钥） */
  sshConfigured: boolean
  /** 已添加课程的课程库链接，用来猜没识别出来的课程库 */
  knownUpstreams: (string | null)[]
  /** 新课程的默认存放目录 */
  reposRoot: string
  onGoSettings(): void
}

const PROTO_LABEL: Record<GitProtocol, string> = { https: 'HTTPS', ssh: 'SSH' }
const STEPS: Record<AddMode, string[]> = { links: ['粘贴链接', '确认课程库', '下载到本地'], folders: ['选择文件夹', '确认课程库', '添加'] }
const MONO: React.CSSProperties = { fontFamily: 'var(--ss-font-mono)' }

/** 识别不了的行给一句人话说明 */
function badReason(line: string): string {
  if (/^(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.-]+\/?$/i.test(line)) return '链接里缺少仓库名，应该像 https://github.com/用户名/仓库名'
  return '看不懂这个链接，应该像 https://github.com/用户名/仓库名 或 git@github.com:用户名/仓库名.git'
}

function Steps({ current, mode }: { current: number; mode: AddMode }): React.JSX.Element {
  const steps = STEPS[mode]
  return (
    <ol className={styles.steps} aria-label="添加课程的步骤">
      {steps.map((label, i) => (
        <Fragment key={label}>
          <li className={cx(styles.step, i < current && styles.stepDone, i === current && styles.stepCurrent)} aria-current={i === current ? 'step' : undefined}>
            <span className={styles.stepNum}>{i < current ? <IconCheck size={13} strokeWidth={3} /> : i + 1}</span>
            <span className={styles.stepLabel}>{label}</span>
          </li>
          {i < steps.length - 1 && <li aria-hidden="true" className={cx(styles.stepLine, i < current && styles.stepLineDone)} />}
        </Fragment>
      ))}
    </ol>
  )
}

function Proto({ protocol }: { protocol: GitProtocol }): React.JSX.Element {
  return <span className={styles.proto}>{PROTO_LABEL[protocol]}</span>
}

/** 老师组织按出现次数排序（已添加的课程 + 这次识别出来的 fork 来源） */
function upstreamOwners(urls: (string | null | undefined)[]): string[] {
  const count = new Map<string, number>()
  for (const u of urls) {
    const owner = u ? parseRepoUrl(u)?.owner : undefined
    if (owner) count.set(owner, (count.get(owner) ?? 0) + 1)
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([o]) => o)
}

/** 课程库输入框留空也有课程库：复用的仓库里已有 upstream（主进程会用它） */
const ownUpstream = (c: Candidate): boolean => c.folder?.mode === 'reuse' && !!c.folder.upstreamUrl

/** 第二步：这门课放在哪里——默认存放目录，或自己选的文件夹（可以是电脑上已有的这个仓库） */
function FolderRow({ c, reposRoot, flow }: { c: Candidate; reposRoot: string; flow: AddCoursesFlow }): React.JSX.Element {
  const path = c.folder?.localPath ?? `${reposRoot.replace(/[\\/]+$/, '')}/${c.id}`
  const plan = c.folder
  const conflict = upstreamConflict(c)
  // 仓库现在不在作业库的默认分支上：之后提交都会推到这个分支
  const defaultBranch = c.inspect?.defaultBranch
  const otherBranch = plan?.mode === 'reuse' && !!defaultBranch && plan.branch !== defaultBranch
  return (
    <div className={styles.manual}>
      <span className={styles.label}>存放位置</span>
      <div className={styles.folderRow}>
        <span className={styles.folderPath} title={path}>
          {tildePath(path)}
        </span>
        {!plan && <span className={styles.folderTag}>默认位置</span>}
        <Btn size="sm" icon={<IconFolder size={13} />} loading={c.choosingFolder} onClick={() => flow.chooseFolder(c.id)}>
          选择文件夹…
        </Btn>
        {(plan || c.folderError) && (
          <Btn variant="link" size="sm" disabled={c.choosingFolder} onClick={() => flow.resetFolder(c.id)}>
            用默认位置
          </Btn>
        )}
      </div>
      {plan?.mode === 'reuse' && (
        <span className={cx(styles.line, styles.okLine)}>
          <IconCheckCircle size={16} className={styles.okIcon} />
          <span className={styles.lineText}>
            用你电脑上已有的这个仓库（分支 {plan.branch}
            {plan.dirtyFiles > 0 && `，${plan.dirtyFiles} 个未提交的修改会保留`}），不再下载。应用不改它的 origin 和提交身份，移除课程时也不会删除它。
            {plan.upstreamUrl && !conflict && '课程库用你仓库里的 upstream。'}
          </span>
        </span>
      )}
      {otherBranch && (
        <span className={cx(styles.line, styles.warnLine)}>
          <IconAlertCircle size={16} className={styles.warnIcon} />
          <span className={styles.lineText}>
            你的仓库现在在 {plan.branch} 分支上，不是作业库的默认分支 {defaultBranch}。之后提交都会推送到 {plan.branch}，老师可能看不到。建议先在终端里切回{' '}
            {defaultBranch}（git switch {defaultBranch}）再重新选择。
          </span>
        </span>
      )}
      {plan?.mode === 'reuse' && detectedDiffers(c) && !conflict && (
        <span className={cx(styles.line, styles.warnLine)}>
          <IconAlertCircle size={16} className={styles.warnIcon} />
          <span className={styles.lineText}>
            你仓库里的 upstream 是 <strong className={styles.repoRef}>{plan.upstreamUrl}</strong>，和识别到的课程库{' '}
            <strong className={styles.repoRef}>{c.inspect?.upstreamUrl}</strong> 不同，现在用的是你仓库里的。
            <Btn variant="link" size="sm" onClick={() => flow.updateCandidate(c.id, { upstreamUrl: c.inspect?.upstreamUrl ?? '' })}>
              改用识别到的课程库
            </Btn>
          </span>
        </span>
      )}
      {plan?.mode === 'clone' && <span className={cx(styles.line, styles.muted)}>会下载到这个文件夹。</span>}
      {c.folderError && (
        <span className={cx(styles.line, styles.badLine)} role="alert">
          <IconXCircle size={16} className={styles.badIcon} />
          <span className={styles.lineText}>{c.folderError}</span>
        </span>
      )}
      {conflict && plan && (
        <div className={cx(styles.line, styles.warnLine)} role="alert">
          <IconAlertCircle size={16} className={styles.warnIcon} />
          <span className={styles.lineText}>
            你的仓库里 upstream 指向 <strong className={styles.repoRef}>{plan.upstreamUrl}</strong>，和上面的课程库不同。
            <Checkbox checked={c.replaceUpstream} onChange={(e) => flow.updateCandidate(c.id, { replaceUpstream: e.target.checked })}>
              把我仓库的 upstream 改成上面的课程库
            </Checkbox>
          </span>
        </div>
      )}
    </div>
  )
}

/** 从文件夹找到、没自动勾上的仓库：为什么没勾 */
function uncheckedReason(c: Candidate): string {
  // GitHub 没给出回答（没网、Token 失效或没有 Token）：说真正的原因，而不是猜它不是作业库
  const failed = c.inspectError ?? (c.inspect?.isFork === null && !c.inspect.upstreamUrl ? c.inspect.warning : undefined)
  if (failed) return `没能检测它的课程库（${failed}）`
  const up = c.inspect?.upstreamUrl ? parseRepoUrl(c.inspect.upstreamUrl) : null
  if (up) return `它的课程库是 ${up.owner}/${up.repo}，不在已知的老师组织下，可能不是作业库`
  return '没找到它的课程库，可能不是作业库'
}

/** 第二步：一门课的课程库确认卡片；selectable：从文件夹找到的，可以不勾（不勾的只显示一行） */
function InspectCard({ c, owners, flow, reposRoot, selectable }: { c: Candidate; owners: string[]; flow: AddCoursesFlow; reposRoot: string; selectable: boolean }): React.JSX.Element {
  const onChange = flow.updateCandidate
  const [editing, setEditing] = useState(false)
  const [renaming, setRenaming] = useState(!!c.name)
  const upstreamInvalid = !!c.upstreamUrl.trim() && !parseRepoUrl(c.upstreamUrl)
  const detected = c.inspect?.upstreamFrom && c.inspect.upstreamUrl ? parseRepoUrl(c.inspect.upstreamUrl) : null
  const sameName = c.inspect?.upstreamFrom === 'same-name'
  const auto = !!detected && !editing && c.upstreamUrl === c.inspect?.upstreamUrl
  const ready = !c.inspecting && !c.inspect?.alreadyAdded && c.selected
  const manual = ready && !auto
  const warn = manual && !c.upstreamUrl.trim() && !ownUpstream(c)
  const inputId = `upstream-${c.id}`
  const nameId = `name-${c.id}`
  // 猜一个：同一个老师组织下的同名仓库（只是建议，点了才填）
  const guessOwner = owners.find((o) => o.toLowerCase() !== c.parsed.owner.toLowerCase())
  const guess = guessOwner ? buildRepoUrl({ ...c.parsed, owner: guessOwner }, c.parsed.protocol) : null
  const showGuess = manual && parseRepoUrl(c.upstreamUrl)?.owner !== guessOwner

  return (
    <div className={cx(styles.card, warn && styles.cardWarn, !c.selected && styles.cardOff)}>
      <div className={styles.cardHead}>
        {selectable && (
          <Checkbox checked={c.selected} aria-label={`添加 ${c.parsed.owner}/${c.parsed.repo}`} onChange={(e) => onChange(c.id, { selected: e.target.checked })} />
        )}
        <Proto protocol={c.parsed.protocol} />
        <span className={styles.cardTitle}>
          {c.parsed.owner} / {c.parsed.repo}
        </span>
        {ready && !renaming && (
          <button type="button" className={styles.headLink} onClick={() => setRenaming(true)}>
            改显示名称
          </button>
        )}
      </div>

      {c.inspecting && (
        <span className={cx(styles.line, styles.muted)}>
          <IconSpinner size={14} className={styles.spin} />
          正在检测课程库…
        </span>
      )}
      {!c.selected && (
        <span className={cx(styles.line, styles.muted)}>
          <span className={styles.lineText}>
            {c.folder && <span className={styles.pathInline}>{tildePath(c.folder.localPath)}</span>}
            {!c.inspecting && !c.touched && ` · ${uncheckedReason(c)}，默认不添加；是作业库的话勾上它`}
          </span>
        </span>
      )}
      {c.inspect?.alreadyAdded && <span className={cx(styles.line, styles.muted)}>这门课已经添加过了，将跳过</span>}

      {ready && auto && detected && (
        <div className={cx(styles.line, styles.okLine)}>
          <IconCheckCircle size={16} className={styles.okIcon} />
          <span className={styles.lineText}>
            {sameName ? (
              <>
                找到了老师组织下的同名课程库 <strong className={styles.repoRef}>{`${detected.owner}/${detected.repo}`}</strong>（已确认能访问），已自动设为课程库
              </>
            ) : (
              <>
                这是从 <strong className={styles.repoRef}>{`${detected.owner}/${detected.repo}`}</strong> fork 来的，已自动设为课程库
              </>
            )}
          </span>
          <Btn variant="link" size="sm" className={styles.inlineLink} onClick={() => setEditing(true)}>
            修改
          </Btn>
        </div>
      )}

      {manual && (
        <div className={styles.manual}>
          {c.inspectError ? (
            <span className={cx(styles.line, styles.badLine)}>
              <IconXCircle size={16} className={styles.badIcon} />
              <span className={styles.lineText}>{c.inspectError}</span>
            </span>
          ) : (
            !detected && (
              <span className={cx(styles.line, styles.warnLine)}>
                <IconAlertCircle size={16} className={styles.warnIcon} />
                <span className={styles.lineText}>
                  {c.inspect?.warning ?? '检测不到课程库。请手动填写课程库链接（之后同一个老师组织下的同名课程会自动识别）：'}
                </span>
              </span>
            )
          )}
          <label htmlFor={inputId} className={styles.label}>
            课程库链接
          </label>
          <Input
            id={inputId}
            value={c.upstreamUrl}
            status={upstreamInvalid ? 'error' : undefined}
            // 和作业库同一种链接（下载时用同一种方式连接 GitHub）
            placeholder={c.parsed.protocol === 'ssh' ? 'git@github.com:老师的组织/课程仓库.git' : 'https://github.com/老师的组织/课程仓库'}
            spellCheck={false}
            style={{ ...MONO, fontSize: 12 }}
            onChange={(e) => onChange(c.id, { upstreamUrl: e.target.value })}
          />
          {upstreamInvalid && <span className={styles.fieldError}>无法识别的仓库链接</span>}
          {showGuess && guess && (
            <span className={styles.guess}>
              可能是
              <button type="button" className={styles.guessBtn} onClick={() => onChange(c.id, { upstreamUrl: guess })}>
                {guessOwner}/{c.parsed.repo}
                <span className={styles.guessUse}>用这个</span>
              </button>
            </span>
          )}
        </div>
      )}

      {ready && renaming && (
        <div className={styles.manual}>
          <label htmlFor={nameId} className={styles.label}>
            显示名称（可选）
          </label>
          <Input id={nameId} value={c.name} placeholder={c.parsed.repo} onChange={(e) => onChange(c.id, { name: e.target.value })} />
        </div>
      )}

      {ready && <FolderRow c={c} reposRoot={reposRoot} flow={flow} />}
    </div>
  )
}

/** 从文件夹添加：已添加的课程改用找到的文件夹 */
function MoveCard({ m, flow }: { m: Move; flow: AddCoursesFlow }): React.JSX.Element {
  const conflict = moveConflict(m)
  return (
    <div className={cx(styles.card, !m.selected && styles.cardOff)}>
      <div className={styles.cardHead}>
        <Checkbox
          checked={m.selected}
          disabled={!!m.blocked}
          aria-label={`「${m.name}」改用这个文件夹`}
          onChange={(e) => flow.updateMove(m.id, { selected: e.target.checked })}
        />
        <span className={cx(styles.cardTitle, styles.grow)}>{m.name}</span>
        <span className={styles.folderTag}>已添加</span>
      </div>
      <span className={cx(styles.line, styles.muted)}>
        <span className={styles.lineText}>
          现在用的是 <span className={styles.pathInline}>{tildePath(m.from)}</span>
          {m.oldGone && '（已经找不到了）'}
        </span>
      </span>
      {m.blocked ? (
        <span className={cx(styles.line, styles.warnLine)}>
          <IconAlertCircle size={16} className={styles.warnIcon} />
          <span className={styles.lineText}>{m.blocked}</span>
        </span>
      ) : (
        m.selected && (
          <>
            <span className={cx(styles.line, styles.okLine)}>
              <IconCheckCircle size={16} className={styles.okIcon} />
              <span className={styles.lineText}>
                改用 <strong className={styles.repoRef}>{tildePath(m.folder.localPath)}</strong>（分支 {m.folder.branch}
                {m.folder.dirtyFiles > 0 && `，${m.folder.dirtyFiles} 个未提交的修改会保留`}）。{m.oldGone ? '' : '原来的文件夹不动、不会删除；'}这门课的作业设置都还在。
              </span>
            </span>
            {m.leftBehind.length > 0 && (
              <span className={cx(styles.line, styles.warnLine)}>
                <IconAlertCircle size={16} className={styles.warnIcon} />
                <span className={styles.lineText}>
                  原来的文件夹里还有 {m.leftBehind.join('、')}，换了之后应用里就看不到它们了{m.oldGone ? '。' : '（文件还在原来的文件夹里）。'}
                </span>
              </span>
            )}
            {conflict && (
              <div className={cx(styles.line, styles.warnLine)} role="alert">
                <IconAlertCircle size={16} className={styles.warnIcon} />
                <span className={styles.lineText}>
                  你的仓库里 upstream 指向 <strong className={styles.repoRef}>{m.folder.upstreamUrl}</strong>，和这门课的课程库{' '}
                  <strong className={styles.repoRef}>{m.courseUpstream}</strong> 不同。
                  <Checkbox checked={m.replaceUpstream} onChange={(e) => flow.updateMove(m.id, { replaceUpstream: e.target.checked })}>
                    把我仓库的 upstream 改成这门课的课程库
                  </Checkbox>
                </span>
              </div>
            )}
          </>
        )
      )}
    </div>
  )
}

/** 从文件夹添加：已经在用的、不能用的仓库 */
function OthersList({ flow, onShowDetail }: { flow: AddCoursesFlow; onShowDetail(reason: string, detail: string): void }): React.JSX.Element {
  return (
    <ul className={styles.rows} aria-label="不添加的文件夹">
      {flow.others.map((o, i) => (
        <li key={i} className={cx(styles.row, styles.rowSkip)}>
          <IconInfo size={16} className={styles.mutedIcon} />
          <span className={styles.lineText}>
            <span className={styles.pathInline}>{tildePath(o.folder)}</span> ·{' '}
            {o.action === 'current'
              ? `「${o.course?.name}」已经在用这个文件夹`
              : o.course
                ? `「${o.course.name}」已经添加过，但不能改用这个文件夹：${o.reason}`
                : o.reason}
          </span>
          {o.detail && (
            <Btn variant="link" size="sm" className={styles.detailLink} onClick={() => onShowDetail(o.reason ?? '', o.detail ?? '')}>
              查看详情
            </Btn>
          )}
        </li>
      ))}
    </ul>
  )
}

/** 第三步：已添加的课程改用文件夹的结果 */
function MoveResultCard({ m, p, onShowError }: { m: Move; p: AddProgress | undefined; onShowError(p: AddProgress): void }): React.JSX.Element {
  const state = p?.state ?? 'waiting'
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <span className={cx(styles.cardTitle, styles.grow)}>{m.name}</span>
        {state === 'done' && (
          <span className={cx(styles.result, styles.resultOk)}>
            <IconCheckCircle size={16} className={styles.okIcon} />
            已改用这个文件夹
          </span>
        )}
        {state === 'running' && (
          <span className={cx(styles.result, styles.muted)}>
            <IconSpinner size={14} className={styles.spin} />
            正在改用这个文件夹
          </span>
        )}
        {state === 'waiting' && <span className={cx(styles.result, styles.muted)}>等待中</span>}
        {state === 'failed' && (
          <span className={cx(styles.result, styles.resultBad)}>
            <IconXCircle size={16} className={styles.badIcon} />
            没有改成
          </span>
        )}
      </div>
      {state === 'failed' ? (
        <div className={cx(styles.line, styles.badLine)}>
          <span className={styles.lineText}>{p?.error}</span>
          {p?.detail && (
            <Btn variant="link" size="sm" className={styles.detailLink} onClick={() => p && onShowError(p)}>
              查看详情
            </Btn>
          )}
        </div>
      ) : (
        <span className={cx(styles.line, styles.muted)}>
          <span className={styles.lineText}>
            {tildePath(m.from)} → <strong className={styles.repoRef}>{tildePath(m.folder.localPath)}</strong>
            {state === 'done' && !m.oldGone && '。原来的文件夹还在、不再使用，确认不需要的话可以自己删掉'}
          </span>
        </span>
      )}
    </div>
  )
}

/** 第三步的总进度：下载作业库 0–60，关联课程库 75，拉取课程更新 90 */
function overallPct(p: AddProgress | undefined): number {
  if (!p) return 0
  if (p.state === 'done') return 100
  if (p.state !== 'running') return 0
  if (p.phase === 'merge') return 90
  if (p.phase === 'fetch') return 75
  const v = p.percent ?? 0
  // git 先「接收」再「处理」，各自从 0 数到 100
  return Math.round(/^正在处理文件/.test(p.message ?? '') ? 50 + v * 0.1 : v * 0.5)
}

const PHASE_INDEX = { clone: 0, fetch: 1, merge: 2, push: 2 } as const

/** 第三步：一门课的下载进度 */
function DownloadCard({ c, p, onShowError }: { c: Candidate; p: AddProgress | undefined; onShowError(p: AddProgress): void }): React.JSX.Element {
  const hasUpstream = !!(c.upstreamUrl.trim() || c.inspect?.upstreamUrl || ownUpstream(c))
  const first = c.folder?.mode === 'reuse' ? '使用你的仓库' : '下载作业库'
  const phases = hasUpstream ? [first, '关联课程库', '拉取课程更新'] : [first]
  const state = p?.state ?? 'waiting'
  const pct = overallPct(p)
  const active = state === 'done' ? phases.length : state === 'running' ? (p?.phase ? PHASE_INDEX[p.phase] : 0) : -1
  const detail =
    state === 'running' ? p?.message?.replace(/\s*\d+%$/, '') : state === 'waiting' ? '等待中' : state === 'skipped' ? '已经添加过，跳过' : undefined

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <span className={cx(styles.cardTitle, styles.grow)}>
          {c.parsed.owner} / {c.parsed.repo}
        </span>
        {state === 'done' && (
          <span className={cx(styles.result, styles.resultOk)}>
            <IconCheckCircle size={16} className={styles.okIcon} />
            已添加{p?.assignments !== undefined && `，发现 ${p.assignments} 个作业`}
          </span>
        )}
        {state === 'running' && <span className={cx(styles.result, styles.resultPct)}>{pct}%</span>}
        {state === 'failed' && (
          <span className={cx(styles.result, styles.resultBad)}>
            <IconXCircle size={16} className={styles.badIcon} />
            添加失败
          </span>
        )}
      </div>
      <div
        className={styles.bar}
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${c.parsed.repo} 下载进度`}
      >
        <div
          className={cx(styles.barFill, state === 'done' && styles.barDone, state === 'failed' && styles.barBad)}
          style={{ width: `${state === 'failed' ? 100 : pct}%` }}
        />
      </div>
      {state === 'failed' ? (
        <div className={cx(styles.line, styles.badLine)}>
          <span className={styles.lineText}>{p?.error}</span>
          {p?.detail && (
            <Btn variant="link" size="sm" className={styles.detailLink} onClick={() => p && onShowError(p)}>
              查看详情
            </Btn>
          )}
        </div>
      ) : (
        <div className={styles.phases}>
          {phases.map((label, k) => (
            <Fragment key={label}>
              <span className={cx(styles.phase, k < active && styles.phaseDone, k === active && styles.phaseActive)}>
                {k < active && <IconCheck size={12} strokeWidth={3} />}
                {k === active && state === 'running' && <IconSpinner size={12} strokeWidth={3} className={styles.spin} />}
                {label}
              </span>
              {k < phases.length - 1 && (
                <span className={styles.arrow} aria-hidden="true">
                  →
                </span>
              )}
            </Fragment>
          ))}
          <span className={styles.grow} />
          {detail && <span className={styles.phaseDetail}>{detail}</span>}
        </div>
      )}
    </div>
  )
}

/** 添加课程弹窗（分三步）：粘贴链接 → 确认课程库 → 下载到本地 */
export default function AddCourseModal({ flow, hasToken, tokenUnreadable, sshConfigured, knownUpstreams, reposRoot, onGoSettings }: Props): React.JSX.Element {
  const fb = useFeedback()
  const current = flow.step === 'input' ? 0 : flow.step === 'inspect' ? 1 : 2

  // rows 与非空行一一对应，记下每一行在输入框里的行号
  const lineNos = useMemo(
    () =>
      flow.text
        .split('\n')
        .map((l, i) => (l.trim() ? i + 1 : 0))
        .filter(Boolean),
    [flow.text]
  )
  const valid = flow.rows.filter((r) => r.parsed && !r.skip)
  const anyBad = flow.rows.some((r) => !r.parsed)
  const linesOf = (protocol: GitProtocol): string =>
    flow.rows
      .map((r, i) => (r.parsed?.protocol === protocol && !r.skip ? `第 ${lineNos[i]} 行` : ''))
      .filter(Boolean)
      .join('、')
  const sshLines = sshConfigured ? '' : linesOf('ssh')
  const httpsLines = hasToken ? '' : linesOf('https')

  const owners = upstreamOwners([...knownUpstreams, ...flow.candidates.map((c) => c.inspect?.upstreamUrl)])
  const folders = flow.mode === 'folders'
  // 只看要添加的（从文件夹找到、没勾的不算）
  const chosen = flow.candidates.filter((c) => c.selected)
  // 开始之后：按开始时的那一份（课程的状态之后会变：换位置时正在获取课程库、原来的文件夹找不到了等）
  const moving = flow.step === 'adding' ? flow.startedMoves : flow.moves.filter((m) => m.selected)
  const missing = chosen.filter((c) => !c.inspecting && !c.inspect?.alreadyAdded && !c.upstreamUrl.trim() && !ownUpstream(c)).length
  // 从文件夹找到的：没勾的也要检测完（检测完可能会自动勾上）
  const inspecting = (folders ? flow.candidates : chosen).some((c) => c.inspecting)
  const badFolders = chosen.filter((c) => c.folderError).length
  const unconfirmed = chosen.filter((c) => upstreamConflict(c) && !c.replaceUpstream).length + moving.filter((m) => moveConflict(m) && !m.replaceUpstream).length
  const failed = [...chosen, ...moving].filter((c) => flow.progress[c.id]?.state === 'failed').length
  const todo = chosen.filter((c) => !c.inspect?.alreadyAdded).length + moving.length

  const hint =
    flow.step === 'input'
      ? flow.rows.length === 0
        ? '粘贴至少一个正确的作业库链接'
        : anyBad
          ? '格式不对的行要先改好或删掉'
          : valid.length === 0
            ? '这些课程都已经添加过了'
            : `识别到 ${valid.length} 门课`
      : flow.step === 'inspect'
        ? inspecting
          ? '正在检测课程库…'
          : folders && todo === 0
            ? flow.candidates.length + flow.moves.length > 0
              ? '勾选要添加、或改用这个文件夹的课程'
              : '没有找到可以添加的课程'
          : badFolders > 0
            ? `有 ${badFolders} 门课选的文件夹不能用，请换一个，或点「用默认位置」`
            : unconfirmed > 0
              ? `有 ${unconfirmed} 门课要先确认是否改你仓库的 upstream`
              : missing > 0
            ? `还有 ${missing} 门课没填课程库链接，没有课程库就拿不到老师发布的作业`
            : '都确认好了'
        : flow.running
          ? folders
            ? '正在添加，完成前请不要关闭这个窗口'
            : '正在下载，完成前请不要关闭这个窗口'
          : failed > 0
            ? folders
              ? `有 ${failed} 门课没成功，可以看看原因后重新选择`
              : `有 ${failed} 门课没添加成功，可以检查链接后重新添加`
            : folders
              ? '全部好了，新作业会出现在看板上'
              : '全部添加好了，新作业会出现在看板上'

  const footer = (
    <div className={styles.footer}>
      <span className={styles.hint}>{hint}</span>
      {flow.step === 'input' && (
        <>
          <Btn size="lg" onClick={flow.close}>
            取消
          </Btn>
          <Btn variant="primary" size="lg" disabled={!flow.canNext} onClick={flow.next}>
            {valid.length > 0 ? `下一步 · ${valid.length} 门课` : '下一步'}
            <IconArrowRight size={14} />
          </Btn>
        </>
      )}
      {flow.step === 'inspect' && (
        <>
          <Btn size="lg" onClick={flow.back}>
            上一步
          </Btn>
          {folders ? (
            <Btn variant="primary" size="lg" icon={<IconCheck size={15} />} disabled={!flow.canStart} onClick={flow.start}>
              {todo > 0 ? `开始 · ${todo} 门课` : '开始'}
            </Btn>
          ) : (
            <Btn variant="primary" size="lg" icon={<IconDownload size={15} />} disabled={!flow.canStart} onClick={flow.start}>
              开始下载
            </Btn>
          )}
        </>
      )}
      {flow.step === 'adding' && (
        <Btn variant="primary" size="lg" className={styles.done} disabled={flow.running} onClick={flow.close}>
          完成
        </Btn>
      )}
    </div>
  )

  return (
    <Modal
      open={flow.open}
      centered
      width={680}
      title={<span className={styles.title}>添加课程</span>}
      footer={footer}
      closable={!flow.running}
      mask={{ closable: false }}
      styles={panelModalStyles(22, '16px 56px 12px 22px', '0')}
      onCancel={flow.close}
    >
      <Steps current={current} mode={flow.mode} />

      {flow.step === 'input' && (
        <div className={styles.content}>
          <div className={styles.intro}>
            <label htmlFor="repo-links" className={styles.introTitle}>
              粘贴你的作业库链接
            </label>
            <span className={styles.introText}>就是你 fork 之后、在自己账号下的那个仓库。一行一个，可以一次添加多门课。</span>
          </div>
          {/* 放在最上面：下面的提示、变高的输入框不会把它挤出视野 */}
          <div className={styles.fromFolder}>
            <IconFolder size={16} />
            <span className={styles.lineText}>
              <strong>电脑上已经有作业库了？</strong>选它的文件夹，或放着课程的上级文件夹（往下找两层），会从里面的 .git 认出作业库和课程库，直接用这些仓库。
            </span>
            <Btn variant="soft" size="md" icon={<IconFolder size={14} />} loading={flow.scanning} onClick={flow.fromFolders}>
              从文件夹添加…
            </Btn>
          </div>
          {flow.scanError && (
            <span className={cx(styles.line, styles.badLine)} role="alert">
              <IconXCircle size={16} className={styles.badIcon} />
              <span className={styles.lineText}>{flow.scanError}</span>
            </span>
          )}
          <Input.TextArea
            id="repo-links"
            autoFocus
            value={flow.text}
            autoSize={{ minRows: 4, maxRows: 8 }}
            spellCheck={false}
            // 示例用能直接下载的链接：HTTPS 链接要先设置 Token，没有 Token 时给 SSH 链接的写法
            placeholder={hasToken ? 'https://github.com/你的用户名/2026-PHY1' : 'git@github.com:你的用户名/2026-PHY1.git'}
            style={{ ...MONO, fontSize: 13, lineHeight: '22px', padding: '10px 12px' }}
            onChange={(e) => flow.setText(e.target.value)}
          />
          {flow.rows.length > 0 && (
            <ul className={styles.rows} aria-label="识别结果" aria-live="polite">
              {flow.rows.map((r, i) =>
                r.parsed ? (
                  <li key={i} className={cx(styles.row, r.skip ? styles.rowSkip : styles.rowOk)}>
                    {r.skip ? <IconInfo size={16} className={styles.mutedIcon} /> : <IconCheckCircle size={16} className={styles.okIcon} />}
                    <span className={styles.rowProto}>{PROTO_LABEL[r.parsed.protocol]}</span>
                    <span className={styles.lineText}>
                      {PROTO_LABEL[r.parsed.protocol]} 链接 ·{' '}
                      <strong>
                        {r.parsed.owner} / {r.parsed.repo}
                      </strong>
                      {r.skip && <span className={styles.muted}> · {r.skip}</span>}
                    </span>
                  </li>
                ) : (
                  <li key={i} className={cx(styles.row, styles.rowBad)}>
                    <IconXCircle size={16} className={styles.badIcon} />
                    <span className={styles.lineText}>
                      第 {lineNos[i]} 行：{badReason(r.line)}
                    </span>
                  </li>
                )
              )}
            </ul>
          )}
          {sshLines && (
            <div className={styles.notice} role="alert">
              <IconKey size={16} className={styles.warnIcon} />
              <div className={styles.noticeBody}>
                <strong>SSH 连接还没测通</strong>
                <span className={styles.noticeText}>
                  {sshLines}是 SSH 链接，还没确认能用 SSH 连上 GitHub，下载可能会失败。可以先到设置里点「测试连接」（系统默认配置能用的话不用选密钥），也可以换成 HTTPS 链接。
                </span>
              </div>
              <Btn variant="warn" size="md" className={styles.noticeBtn} onClick={onGoSettings}>
                去设置
              </Btn>
            </div>
          )}
          {httpsLines && (
            <div className={styles.notice} role="alert">
              <IconGithub size={16} className={styles.warnIcon} />
              <div className={styles.noticeBody}>
                <strong>{tokenUnreadable ? '之前保存的 GitHub Token 读不出来了' : '还没设置 GitHub Token'}</strong>
                <span className={styles.noticeText}>
                  {httpsLines}是 HTTPS 链接，下载私有仓库需要 GitHub Token：{tokenUnreadable ? '请到设置里重新导入 Token' : '请先在设置里填写 Token'}；也可以换成 SSH 链接。
                </span>
              </div>
              <Btn variant="warn" size="md" className={styles.noticeBtn} onClick={onGoSettings}>
                去设置
              </Btn>
            </div>
          )}
        </div>
      )}

      {flow.step === 'inspect' && folders && (
        <div className={styles.content}>
          <div className={styles.introRow}>
            <div className={styles.intro}>
              <span className={styles.introTitle}>在选的文件夹里找到的课程</span>
              <span className={styles.introText}>用的是你电脑上的这些仓库，不会重新下载；应用不改它们的 origin 和提交身份，移除课程时也不会删除它们。</span>
            </div>
            <Btn size="sm" icon={<IconFolder size={13} />} loading={flow.scanning} disabled={flow.scanning} onClick={flow.fromFolders}>
              重新选择…
            </Btn>
          </div>
          {flow.scanError && (
            <span className={cx(styles.line, styles.badLine)} role="alert">
              <IconXCircle size={16} className={styles.badIcon} />
              <span className={styles.lineText}>重新选择的文件夹没能读取：{flow.scanError}</span>
            </span>
          )}
          {flow.candidates.length > 0 && <span className={styles.section}>新课程 · 确认对应的课程库</span>}
          {flow.candidates.map((c) => (
            <InspectCard key={c.id} c={c} owners={owners} flow={flow} reposRoot={reposRoot} selectable />
          ))}
          {flow.moves.length > 0 && <span className={styles.section}>已经添加的课程 · 改用这个文件夹</span>}
          {flow.moves.map((m) => (
            <MoveCard key={m.id} m={m} flow={flow} />
          ))}
          {flow.others.length > 0 && <span className={styles.section}>不添加</span>}
          {flow.others.length > 0 && (
            <OthersList flow={flow} onShowDetail={(reason, detail) => fb.error(new ApiError(reason, detail), '不能使用这个文件夹', { openDetail: true })} />
          )}
        </div>
      )}

      {flow.step === 'inspect' && !folders && (
        <div className={styles.content}>
          <div className={styles.intro}>
            <span className={styles.introTitle}>确认每门课对应的课程库</span>
            <span className={styles.introText}>课程库是老师发布作业的地方，新作业都从这里拉下来。</span>
          </div>
          {flow.candidates.map((c) => (
            <InspectCard key={c.id} c={c} owners={owners} flow={flow} reposRoot={reposRoot} selectable={false} />
          ))}
        </div>
      )}

      {flow.step === 'adding' && (
        <div className={styles.content}>
          <span className={styles.introTitle}>{folders ? '添加到应用' : '下载到这台电脑'}</span>
          {chosen.map((c) => (
            <DownloadCard
              key={c.id}
              c={c}
              p={flow.progress[c.id]}
              onShowError={(p) => fb.error(new ApiError(p.error ?? '添加失败', p.detail), '添加失败')}
            />
          ))}
          {moving.map((m) => (
            <MoveResultCard
              key={m.id}
              m={m}
              p={flow.progress[m.id]}
              onShowError={(p) => fb.error(new ApiError(p.error ?? '没有改成', p.detail), '改用文件夹失败', { openDetail: true })}
            />
          ))}
        </div>
      )}
    </Modal>
  )
}
