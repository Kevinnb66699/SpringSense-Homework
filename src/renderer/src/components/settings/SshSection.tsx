import { useEffect, useRef, useState } from 'react'
import { Radio, Select } from 'antd'
import type { SettingsView, SshKeyInfo, SshMode } from '@shared/types'
import { cx } from '../../ui/format'
import { IconAlertTriangle, IconCheck, IconCopy, IconExternal, IconKey, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconActivity, IconUploadTray } from '../courses/icons'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

type CheckResult = { ok: boolean; message: string; settingsUrl?: string }

interface Props {
  ssh: SettingsView['ssh']
  keys: SshKeyInfo[]
  /** 用 SSH 链接的课程代号，如 ['PHY1', 'AIL'] */
  sshCourses: string[]
  onUseKey(privatePath: string | null): Promise<boolean>
  onGenerate(): Promise<boolean>
  /** 失败（抛错）时返回 null */
  onUpload(): Promise<CheckResult | null>
  onTest(): Promise<CheckResult | null>
  onOpenUrl(url: string): void
}

const MODES: { value: SshMode; title: string; sub: string }[] = [
  { value: 'default', title: '使用系统默认 SSH 配置', sub: '和在终端里用 git 一样，按 ~/.ssh/config 来' },
  { value: 'existing', title: '使用已有密钥', sub: '从 ~/.ssh 里选一把' },
  { value: 'generated', title: '生成应用专用密钥', sub: '只给这个应用用，不影响电脑上的其他密钥' }
]

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p
/** 主进程的成功消息带 ✓ 前缀，这里换成图标 */
const plain = (m: string): string => m.replace(/^✓\s*/, '')

export default function SshSection({ ssh, keys, sshCourses, onUseKey, onGenerate, onUpload, onTest, onOpenUrl }: Props): React.JSX.Element {
  // "使用已有密钥"在选中具体密钥前只是界面状态
  const [mode, setMode] = useState<SshMode>(ssh.mode)
  const [test, setTest] = useState<CheckResult | null>(null)
  const [upload, setUpload] = useState<CheckResult | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, run] = useBusy()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => setMode(ssh.mode), [ssh.mode])
  // 后台验证测通了（如刷新时）：之前失败的结果已经过时
  useEffect(() => {
    if (ssh.verifiedLogin) setTest((t) => (t && !t.ok ? null : t))
  }, [ssh.verifiedLogin])
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), [])

  const reset = (): void => {
    setTest(null)
    setUpload(null)
    setCopied(false)
  }

  const changeMode = async (m: SshMode): Promise<void> => {
    setMode(m)
    reset()
    if (m === 'existing') return
    const ok = await run('mode', () => (m === 'default' ? onUseKey(null) : onGenerate()))
    if (!ok) setMode(ssh.mode)
    // 新生成的密钥还没添加到 GitHub，上传成功后再测
    else if (m === 'default') autoTest()
  }

  /** 换了密钥（或上传了公钥）后自动测一次：测通后界面上就算"已连接 GitHub" */
  const autoTest = (): void => {
    void run('test', onTest).then(setTest)
  }

  const copy = (): void => {
    if (!ssh.publicKey) return
    void navigator.clipboard?.writeText(ssh.publicKey).catch(() => {})
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1600)
  }

  const badge =
    busy === 'test'
      ? { text: '测试中…', tone: 'busy' as const }
      : test
        ? test.ok
          ? { text: '可用', tone: 'ok' as const }
          : { text: '连不上', tone: 'bad' as const }
        : ssh.verifiedLogin && mode === ssh.mode
          ? { text: '可用', tone: 'ok' as const }
          : { text: '未测试', tone: 'neutral' as const }
  const uploaded = !!upload?.ok
  // 界面上选的模式还没保存时（如刚点「使用已有密钥」），不显示旧模式的公钥
  const showPub = !!ssh.publicKey && mode === ssh.mode
  // 成功的结果在按钮旁边一行显示；失败的单独成框
  const okLine = test?.ok
    ? test.message
    : upload?.ok && !test
      ? upload.message
      : !test && ssh.verifiedLogin && mode === ssh.mode
        ? `已以 ${ssh.verifiedLogin} 身份连接 GitHub`
        : null

  return (
    <Section
      icon={<IconKey size={18} />}
      title="SSH 密钥"
      desc={sshCourses.length > 0 ? `SSH 链接的课程（${sshCourses.join('、')}）用它拉取和推送。` : 'SSH 链接的课程用它拉取和推送。'}
      badge={badge}
    >
      <Radio.Group
        className={styles.options}
        aria-label="用哪把 SSH 密钥"
        value={mode}
        disabled={!!busy}
        style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        onChange={(e) => void changeMode(e.target.value as SshMode)}
      >
        {MODES.map((m) => (
          <Radio key={m.value} value={m.value} className={cx(styles.option, mode === m.value && styles.optionOn)}>
            <span className={styles.optionText}>
              <span className={styles.optionTitle}>{m.title}</span>
              <span className={styles.optionSub}>{m.sub}</span>
            </span>
          </Radio>
        ))}
      </Radio.Group>

      {mode === 'existing' && (
        <div className={styles.field}>
          <label htmlFor="ssh-key" className={styles.label}>
            选择 ~/.ssh 里的密钥
          </label>
          <Select
            id="ssh-key"
            placeholder={keys.length > 0 ? '选择 ~/.ssh 下的密钥' : '没有找到 ~/.ssh 下的密钥'}
            value={ssh.mode === 'existing' ? ssh.keyPath : undefined}
            disabled={!!busy}
            style={{ fontFamily: 'var(--ss-font-mono)', fontSize: 12 }}
            onChange={(path: string) => {
              reset()
              void run('mode', () => onUseKey(path)).then((ok) => ok && autoTest())
            }}
            options={keys.map((k) => ({
              value: k.privatePath,
              label: [baseName(k.privatePath), k.type, k.comment].filter(Boolean).join(' · ')
            }))}
          />
        </div>
      )}
      {mode === 'default' && <span className={styles.small}>用哪把密钥由系统决定，应用不保存公钥。不确定能不能用，就点「测试连接」。</span>}
      {busy === 'mode' && (
        <span className={styles.small} role="status">
          {mode === 'generated' ? '正在生成密钥…' : '正在保存…'}
        </span>
      )}

      {showPub && (
        <div className={styles.field}>
          <span className={styles.label}>
            公钥 <span className={styles.labelSub}>· 添加到 GitHub 后才能用 SSH 链接</span>
          </span>
          <div className={styles.keyBox}>
            <code className={styles.keyText} title={ssh.keyPath ? `${ssh.keyPath}.pub` : undefined}>
              {ssh.publicKey}
            </code>
            <Btn size="sm" className={cx(copied && styles.copied)} icon={copied ? <IconCheck size={13} /> : <IconCopy size={13} />} onClick={copy}>
              {copied ? '已复制' : '复制'}
            </Btn>
          </div>
        </div>
      )}

      <div className={styles.row}>
        {showPub && (
          <Btn
            variant={uploaded ? 'success' : 'default'}
            icon={uploaded ? <IconCheck size={14} /> : <IconUploadTray size={14} />}
            disabled={!!busy || uploaded}
            loading={busy === 'upload'}
            onClick={() => {
              setTest(null)
              void run('upload', onUpload).then((r) => {
                setUpload(r)
                if (r?.ok) autoTest()
              })
            }}
          >
            {busy === 'upload' ? '上传中…' : uploaded ? '已添加到 GitHub' : '上传到 GitHub'}
          </Btn>
        )}
        <Btn
          icon={<IconActivity size={14} />}
          disabled={!!busy}
          loading={busy === 'test'}
          onClick={() => {
            setUpload((u) => (u?.ok ? u : null))
            void run('test', onTest).then(setTest)
          }}
        >
          {busy === 'test' ? '测试中…' : '测试连接'}
        </Btn>
        {okLine && (
          <span className={cx(styles.status, styles.statusOk)} role="status">
            <IconCheck size={15} />
            {plain(okLine)}
          </span>
        )}
      </div>

      {upload && !upload.ok && (
        <div className={cx(styles.box, styles.boxWarn)} role="alert">
          <IconAlertTriangle size={16} />
          <div className={styles.boxBody} style={{ gap: 8 }}>
            <span>
              <strong>没法自动上传：</strong>
              {upload.message}
            </span>
            {upload.settingsUrl && (
              <Btn variant="warn" size="sm" className={styles.boxBtn} onClick={() => onOpenUrl(upload.settingsUrl!)}>
                打开 GitHub SSH 设置页
                <IconExternal size={12} />
              </Btn>
            )}
          </div>
        </div>
      )}
      {test && !test.ok && (
        <div className={cx(styles.box, styles.boxBad)} role="alert">
          <IconXCircle size={16} />
          <div className={styles.boxBody}>
            <span className={styles.boxTitle}>连接失败</span>
            <span>{test.message}</span>
          </div>
        </div>
      )}
    </Section>
  )
}
