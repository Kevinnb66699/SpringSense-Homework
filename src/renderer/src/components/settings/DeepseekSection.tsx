import { useEffect, useRef, useState } from 'react'
import { Input } from 'antd'
import type { SettingsView } from '@shared/types'
import { cx } from '../../ui/format'
import { IconCheckCircle, IconExternal, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconInfo, IconSparkle } from '../courses/icons'
import Section from './Section'
import { useBusy } from './useBusy'
import styles from './Settings.module.css'

const KEY_URL = 'https://platform.deepseek.com/api_keys'
const MONO: React.CSSProperties = { fontFamily: 'var(--ss-font-mono)', fontSize: 13 }

interface Props {
  deepseek: SettingsView['deepseek']
  /** apiKey: undefined = 不变，null = 清除 */
  onSave(opts: { apiKey?: string | null; model?: string }): Promise<boolean>
  /** 失败（抛错）时返回 null */
  onTest(): Promise<{ ok: boolean; message: string } | null>
  onOpenUrl(url: string): void
}

/** DeepSeek：Key 和模型离开输入框（或回车）时自动保存 */
export default function DeepseekSection({ deepseek, onSave, onTest, onOpenUrl }: Props): React.JSX.Element {
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState(deepseek.model)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, run] = useBusy()
  // 回车保存后紧接着的失焦不要再存一次
  const saving = useRef(false)
  useEffect(() => setModel(deepseek.model), [deepseek.model])

  const save = async (key: 'key' | 'model', opts: { apiKey?: string; model?: string }): Promise<boolean> => {
    if (saving.current) return false
    saving.current = true
    setResult(null)
    try {
      return await run(key, () => onSave(opts))
    } finally {
      saving.current = false
    }
  }
  const saveKey = async (): Promise<void> => {
    const k = apiKey.trim()
    if (k && (await save('key', { apiKey: k }))) setApiKey('')
  }
  const saveModel = async (): Promise<void> => {
    const m = model.trim()
    if (saving.current) return
    if (!m) return setModel(deepseek.model)
    if (m !== deepseek.model && !(await save('model', { model: m }))) setModel(deepseek.model)
  }

  return (
    <Section
      icon={<IconSparkle size={18} />}
      title={
        <>
          DeepSeek <span className={styles.h2Sub}>· 识别截止时间</span>
        </>
      }
      desc="用 AI 从作业说明里找出截止时间。未配置时用规则识别，准确度较低。"
      badge={deepseek.hasKey ? { text: '已配置', tone: 'ok' } : { text: '未配置', tone: 'neutral' }}
    >
      <div className={cx(styles.pair, styles.pair32)}>
        <div className={styles.field}>
          <label htmlFor="ds-key" className={styles.label}>
            API Key
          </label>
          <Input
            id="ds-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            title={deepseek.hasKey ? '已保存；粘贴新的 Key 会替换' : undefined}
            placeholder={deepseek.hasKey ? '•'.repeat(22) : '粘贴 API Key（sk- 开头）'}
            style={MONO}
            onChange={(e) => setApiKey(e.target.value)}
            onBlur={() => void saveKey()}
            onPressEnter={() => void saveKey()}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="ds-model" className={styles.label}>
            模型
          </label>
          <Input
            id="ds-model"
            spellCheck={false}
            value={model}
            placeholder="deepseek-chat"
            aria-describedby="ds-model-hint"
            style={MONO}
            onChange={(e) => setModel(e.target.value)}
            onBlur={() => void saveModel()}
            onPressEnter={() => void saveModel()}
          />
          <span id="ds-model-hint" className={styles.tiny}>
            默认 deepseek-chat
          </span>
        </div>
      </div>

      <div className={styles.row} style={{ gap: 10 }}>
        <Btn
          disabled={!deepseek.hasKey || (!!busy && busy !== 'test')}
          loading={busy === 'test'}
          onClick={() => {
            setResult(null)
            void run('test', onTest).then(setResult)
          }}
        >
          {busy === 'test' ? '测试中…' : '测试'}
        </Btn>
        {deepseek.hasKey && (
          <Btn
            variant="link"
            size="sm"
            className={styles.dangerLink}
            disabled={!!busy && busy !== 'clear'}
            loading={busy === 'clear'}
            onClick={() => {
              setResult(null)
              void run('clear', () => onSave({ apiKey: null }))
            }}
          >
            清除 Key
          </Btn>
        )}
        {result && (
          <span className={cx(styles.status, result.ok ? styles.statusOk : styles.statusBad)} role={result.ok ? 'status' : 'alert'}>
            {result.ok ? <IconCheckCircle size={15} /> : <IconXCircle size={15} />}
            {result.message}
          </span>
        )}
      </div>

      {!deepseek.hasKey && (
        <div className={cx(styles.box, styles.boxMuted)}>
          <IconInfo size={16} />
          <div className={styles.boxBody}>
            <span>现在用规则识别截止时间，准确度较低。配好之后，像「下周三晚上 11 点前交」这样的写法也能认出来。</span>
            <button type="button" className={cx(styles.extLink, styles.extStrong)} onClick={() => onOpenUrl(KEY_URL)}>
              去 DeepSeek 开放平台申请 API Key
              <IconExternal size={12} />
            </button>
          </div>
        </div>
      )}
    </Section>
  )
}
