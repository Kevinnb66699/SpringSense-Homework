import { Button } from 'antd'
import type { AiCheckFile, AiCheckPreview, AiCheckResult, AiCheckStatus } from '@shared/types'
import { cx, formatShortTime, splitPath } from '../../ui/format'
import { IconAlertTriangle, IconCheckCircle, IconFileText, IconSparkles, IconSpinner, IconXCircle } from '../../ui/icons'
import HelpHint from '../guide/HelpHint'
import styles from './AiCheckPanel.module.css'

export interface AiCheckPanelProps {
  /** 作业文件夹名，用来把路径显示成相对路径 */
  dir: string
  preview: AiCheckPreview | null
  previewLoading: boolean
  previewError: string | null
  running: boolean
  result: AiCheckResult | null
  error: string | null
  now?: Date
  /** consent：同意把文件发送给 AI 供应商（第一次） */
  onStart(consent: boolean): void
  onCancel(): void
  /** 点建议里的文件：在编辑区打开 */
  onOpenFile(path: string): void
  onConfigureAi(): void
  /** 出错时的「查看详情」（有技术详情时才传） */
  onShowErrorDetail?(): void
  /** 这份作业不能 AI 检查（你自己添加的作业：没有老师写的作业要求）的原因：只显示这句 */
  unavailable?: string
  /** 放在检查结果下面的「AI 一键订正」（AiFixSection） */
  fix?: React.ReactNode
  /** 一键订正正在进行：这时不能开始检查 */
  busy?: boolean
}

const VERDICT: Record<AiCheckResult['verdict'], { title: string; tone: 'ok' | 'warn' | 'danger' }> = {
  ready: { title: '基本符合作业要求，可以提交了', tone: 'ok' },
  needs_work: { title: '大部分完成了，还有地方要改', tone: 'warn' },
  incomplete: { title: '还有要求没有完成', tone: 'danger' }
}
const STATUS_LABEL: Record<AiCheckStatus, string> = { met: '已满足', partly: '部分满足', missing: '未满足', unknown: '无法确认' }
const SEND_LABEL: Record<AiCheckFile['send'], string | null> = {
  full: null,
  truncated: '太长，只发送前面一部分',
  binary: '不是文本，不发送',
  over: '超出长度上限，不发送',
  count: '超出文件数上限，不发送'
}
/** 「会发送的内容」最多列出这么多个文件（会发送的最多 40 个，排在前面，总能列出来） */
const LIST_MAX = 50

const sends = (f: AiCheckFile): boolean => f.send === 'full' || f.send === 'truncated'

/** 作业工作区右栏「AI 检查」：说明会发送什么 → 第一次确认 → 检查中（可取消）→ 结论、逐条要求、修改建议 */
export default function AiCheckPanel(p: AiCheckPanelProps): React.JSX.Element {
  const preview = p.preview
  const sendable = preview?.files.filter(sends) ?? []
  const skipped = preview?.files.filter((f) => !sends(f)) ?? []
  const listed = [...sendable, ...skipped].slice(0, LIST_MAX)
  const unlisted = sendable.length + skipped.length - listed.length + (preview?.moreFiles ?? 0)
  const canStart = !!preview && preview.hasKey && sendable.length > 0 && !p.running && !p.busy
  const rel = (path: string): string => {
    const sp = splitPath(path, p.dir)
    return sp.dir + sp.name
  }

  const verdict = p.result ? VERDICT[p.result.verdict] : null
  if (p.unavailable)
    return (
      <section className={styles.panel} aria-label="AI 检查">
        <div className={styles.scroll}>
          <div className={cx(styles.notice, styles.noticeWarn)} role="status">
            <IconAlertTriangle size={16} className={styles.noticeIcon} />
            <div className={styles.noticeBody}>
              <strong className={styles.noticeTitle}>这份作业不能用 AI 检查</strong>
              <span>{p.unavailable}</span>
            </div>
          </div>
        </div>
      </section>
    )
  return (
    <section className={styles.panel} aria-label="AI 检查">
      <div className={styles.scroll}>
        {preview && !preview.hasKey && (
          <div className={cx(styles.notice, styles.noticeWarn)} role="status">
            <IconAlertTriangle size={16} className={styles.noticeIcon} />
            <div className={styles.noticeBody}>
              <strong className={styles.noticeTitle}>还没有配置 AI 供应商</strong>
              <span>在设置里填好 {preview.provider.name} 的 API Key 之后才能检查。</span>
              <div className={styles.noticeActions}>
                <button type="button" className={cx(styles.smallBtn, styles.smallWarn)} onClick={p.onConfigureAi}>
                  去设置
                </button>
              </div>
            </div>
          </div>
        )}

        {p.error && !p.running && (
          <div className={cx(styles.notice, styles.noticeDanger)} role="alert">
            <IconXCircle size={16} className={styles.noticeIcon} />
            <div className={styles.noticeBody}>
              <strong className={styles.noticeTitle}>检查没有完成</strong>
              <span>{p.error}</span>
              {p.onShowErrorDetail && (
                <div className={styles.noticeActions}>
                  <button type="button" className={styles.textBtnDanger} onClick={p.onShowErrorDetail}>
                    查看详情
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {p.running ? (
          <div className={styles.running} role="status" aria-live="polite">
            <IconSpinner size={22} className={styles.spin} />
            <span className={styles.runningTitle}>AI 正在对照作业要求检查…</span>
            <span className={styles.runningText}>通常要半分钟到两分钟，可以先去做别的，结果会留在这里</span>
          </div>
        ) : p.result && verdict ? (
          <>
            <div className={cx(styles.verdict, styles[`verdict_${verdict.tone}`])} role="status">
              {verdict.tone === 'ok' ? <IconCheckCircle size={20} className={styles.verdictIcon} /> : <IconAlertTriangle size={20} className={styles.verdictIcon} />}
              <div className={styles.verdictBody}>
                <div className={styles.verdictTitle}>{verdict.title}</div>
                {p.result.summary && <div className={styles.verdictText}>{p.result.summary}</div>}
                <div className={styles.verdictMeta}>
                  {formatShortTime(p.result.checkedAt, p.now ?? new Date())} · {p.result.provider} · 检查了 {p.result.files.length} 个文件
                </div>
              </div>
            </div>

            {p.result.checklist.length > 0 && (
              <div className={styles.group} role="group" aria-label="逐条对照作业要求">
                <div className={styles.groupHead}>逐条对照作业要求</div>
                {p.result.checklist.map((c, i) => (
                  <div key={i} className={styles.checkRow}>
                    <span className={cx(styles.status, styles[`status_${c.status}`])}>{STATUS_LABEL[c.status]}</span>
                    <div className={styles.checkBody}>
                      <span className={styles.checkReq}>{c.requirement}</span>
                      {c.note && <span className={styles.checkNote}>{c.note}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {p.result.suggestions.length > 0 && (
              <div className={styles.group} role="group" aria-label="修改建议">
                <div className={styles.groupHead}>修改建议</div>
                <ol className={styles.suggestions}>
                  {p.result.suggestions.map((s, i) => (
                    <li key={i} className={styles.suggestion}>
                      {s.file && (
                        <button type="button" className={styles.fileChip} title={`打开 ${s.file}`} onClick={() => p.onOpenFile(s.file!)}>
                          <IconFileText size={12} />
                          {rel(s.file)}
                        </button>
                      )}
                      <span>{s.text}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <span className={styles.footnote}>AI 的意见仅供参考，最终以老师的要求为准。</span>
          </>
        ) : (
          !p.error && (
            <div className={styles.intro}>
              <span className={styles.introIcon}>
                <IconSparkles size={22} />
              </span>
              <span className={styles.introTitle}>让 AI 对照作业要求检查一遍</span>
              <span className={styles.introText}>AI 会逐条看你是否满足了作业要求，并给出具体到文件的修改建议。</span>
            </div>
          )
        )}

        {p.fix}

        {!p.running && (
          <div className={styles.group} role="group" aria-label="会发送的内容">
            <div className={styles.groupHead}>
              {preview ? `会发送给 ${preview.provider.name}（${preview.provider.host}）` : '会发送的内容'}
              <HelpHint id="aiCheckSent" placement="bottomRight" />
              <span className={styles.grow} />
              {preview && sendable.length > 0 && <span className={styles.count}>约 {preview.totalChars.toLocaleString('zh-CN')} 字</span>}
            </div>
            {p.previewError ? (
              <div className={styles.sendRow}>
                <span className={styles.sendMuted}>读不出要发送的文件：{p.previewError}</span>
              </div>
            ) : !preview ? (
              <div className={styles.sendRow}>
                <span className={styles.sendMuted}>{p.previewLoading ? '正在读取…' : ''}</span>
              </div>
            ) : (
              <>
                <div className={styles.sendRow}>
                  <span className={styles.sendPath}>{preview.readme ? rel(preview.readme) : '（没有 README）'}</span>
                  <span className={styles.sendTag}>作业要求</span>
                </div>
                {listed.map((f) => (
                  <div key={f.path} className={cx(styles.sendRow, !sends(f) && styles.sendSkipped)}>
                    <span className={styles.sendPath} title={f.path}>
                      {rel(f.path)}
                    </span>
                    {SEND_LABEL[f.send] && <span className={styles.sendTag}>{SEND_LABEL[f.send]}</span>}
                  </div>
                ))}
                {unlisted > 0 && (
                  <div className={styles.sendRow}>
                    <span className={styles.sendMuted}>另外还有 {unlisted} 个文件，都不发送</span>
                  </div>
                )}
                {preview.files.length === 0 && (
                  <div className={styles.sendRow}>
                    <span className={styles.sendMuted}>作业文件夹里还没有你改过或新建的文件</span>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <footer className={styles.composer}>
        {p.running ? (
          <Button size="large" block onClick={p.onCancel}>
            取消检查
          </Button>
        ) : preview?.needsConsent && preview.hasKey ? (
          <>
            <span className={styles.consent}>
              第一次使用：会把上面列出的作业要求和文件内容发送给 {preview.provider.name}（{preview.provider.host}）。同意之后不再询问，换了 AI 供应商会再问一次。
            </span>
            <Button type="primary" size="large" block icon={<IconSparkles size={16} />} disabled={!canStart} onClick={() => p.onStart(true)}>
              同意并开始检查
            </Button>
          </>
        ) : (
          <Button type="primary" size="large" block icon={<IconSparkles size={16} />} disabled={!canStart} onClick={() => p.onStart(false)}>
            {p.result ? '重新检查' : '开始检查'}
          </Button>
        )}
      </footer>
    </section>
  )
}
