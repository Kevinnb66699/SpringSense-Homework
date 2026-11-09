import { createContext, useContext, useEffect, useMemo, useRef } from 'react'
import { FIX_EDITS_MAX } from '@shared/aiFix'
import type { AiFixResult } from '@shared/types'
import { isDone, removedSegments, STALE_TEXT, type FixCounts, type FixGroup } from '../../hooks/aiFixChanges'
import { useOpenMotion, type OpenMotion } from '../../hooks/useOpenMotion'
import type { FixChange } from '../../store/aiFix'
import { cx, splitPath } from '../../ui/format'
import { IconFileText, IconSparkles, IconSpinner, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import panel from './AiCheckPanel.module.css'
import styles from './AiFixSection.module.css'

export interface AiFixSectionProps {
  /** 作业文件夹名，用来把路径显示成相对路径 */
  dir: string
  /** 能不能开始（配置好了 AI、有要发送的文件、AI 检查和订正都没在进行） */
  canStart: boolean
  /** 还没同意把文件发送给当前供应商（和 AI 检查共用）：按钮是「同意并一键订正」 */
  needsConsent: boolean
  /** 发给谁，如「DeepSeek（api.deepseek.com）」 */
  provider: string | null
  running: boolean
  error: string | null
  /** 出错时的「查看详情」（有技术详情时才传） */
  onShowErrorDetail?(): void
  result: Pick<AiFixResult, 'skipped' | 'usedCheck'> | null
  /** 按文件分组的订正（应用了、跳过了的也在里面：收起来再拿掉） */
  groups: FixGroup[]
  counts: FixCounts
  /** consent：同意把文件发送给 AI 供应商（第一次） */
  onStart(consent: boolean): void
  onCancel(): void
  /** 改「订正后」的内容 */
  onEdit(id: string, text: string): void
  onApply(id: string): void
  onSkip(id: string): void
  /** 点文件名：在编辑区打开 */
  onOpenFile(path: string): void
}

const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/** 一键订正这一节是不是已经画出来过了：之后才挂上的块放出现的动画（切到「AI 检查」时已经在的不动） */
const Appear = createContext(false)

/** 最近一次不是 null 的值：收起的动画放着的时候，里面的字还是原来的（不先变成空的） */
function useLast<T>(value: T | null): T | null {
  const last = useRef(value)
  if (value !== null) last.current = value
  return last.current
}

/**
 * 出现 / 消失的动画状态。appear：出现时放出现的动画——这一节第一次画出来时就在的不放；之后才出现的放，
 * 包括第一次画完之后才挂上的、和拿掉过（没显示过、收起过）又出现的（同一个块每次出现都按这一次算，不是只看挂上的那一次）
 */
function useAppear(open: boolean): OpenMotion & { appear: boolean } {
  const motion = useOpenMotion(open)
  const appear = useRef(useContext(Appear))
  if (!motion.shown) appear.current = true
  return { ...motion, appear: appear.current }
}

/** 出现时展开、消失时收起（高度和透明度，时长和缓动是 tokens.css 的），收起的动画放完才拿掉；系统设置了「减少动态效果」时直接变 */
function Reveal({ open, children }: { open: boolean; children: React.ReactNode }): React.JSX.Element | null {
  const motion = useAppear(open)
  if (!motion.shown) return null
  return (
    <div className={cx(styles.reveal, motion.appear && styles.revealIn, !open && styles.revealOut)} data-reveal={open ? 'open' : 'closing'} onTransitionEnd={motion.onTransitionEnd}>
      <div className={styles.revealInner}>{children}</div>
    </div>
  )
}

/** 标题里的小字：出现时淡入、消失时淡出（放完才拿掉），什么时候放出现的动画和 Reveal 一样 */
function Fade({ open, className, children }: { open: boolean; className?: string; children: React.ReactNode }): React.JSX.Element | null {
  const motion = useAppear(open)
  if (!motion.shown) return null
  return (
    <span className={cx(className, styles.fade, motion.appear && styles.fadeIn, !open && styles.fadeOut)} onTransitionEnd={motion.onTransitionEnd}>
      {children}
    </span>
  )
}

/** 一处订正：为什么改、原来（整行，改掉的字标出来）→ 订正后（整行，中间要改的那一段可以先改一改），应用 / 跳过 */
function ChangeCard({ c, index, p }: { c: FixChange; index: number; p: AiFixSectionProps }): React.JSX.Element {
  const segs = useMemo(() => removedSegments(c.find, c.text), [c.find, c.text])
  const applying = c.status === 'applying'
  const problem = useLast(c.status === 'stale' ? `${STALE_TEXT}（文件里这段原文已经改过了，或者出现了不止一处）` : c.error)
  return (
    <div className={styles.change} role="group" aria-label={`第 ${index} 处订正`} data-status={c.status}>
      {c.reason && <div className={styles.reason}>{c.reason}</div>}
      <div className={styles.label}>原来</div>
      <pre className={styles.old} aria-label="原来">
        {c.before && <span className={styles.context}>{c.before}</span>}
        {segs.map((s, i) => (
          <span key={i} className={s.removed ? styles.removed : undefined}>
            {s.text}
          </span>
        ))}
        {c.after && <span className={styles.context}>{c.after}</span>}
      </pre>
      <div className={styles.label}>订正后（可以先改一改再应用）</div>
      <div className={styles.nextLine}>
        {c.before && <span className={styles.context}>{c.before}</span>}
        <textarea
          className={styles.next}
          aria-label="订正后"
          value={c.text}
          spellCheck={false}
          disabled={applying}
          onChange={(e) => p.onEdit(c.id, e.target.value)}
        />
        {c.after && <span className={styles.context}>{c.after}</span>}
      </div>
      <Reveal open={c.status === 'stale' || !!c.error}>
        <div className={styles.problem} role="alert">
          <IconXCircle size={13} className={styles.problemIcon} />
          {problem}
        </div>
      </Reveal>
      <div className={styles.actions}>
        <Btn size="sm" variant="soft" loading={applying} onClick={() => p.onApply(c.id)}>
          应用
        </Btn>
        <Btn size="sm" disabled={applying} onClick={() => p.onSkip(c.id)}>
          跳过
        </Btn>
      </div>
    </div>
  )
}

/**
 * 「AI 检查」面板里的「AI 一键订正」（只管样子，逻辑在 useAiFix）：AI 列出要改的地方，按文件分组，每处是原来 → 订正后（可以改），
 * 点「应用」才改、「跳过」不要；处理过的收起来。AI 不直接改文件
 */
export default function AiFixSection(p: AiFixSectionProps): React.JSX.Element {
  // 第一次画完之后才出现的块放出现的动画
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
  }, [])
  const rel = (path: string): string => {
    const sp = splitPath(path, p.dir)
    return sp.dir + sp.name
  }
  const all = p.groups.flatMap((g) => g.changes)
  const total = all.length
  // 第几处：所有文件连着数
  const number = new Map(all.map((c, i) => [c.id, i + 1]))
  const { counts } = p
  const idle = !p.running && !p.result && !p.error
  const error = useLast(p.error)
  const chipOpen = !!p.result && !p.running && total > 0
  const chip = useLast(chipOpen ? (counts.left ? `还剩 ${counts.left} 处` : '都处理完了') : null)

  return (
    <Appear.Provider value={shown.current}>
      <div className={cx(panel.group, styles.section)} role="group" aria-label="AI 一键订正">
        <div className={panel.groupHead}>
          AI 一键订正
          <span className={panel.grow} />
          <Fade open={chipOpen} className={panel.count}>
            {chip}
          </Fade>
        </div>

        <Reveal open={idle}>
          <div className={styles.body}>
            <span className={styles.text}>AI 会列出要改的地方和改成什么。你可以先改一改订正后的内容，再一处一处应用，不要的跳过；AI 不会直接改你的文件。</span>
          </div>
        </Reveal>

        <Reveal open={p.running}>
          <div className={cx(styles.body, styles.running)} role="status" aria-live="polite">
            <IconSpinner size={16} className={panel.spin} />
            <span className={styles.text}>AI 正在写订正…通常要半分钟到两分钟，结果会留在这里</span>
          </div>
        </Reveal>

        <Reveal open={!!p.error && !p.running}>
          <div className={styles.body}>
            <div className={cx(panel.notice, panel.noticeDanger)} role="alert">
              <IconXCircle size={16} className={panel.noticeIcon} />
              <div className={panel.noticeBody}>
                <strong className={panel.noticeTitle}>订正没有完成</strong>
                <span>{error}</span>
                {p.onShowErrorDetail && (
                  <div className={panel.noticeActions}>
                    <button type="button" className={panel.textBtnDanger} onClick={p.onShowErrorDetail}>
                      查看详情
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </Reveal>

        <Reveal open={!!p.result && !p.running}>
          <div className={styles.body}>
            <span className={styles.text}>
              {total
                ? `AI 列出了 ${total} 处订正${p.result?.usedCheck ? '（参考了上一次 AI 检查的结果）' : ''}。看一看每一处，可以先改一改「订正后」，再点「应用」；不要的点「跳过」。`
                : `AI 没有找到需要订正的地方${p.result?.usedCheck ? '（参考了上一次 AI 检查的结果）' : ''}。`}
            </span>
            {!!p.result?.skipped && (
              <span className={styles.muted}>
                另外有 {p.result.skipped} 处没有用上，已经去掉了（原文在文件里找不到或不止一处、和别的订正重叠、没有改动、不是能订正的文件，或者超过了 {FIX_EDITS_MAX} 处）。
              </span>
            )}
          </div>
          {p.groups.map((g) => (
            <Reveal key={g.file} open={g.changes.some((c) => !isDone(c))}>
              <div className={styles.file}>
                <button type="button" className={panel.fileChip} title={`打开 ${g.file}`} onClick={() => p.onOpenFile(g.file)}>
                  <IconFileText size={12} />
                  {rel(g.file)}
                </button>
                <span className={styles.muted}>{g.changes.filter((c) => !isDone(c)).length} 处</span>
              </div>
              {g.changes.map((c) => (
                <Reveal key={c.id} open={!isDone(c)}>
                  <ChangeCard c={c} index={number.get(c.id) ?? 0} p={p} />
                </Reveal>
              ))}
            </Reveal>
          ))}
          <Reveal open={total > 0 && counts.left === 0}>
            <div className={styles.body}>
              <span className={styles.text}>
                这些订正都处理完了：应用了 {counts.applied} 处，跳过了 {counts.skipped} 处。
              </span>
            </div>
          </Reveal>
          <Reveal open={counts.inEditor > 0}>
            <div className={styles.body}>
              <span className={styles.muted}>
                订正改到了打开着的文件里，文件还没保存：{MAC ? '⌘S' : 'Ctrl+S'} 保存，{MAC ? '⌘Z' : 'Ctrl+Z'} 撤回。
              </span>
            </div>
          </Reveal>
        </Reveal>

        <div className={cx(styles.body, styles.foot)}>
          <Reveal open={p.needsConsent && p.canStart && !p.running}>
            <span className={styles.muted}>第一次使用：会把下面列出的作业要求和文件内容发送给 {p.provider}。同意之后 AI 检查和一键订正都不再询问。</span>
          </Reveal>
          {p.running ? (
            <Btn size="sm" onClick={p.onCancel}>
              取消订正
            </Btn>
          ) : (
            <Btn size="sm" icon={<IconSparkles size={14} />} disabled={!p.canStart} onClick={() => p.onStart(p.needsConsent)}>
              {p.needsConsent ? '同意并一键订正' : p.result ? '重新订正' : '一键订正'}
            </Btn>
          )}
        </div>
      </div>
    </Appear.Provider>
  )
}
