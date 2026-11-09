import { useState } from 'react'
import { Input } from 'antd'
import { githubAvatarUrl } from '@shared/githubUrl'
import type { SettingsView } from '@shared/types'
import { useAvatarImage } from '../../hooks/useAvatarImage'
import { ApiError } from '../../lib/api'
import { cx } from '../../ui/format'
import { IconAlertTriangle, IconCheck, IconExternal, IconGithub, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconTerminal, IconUser } from '../courses/icons'
import HelpHint from '../guide/HelpHint'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

/** 操作结果：失败时带上原始错误，由分区就地显示 */
export type Outcome = { ok: true } | { ok: false; error: unknown }

const GH_FAILED = '从 GitHub CLI 导入失败'
/** ghp_ / github_pat_ / gho_ 等前缀，或老式 40 位十六进制 Token */
const TOKEN_RE = /^(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+$|^[0-9a-f]{40}$/
const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=repo,read:org,admin:public_key'

interface Props {
  github: SettingsView['github']
  /** 没有 Token 但 SSH 密钥已测通时，GitHub 认出的用户名 */
  sshLogin: string | null
  onSaveToken(token: string): Promise<Outcome>
  onImportGh(): Promise<Outcome>
  onDisconnect(): Promise<boolean>
  onOpenUrl(url: string): void
  /** 带技术详情的错误：打开错误详情 */
  onShowError(err: unknown, title: string): void
}

export default function GithubSection({ github, sshLogin, onSaveToken, onImportGh, onDisconnect, onOpenUrl, onShowError }: Props): React.JSX.Element {
  const [token, setToken] = useState('')
  const [busy, run] = useBusy()
  const [error, setError] = useState<{ err: unknown; title: string } | null>(null)
  const [verified, setVerified] = useState<'gh' | 'manual' | null>(null)
  const [formatError, setFormatError] = useState(false)

  const act = async (key: 'save' | 'gh'): Promise<void> => {
    setError(null)
    setVerified(null)
    // 先在本地看一眼格式，明显不是 Token 的就不发请求
    if (key === 'save' && !TOKEN_RE.test(token.trim())) return setFormatError(true)
    const r = await run(key, () => (key === 'save' ? onSaveToken(token.trim()) : onImportGh()))
    if (r.ok) {
      setVerified(key === 'gh' ? 'gh' : 'manual')
      if (key === 'save') setToken('')
    } else setError({ err: r.error, title: key === 'gh' ? GH_FAILED : 'Token 验证失败' })
  }

  const connected = github.hasToken
  // 和导航栏左下角一样显示 GitHub 头像（加载出来之前、加载失败时是首字母）；这里是 40px，按 2 倍屏取 80
  const avatar = useAvatarImage(connected && github.login ? githubAvatarUrl(github.login, 80) : null)
  // 保存过 Token 但读不出来（装了新版本后钥匙串不让读），要重新导入
  const lost = !connected && github.tokenUnreadable
  const verifying = busy === 'save' || busy === 'gh'
  const badge = verifying
    ? { text: '验证中…', tone: 'busy' as const }
    : connected
      ? { text: '已连接', tone: 'ok' as const }
      : lost
        ? { text: 'Token 需重新导入', tone: 'warn' as const }
        : sshLogin
        ? { text: '未设置 Token', tone: 'neutral' as const }
        : { text: '未连接', tone: 'warn' as const }
  const errMsg = error ? (error.err instanceof Error ? error.err.message : String(error.err)) : ''
  // 没装 gh / 没登录：换成设计里的人话说明（主进程的提示是「没有找到已登录的 GitHub CLI（gh）」）
  const ghMissing = error?.title === GH_FAILED && /没有找到/.test(errMsg)

  return (
    <Section
      icon={<IconGithub size={18} />}
      title="GitHub 账号"
      desc={
        <>
          Token 用于 HTTPS 链接的课程、自动识别课程库和一键上传公钥；只用 SSH 链接可以不设置。Token 加密保存在本机。
          <HelpHint id="tokenOrSsh" />
        </>
      }
      badge={badge}
    >
      {connected ? (
        <div className={styles.account}>
          <span className={styles.avatar} aria-hidden="true">
            {(github.login ?? '?').slice(0, 1).toUpperCase()}
            {avatar.src && (
              <img
                className={cx(styles.avatarImg, avatar.loaded && styles.avatarLoaded)}
                src={avatar.src}
                alt=""
                draggable={false}
                onLoad={avatar.onLoad}
                onError={avatar.onError}
              />
            )}
          </span>
          <div className={styles.accountText}>
            <span className={styles.accountName}>已连接 @{github.login}</span>
            <span className={styles.scopes}>
              权限
              {github.scopes.length > 0 ? (
                github.scopes.map((s) => (
                  <span key={s} className={styles.scope}>
                    {s}
                  </span>
                ))
              ) : (
                <span>（未知）</span>
              )}
              {github.tokenSource && <span>· 来源：{github.tokenSource === 'gh' ? 'GitHub CLI' : '手动输入'}</span>}
            </span>
          </div>
          <Btn variant="dangerText" className={styles.disconnect} disabled={!!busy} loading={busy === 'clear'} onClick={() => void run('clear', onDisconnect)}>
            断开
          </Btn>
        </div>
      ) : (
        sshLogin ? (
          <div className={styles.account}>
            <span className={styles.avatar} aria-hidden="true">
              {sshLogin.slice(0, 1).toUpperCase()}
            </span>
            <div className={styles.accountText}>
              <span className={styles.accountName}>已通过 SSH 密钥连接 @{sshLogin}</span>
              <span className={styles.scopes}>SSH 链接的课程不需要 Token，课程库也会用 SSH 自动识别。需要下载 HTTPS 链接的课程时，再设置 Token。</span>
            </div>
          </div>
        ) : lost ? null : (
          <div className={cx(styles.account, styles.accountMissing)}>
            <span className={styles.avatarMissing} aria-hidden="true">
              <IconUser size={18} />
            </span>
            <div className={styles.accountText}>
              <span className={styles.accountName}>还没连接 GitHub</span>
              <span className={styles.missingText}>设置 Token，或在下面选好 SSH 密钥并测通，任选一种。</span>
            </div>
          </div>
        )
      )}

      {lost && (
        <div className={cx(styles.box, styles.boxWarn)} role="alert">
          <IconAlertTriangle size={16} />
          <div className={styles.boxBody}>
            <span className={styles.boxTitle}>之前保存的 Token 读不出来了</span>
            <span>
              常见原因是安装了新版本：系统不再允许新版本读取旧版本加密保存的数据。请在下面重新导入或粘贴 Token
              {github.login ? `（之前是 @${github.login}）` : ''}；只用 SSH 的话也可以清除它。
            </span>
          </div>
          <Btn variant="warn" size="sm" className={styles.boxBtn} disabled={!!busy} loading={busy === 'clear'} onClick={() => void run('clear', onDisconnect)}>
            清除
          </Btn>
        </div>
      )}
      <div className={styles.field} style={{ gap: 8 }}>
        <div className={styles.fieldRow}>
          <label htmlFor="gh-token" className={styles.label}>
            {connected ? '更换 Token' : '设置 Token'}
          </label>
          <button type="button" className={styles.extLink} onClick={() => onOpenUrl(TOKEN_URL)}>
            去 GitHub 生成 Token
            <IconExternal size={12} />
          </button>
        </div>
        <div className={styles.tokenRow}>
          <Input
            id="gh-token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            status={(error || formatError) && token ? 'error' : undefined}
            placeholder="粘贴 Token（ghp_… 或 github_pat_…）"
            style={{ fontFamily: 'var(--ss-font-mono)', fontSize: 13 }}
            onChange={(e) => {
              setToken(e.target.value)
              setError(null)
              setFormatError(false)
            }}
            onPressEnter={() => token.trim() && !busy && void act('save')}
          />
          <Btn variant="primary" size="lg" disabled={!token.trim() || (!!busy && busy !== 'save')} loading={busy === 'save'} onClick={() => void act('save')}>
            {busy === 'save' ? '验证中…' : '保存并验证'}
          </Btn>
        </div>
        <div className={styles.row}>
          <span className={styles.or}>或者</span>
          <Btn
            className={styles.ghBtn}
            icon={<IconTerminal size={14} />}
            disabled={!!busy && busy !== 'gh'}
            loading={busy === 'gh'}
            onClick={() => void act('gh')}
          >
            {busy === 'gh' ? '正在读取 gh 的登录信息…' : '从 GitHub CLI (gh) 一键导入'}
          </Btn>
        </div>
        {verified && connected && !busy && (
          <span className={cx(styles.status, styles.statusOk, styles.statusSmall)} role="status">
            <IconCheck size={14} />
            {verified === 'gh' ? '已从 GitHub CLI 导入并验证。' : '已保存并验证，Token 加密保存在本机。'}
          </span>
        )}
        {formatError && (
          <div className={cx(styles.box, styles.boxBad)} role="alert">
            <IconXCircle size={14} />
            <span className={styles.boxBody}>这不像 GitHub Token。Token 一般以 ghp_、github_pat_ 或 gho_ 开头，检查一下是不是复制全了。</span>
          </div>
        )}
        {error && (
          <div className={cx(styles.box, styles.boxBad)} role="alert">
            <IconXCircle size={14} />
            <div className={styles.boxBody}>
              {ghMissing ? (
                <span>没找到 GitHub CLI 的登录信息。这台电脑可能没装 gh，或还没运行过 gh auth login。直接在上面粘贴 Token 也可以。</span>
              ) : (
                <span>
                  <strong>{error.title}：</strong>
                  {errMsg}
                </span>
              )}
              {error.err instanceof ApiError && error.err.detail && (
                <Btn variant="link" size="sm" className={styles.detailLink} onClick={() => onShowError(error.err, error.title)}>
                  查看详情
                </Btn>
              )}
            </div>
          </div>
        )}
      </div>
    </Section>
  )
}
