import { useState } from 'react'
import type { AgentSetupState, AgentToolId, AgentToolStatus } from '@shared/agent'
import { AGENT_TOOL_NAMES } from '../../hooks/useAgentSetup'
import { useCopyText } from '../../hooks/useCopyText'
import CopyLabel from '../../ui/CopyLabel'
import { cx } from '../../ui/format'
import { IconAlertTriangle, IconCheck, IconChevronRight, IconCopy } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconTerminal } from '../courses/icons'
import { tildePath } from '../courses/paths'
import Reveal from '../plaza/Reveal'
import Section, { type BadgeTone } from './Section'
import styles from './Settings.module.css'

interface Props {
  state: AgentSetupState | null
  /** 读状态失败的原因 */
  error: string | null
  /** 正在做的那个按钮（cli，或者 claude:add、cursor:remove 这样的） */
  busy: string | null
  onInstallCli(): void
  onInstallCliAdmin(): void
  onUninstallCli(): void
  onAdd(tool: AgentToolId): void
  onRemove(tool: AgentToolId): void
}

const TOOLS: AgentToolId[] = ['claude', 'cursor', 'codex']

const TONE: Record<BadgeTone, string> = {
  ok: styles.badgeOk,
  warn: styles.badgeWarn,
  bad: styles.badgeBad,
  busy: styles.badgeBusy,
  neutral: styles.badgeNeutral
}

const STATUS: Record<AgentToolStatus, { text: string; tone: BadgeTone }> = {
  added: { text: '已添加', tone: 'ok' },
  outdated: { text: '需要更新', tone: 'warn' },
  missing: { text: '未添加', tone: 'neutral' },
  error: { text: '配置读不懂', tone: 'bad' }
}

/**
 * 没找到 claude 命令时 Claude Code 那一行：照着现在的状态说要在终端里运行哪一行（添加 / 移除 / 先移除再添加）；
 * 配置读不懂时不给（说原因）
 */
function claudeHint(status: AgentToolStatus, state: AgentSetupState): { text: string; command: string } | null {
  if (status === 'missing') return { text: '没找到 claude 命令：在终端里运行下面这行来添加', command: state.claudeCommand }
  if (status === 'added') return { text: '没找到 claude 命令：要移除的话在终端里运行下面这行', command: state.claudeRemoveCommand }
  if (status === 'outdated') return { text: '没找到 claude 命令：在终端里运行下面这行来更新', command: `${state.claudeRemoveCommand} && ${state.claudeCommand}` }
  return null
}

/** sh 里的单引号字符串（路径里有空格：Application Support） */
const shQuote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

/** 一段可以复制的命令 / 配置 */
function CopyBox({ text, label, block }: { text: string; label: string; block?: boolean }): React.JSX.Element {
  const copy = useCopyText()
  return (
    <div className={styles.keyBox}>
      <code className={cx(styles.keyText, block && styles.agentCode)} aria-label={label}>
        {text}
      </code>
      <Btn
        size="sm"
        aria-label={`复制${label}`}
        className={cx(styles.copy, copy.state === 'copied' && styles.copied, copy.state === 'failed' && styles.copyFailed)}
        icon={copy.state === 'copied' ? <IconCheck size={13} /> : copy.state === 'failed' ? <IconAlertTriangle size={13} /> : <IconCopy size={13} />}
        onClick={() => copy.copy(text)}
      >
        <CopyLabel state={copy.state} />
      </Btn>
    </div>
  )
}

/** 设置页「AI 工具接入」（逻辑在 hooks/useAgentSetup.ts） */
export default function AgentSection({ state, error, busy, onInstallCli, onInstallCliAdmin, onUninstallCli, onAdd, onRemove }: Props): React.JSX.Element {
  const [showJson, setShowJson] = useState(false)
  const connected = !!state && (!!state.cli.installed || TOOLS.some((t) => state.tools[t].status === 'added'))
  return (
    <Section
      icon={<IconTerminal size={18} />}
      title="AI 工具接入"
      desc="让 Claude Code、Cursor、Codex 这些 AI 工具查看作业和截止时间、改作业文件夹里的文件、刷新、提交，管理备忘和手动添加的作业（MCP / 命令行 springsense）。只有这台电脑上你自己的账号能连上，Token 和 Key 不会交给它们。"
      badge={state ? (connected ? { text: '已接入', tone: 'ok' } : { text: '未接入', tone: 'neutral' }) : undefined}
    >
      {!state ? (
        <span className={error ? styles.fieldError : styles.small}>{error ? `读不出接入状态：${error}` : '正在读取…'}</span>
      ) : (
        <div className={cx(styles.agentBody, styles.agentSwap)}>
          {!state.ready && <span className={styles.fieldError}>命令行工具还没准备好：请完全退出应用（⌘Q）再打开一次。</span>}

          <div className={styles.field}>
            <span className={styles.label}>
              命令行工具 <span className={styles.labelSub}>· 在终端里输入 springsense</span>
            </span>
            <div className={styles.agentTools}>
              <div className={styles.agentTool} role="group" aria-label="命令行工具 springsense">
                <div className={styles.agentToolHead}>
                  <div className={styles.agentToolText}>
                    <span className={styles.agentToolName}>springsense</span>
                    <span key={state.cli.installed ?? 'none'} className={cx(styles.agentToolDetail, styles.agentSwap)} title={state.cli.installed ?? undefined}>
                      {state.cli.installed
                        ? `已放在 ${tildePath(state.cli.installed)}（已经开着的终端要重新打开）`
                        : state.cli.target
                          ? `会放在 ${tildePath(state.cli.target)}（在 PATH 里）`
                          : state.cli.adminDir
                            ? `PATH 里没有能直接放的文件夹，可以用管理员权限放到 ${state.cli.adminDir}`
                            : '这台电脑上请用下面的完整命令'}
                    </span>
                  </div>
                  <span key={state.cli.installed ? 'badge-on' : 'badge-off'} className={cx(styles.badge, TONE[state.cli.installed ? 'ok' : 'neutral'], styles.agentSwap)}>
                    {state.cli.installed ? '已安装' : '未安装'}
                  </span>
                  {state.cli.supported && (
                    <span key={state.cli.installed ? 'btns-on' : 'btns-off'} className={cx(styles.agentToolBtns, styles.agentSwap)}>
                      {state.cli.installed ? (
                        <Btn size="sm" disabled={!!busy} loading={busy === 'cli'} onClick={onUninstallCli}>
                          卸载
                        </Btn>
                      ) : state.cli.target ? (
                        <Btn size="sm" variant="primary" disabled={!!busy || !state.ready} loading={busy === 'cli'} onClick={onInstallCli}>
                          安装命令行工具
                        </Btn>
                      ) : state.cli.adminDir ? (
                        <Btn size="sm" disabled={!!busy || !state.ready} loading={busy === 'cli'} onClick={onInstallCliAdmin}>
                          用管理员权限安装
                        </Btn>
                      ) : null}
                    </span>
                  )}
                </div>
                <span className={styles.small}>不放进 PATH 也能用这个完整的命令（AI 工具的配置里写的就是它）：</span>
                <CopyBox text={shQuote(state.command)} label="完整的命令" />
              </div>
            </div>
          </div>

          <div className={styles.field}>
            <span className={styles.label}>
              一键添加到 AI 工具 <span className={styles.labelSub}>· 添加后重新打开那个工具</span>
            </span>
            <div className={styles.agentTools}>
              {TOOLS.map((tool) => {
                const t = state.tools[tool]
                const badge = STATUS[t.status]
                const noCli = tool === 'claude' && !state.claudeCli
                const hint = noCli ? claudeHint(t.status, state) : null
                return (
                  <div key={tool} className={styles.agentTool} role="group" aria-label={AGENT_TOOL_NAMES[tool]}>
                    <div className={styles.agentToolHead}>
                      <div className={styles.agentToolText}>
                        <span className={styles.agentToolName}>{AGENT_TOOL_NAMES[tool]}</span>
                        {/* 配置读不懂：原因（怎么修）整句都要看得到，换行显示 */}
                        <span className={cx(styles.agentToolDetail, !hint && t.status === 'error' && styles.agentToolDetailWrap)} title={t.detail}>
                          {hint ? hint.text : t.detail}
                        </span>
                      </div>
                      <span key={`badge-${t.status}`} className={cx(styles.badge, TONE[badge.tone], styles.agentSwap)}>
                        {badge.text}
                      </span>
                      {!noCli && t.status !== 'error' && (
                        <span key={`btns-${t.status}`} className={cx(styles.agentToolBtns, styles.agentSwap)}>
                          {t.status !== 'added' && (
                            <Btn
                              size="sm"
                              variant={t.status === 'missing' ? 'primary' : 'default'}
                              disabled={!!busy || !state.ready}
                              loading={busy === `${tool}:add`}
                              onClick={() => onAdd(tool)}
                            >
                              {t.status === 'outdated' ? '重新添加' : '添加'}
                            </Btn>
                          )}
                          {t.status !== 'missing' && (
                            <Btn size="sm" disabled={!!busy} loading={busy === `${tool}:remove`} onClick={() => onRemove(tool)}>
                              移除
                            </Btn>
                          )}
                        </span>
                      )}
                    </div>
                    <div className={styles.agentFit}>
                      <Reveal open={!!hint} innerClassName={styles.agentFitGap}>
                        {/* 状态变了（在终端里添加了、移除了）：换上来的命令淡入；收起的时候还是原来那一行 */}
                        <div key={t.status} className={styles.agentSwap}>
                          <CopyBox text={hint?.command ?? state.claudeCommand} label={t.status === 'added' ? '从 Claude Code 移除的命令' : '添加到 Claude Code 的命令'} />
                        </div>
                      </Reveal>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className={styles.field}>
            <Btn variant="link" size="sm" className={styles.agentToggle} aria-expanded={showJson} onClick={() => setShowJson((v) => !v)}>
              <IconChevronRight size={13} className={cx(styles.agentChevron, showJson && styles.agentChevronOpen)} />
              其他支持 MCP 的工具（通用配置）
            </Btn>
            <div className={styles.agentFit}>
              <Reveal open={showJson} innerClassName={styles.agentFitGap}>
                <CopyBox text={state.mcpJson} label="MCP 配置" block />
              </Reveal>
            </div>
          </div>

          <span className={styles.small}>
            「提交」会马上推送到你的 GitHub 作业库，AI 工具调用时不会再问你；它做了什么会在窗口里提示（窗口没开着时，提交、删除会发系统通知），改的文件在文件栏里按 ⌘Z 能撤销。应用没打开时，AI 工具用到它会在后台打开它。
          </span>
        </div>
      )}
    </Section>
  )
}
