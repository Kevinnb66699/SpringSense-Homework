import { useEffect, useRef, useState } from 'react'
import { Checkbox, Input, Select } from 'antd'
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

type CheckResult = { ok: boolean; message: string }
type ModelList = { ok: boolean; models: string[]; message: string }
type ProviderEdit = { apiKey?: string | null; model?: string; name?: string; baseUrl?: string; jsonMode?: boolean }
type NewProvider = { name: string; baseUrl: string; apiKey?: string; model: string; jsonMode: boolean }

interface Props {
  deepseek: SettingsView['deepseek']
  /** 修改当前供应商；apiKey: undefined = 不变，null = 清除 */
  onSave(opts: ProviderEdit): Promise<boolean>
  /** 添加并切换到新的供应商 */
  onAdd(input: NewProvider): Promise<boolean>
  onSelect(id: string): Promise<boolean>
  /** 由页面先确认再删除 */
  onRemove(id: string, name: string): Promise<boolean>
  /** 不传 = 当前供应商；baseUrl = 还没保存的新供应商（必须带 apiKey）。失败（抛错）时返回 null */
  onListModels(opts?: { baseUrl?: string; apiKey?: string }): Promise<ModelList | null>
  /** 失败（抛错）时返回 null */
  onTest(): Promise<CheckResult | null>
  onOpenUrl(url: string): void
}

/** 已拉取的模型：选一个就填进模型名 */
function ModelPicker({ list, model, onPick }: { list: ModelList; model: string; onPick(m: string): void }): React.JSX.Element | null {
  if (!list.ok || list.models.length === 0) return null
  return (
    <Select
      showSearch
      aria-label="从拉取的模型中选择"
      placeholder="从拉取的模型中选择"
      style={{ width: '100%', marginTop: 6, ...MONO }}
      value={list.models.includes(model) ? model : undefined}
      options={list.models.map((m) => ({ value: m, label: m }))}
      onChange={onPick}
    />
  )
}

function ListStatus({ list }: { list: ModelList }): React.JSX.Element {
  return (
    <span className={cx(styles.status, styles.statusSmall, list.ok ? styles.statusOk : styles.statusBad)} role={list.ok ? 'status' : 'alert'}>
      {list.ok ? <IconCheckCircle size={14} /> : <IconXCircle size={14} />}
      {list.message}
    </span>
  )
}

/** 添加供应商：填齐、保存时校验通过才创建并切换过去，在这之前不影响正在用的供应商 */
function AddProviderForm({
  onAdd,
  onListModels,
  onClose
}: Pick<Props, 'onAdd' | 'onListModels'> & { onClose(): void }): React.JSX.Element {
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [jsonMode, setJsonMode] = useState(true)
  const [list, setList] = useState<ModelList | null>(null)
  const [pulling, setPulling] = useState(false)
  const [busy, run] = useBusy()
  // 改了地址或 Key 后，之前那次拉取作废（结果到了也不显示，也不再占着按钮）
  const seq = useRef(0)
  const ready = !!name.trim() && !!baseUrl.trim() && !!model.trim()

  const invalidate = (): void => {
    seq.current++
    setPulling(false)
    setList(null)
  }
  const pull = (): void => {
    const n = ++seq.current
    setPulling(true)
    void onListModels({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim() }).then((r) => {
      if (seq.current !== n) return
      setPulling(false)
      setList(r)
    })
  }
  const submit = (): void => {
    void run('add', () => onAdd({ name: name.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() || undefined, model: model.trim(), jsonMode })).then(
      (ok) => ok && onClose()
    )
  }
  const onEnter = (): void => {
    if (ready && !busy) submit()
  }

  return (
    <div className={cx(styles.box, styles.boxMuted)} role="group" aria-label="添加供应商">
      <div className={styles.boxBody} style={{ gap: 10 }}>
        <span className={styles.boxTitle}>添加兼容 OpenAI 接口的供应商</span>
        <div className={styles.pair}>
          <div className={styles.field}>
            <label htmlFor="ds-new-name" className={styles.label}>
              名称
            </label>
            <Input id="ds-new-name" value={name} placeholder="例如：学校中转站" onChange={(e) => setName(e.target.value)} onPressEnter={onEnter} />
          </div>
          <div className={styles.field}>
            <label htmlFor="ds-new-url" className={styles.label}>
              接口地址
            </label>
            <Input
              id="ds-new-url"
              value={baseUrl}
              spellCheck={false}
              placeholder="https://api.example.com/v1"
              style={MONO}
              onChange={(e) => {
                setBaseUrl(e.target.value)
                invalidate()
              }}
              onPressEnter={onEnter}
            />
          </div>
        </div>
        <div className={cx(styles.pair, styles.pair32)}>
          <div className={styles.field}>
            <label htmlFor="ds-new-key" className={styles.label}>
              API Key
            </label>
            <Input
              id="ds-new-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              placeholder="粘贴这个供应商的 API Key"
              style={MONO}
              onChange={(e) => {
                setApiKey(e.target.value)
                invalidate()
              }}
              onPressEnter={onEnter}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="ds-new-model" className={styles.label}>
              模型
            </label>
            <Input
              id="ds-new-model"
              value={model}
              spellCheck={false}
              placeholder="例如 gpt-4o-mini"
              style={MONO}
              onChange={(e) => setModel(e.target.value)}
              onPressEnter={onEnter}
            />
            {list && <ModelPicker list={list} model={model} onPick={setModel} />}
          </div>
        </div>
        <Checkbox checked={jsonMode} onChange={(e) => setJsonMode(e.target.checked)}>
          JSON 模式 <span className={styles.labelSub}>（要求模型只返回 JSON；测试报 4xx 错误时可以关掉）</span>
        </Checkbox>
        <div className={styles.row} style={{ gap: 10 }}>
          <Btn variant="primary" disabled={!ready} loading={busy === 'add'} onClick={submit}>
            保存并使用
          </Btn>
          <Btn disabled={!baseUrl.trim() || !apiKey.trim() || busy === 'add'} loading={pulling} onClick={pull}>
            拉取模型列表
          </Btn>
          <Btn variant="link" disabled={busy === 'add'} onClick={onClose}>
            取消
          </Btn>
          {list && <ListStatus list={list} />}
        </div>
      </div>
    </div>
  )
}

/** AI 识别截止时间：DeepSeek 官方或自定义供应商。当前供应商的各项离开输入框（或回车）时自动保存 */
export default function DeepseekSection({ deepseek, onSave, onAdd, onSelect, onRemove, onListModels, onTest, onOpenUrl }: Props): React.JSX.Element {
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState(deepseek.model)
  const [name, setName] = useState(deepseek.name)
  const [baseUrl, setBaseUrl] = useState(deepseek.baseUrl)
  const [jsonMode, setJsonMode] = useState(deepseek.jsonMode)
  const [result, setResult] = useState<CheckResult | null>(null)
  const [list, setList] = useState<ModelList | null>(null)
  const [adding, setAdding] = useState(false)
  // 保存成功但规范化后的值没变时（如地址多了个 /），也要把输入框改回保存的值
  const [revision, setRevision] = useState(0)
  const [busy, run] = useBusy()
  // 回车保存后紧接着的失焦不要再存一次
  const saving = useRef(false)
  // 测试结果到达前换了供应商或改了设置就丢掉（结果对应的是旧设置）
  const testSeq = useRef(0)
  // 拉取模型：单独记加载状态（不和输入框的保存互相影响）；pulledWith = 这次拉取用的、刚输入还没保存的 Key（'' = 用保存的）
  const pullSeq = useRef(0)
  const pulledWith = useRef('')
  const [pulling, setPulling] = useState(false)
  const official = deepseek.official
  // 保存某个输入框时不挡按钮：先点按钮时输入框失焦触发的保存，不能把这次点击吞掉（主进程按顺序处理，保存先到）
  const blocking = busy !== null && !['key', 'model', 'name', 'url', 'json'].includes(busy)

  const invalidatePull = (): void => {
    pullSeq.current++
    setPulling(false)
    setList(null)
  }

  useEffect(() => {
    setModel(deepseek.model)
    setName(deepseek.name)
    setBaseUrl(deepseek.baseUrl)
    setJsonMode(deepseek.jsonMode)
  }, [deepseek.id, deepseek.model, deepseek.name, deepseek.baseUrl, deepseek.jsonMode, revision])
  useEffect(() => {
    // 换了供应商：没保存的 Key 和上一个供应商的结果都不能留着
    testSeq.current++
    setApiKey('')
    setResult(null)
  }, [deepseek.id])
  useEffect(() => {
    // 换了供应商或接口地址：拉取的模型列表不再对应
    invalidatePull()
  }, [deepseek.id, deepseek.baseUrl])

  const save = async (key: string, opts: ProviderEdit): Promise<boolean> => {
    if (saving.current) return false
    saving.current = true
    testSeq.current++
    setResult(null)
    try {
      const ok = await run(key, () => onSave(opts))
      setRevision((n) => n + 1)
      return ok
    } finally {
      saving.current = false
    }
  }
  const saveKey = async (): Promise<void> => {
    const k = apiKey.trim()
    if (!k) return
    // 存的正是刚才拉取模型用的 Key：列表仍然有效
    const pulledWithIt = k === pulledWith.current
    if (await save('key', { apiKey: k })) {
      setApiKey('')
      if (!pulledWithIt) invalidatePull()
    }
  }
  /** 名称、地址、模型：空的或没变就不存（改回保存的值），失败也改回保存的值 */
  const saveText = async (key: 'model' | 'name' | 'url', value: string, saved: string): Promise<void> => {
    const v = value.trim()
    if (saving.current) return
    if (!v || v.replace(/\/+$/, '') === saved) return setRevision((n) => n + 1)
    await save(key, key === 'model' ? { model: v } : key === 'name' ? { name: v } : { baseUrl: v })
  }
  const pull = (): void => {
    const n = ++pullSeq.current
    const k = apiKey.trim()
    pulledWith.current = k
    setPulling(true)
    void onListModels(k ? { apiKey: k } : undefined).then((r) => {
      if (pullSeq.current !== n) return
      setPulling(false)
      setList(r)
    })
  }
  const test = (): void => {
    const n = ++testSeq.current
    setResult(null)
    void run('test', onTest).then((r) => {
      if (testSeq.current === n) setResult(r)
    })
  }

  return (
    <Section
      icon={<IconSparkle size={18} />}
      title={
        <>
          {official ? 'DeepSeek' : deepseek.name} <span className={styles.h2Sub}>· 识别截止时间</span>
        </>
      }
      desc="用 AI 从作业说明里找出截止时间。未配置时用规则识别，准确度较低。"
      badge={deepseek.hasKey ? { text: '已配置', tone: 'ok' } : { text: '未配置', tone: 'neutral' }}
    >
      <div className={styles.field}>
        <label htmlFor="ds-provider" className={styles.label}>
          供应商
        </label>
        <div className={styles.row}>
          <Select
            id="ds-provider"
            value={deepseek.id}
            disabled={blocking || adding}
            style={{ minWidth: 200, flex: 1 }}
            options={deepseek.providers.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(id: string) => void run('select', () => onSelect(id))}
          />
          <Btn variant="link" disabled={blocking || adding} onClick={() => setAdding(true)}>
            添加供应商
          </Btn>
          {!official && (
            <Btn
              variant="link"
              className={styles.dangerLink}
              disabled={blocking || adding}
              loading={busy === 'remove'}
              onClick={() => void run('remove', () => onRemove(deepseek.id, deepseek.name))}
            >
              删除
            </Btn>
          )}
        </div>
      </div>

      {/* 添加时只显示添加表单：当前供应商的输入框不能同时开着，免得把新供应商的 Key 存到当前的上 */}
      {adding ? (
        <AddProviderForm onAdd={onAdd} onListModels={onListModels} onClose={() => setAdding(false)} />
      ) : (
        <>
          {!official && (
            <div className={styles.pair}>
              <div className={styles.field}>
                <label htmlFor="ds-name" className={styles.label}>
                  名称
                </label>
                <Input
                  id="ds-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => void saveText('name', name, deepseek.name)}
                  onPressEnter={() => void saveText('name', name, deepseek.name)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="ds-url" className={styles.label}>
                  接口地址
                </label>
                <Input
                  id="ds-url"
                  value={baseUrl}
                  spellCheck={false}
                  placeholder="https://api.example.com/v1"
                  style={MONO}
                  onChange={(e) => {
                    setBaseUrl(e.target.value)
                    // 拉到的模型对应的是保存的地址
                    invalidatePull()
                  }}
                  onBlur={() => void saveText('url', baseUrl, deepseek.baseUrl)}
                  onPressEnter={() => void saveText('url', baseUrl, deepseek.baseUrl)}
                />
              </div>
            </div>
          )}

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
                placeholder={deepseek.hasKey ? '•'.repeat(22) : official ? '粘贴 API Key（sk- 开头）' : '粘贴这个供应商的 API Key'}
                style={MONO}
                onChange={(e) => {
                  setApiKey(e.target.value)
                  invalidatePull()
                }}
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
                placeholder={official ? 'deepseek-chat' : undefined}
                aria-describedby="ds-model-hint"
                style={MONO}
                onChange={(e) => setModel(e.target.value)}
                onBlur={() => void saveText('model', model, deepseek.model)}
                onPressEnter={() => void saveText('model', model, deepseek.model)}
              />
              {list && (
                <ModelPicker
                  list={list}
                  model={model}
                  onPick={(m) => {
                    setModel(m)
                    void save('model', { model: m })
                  }}
                />
              )}
              <span id="ds-model-hint" className={styles.tiny}>
                {official ? '默认 deepseek-chat' : '模型名向供应商确认，或点「拉取模型列表」'}
              </span>
            </div>
          </div>

          {!official && (
            <Checkbox
              checked={jsonMode}
              disabled={blocking}
              onChange={(e) => {
                // 先显示新状态，保存失败时随 revision 改回保存的值
                setJsonMode(e.target.checked)
                void save('json', { jsonMode: e.target.checked })
              }}
            >
              JSON 模式 <span className={styles.labelSub}>（要求模型只返回 JSON；测试报 4xx 错误时可以关掉）</span>
            </Checkbox>
          )}

          <div className={styles.row} style={{ gap: 10 }}>
            <Btn
              disabled={(!deepseek.hasKey && !apiKey.trim()) || blocking}
              loading={pulling}
              // 焦点在 Key 输入框时不让它失焦：刚输入的 Key 直接用来拉取（保存留到之后失焦时）；其它输入框照常失焦保存，再拉取
              onMouseDown={(e) => {
                if (document.activeElement?.id === 'ds-key') e.preventDefault()
              }}
              onClick={pull}
            >
              拉取模型列表
            </Btn>
            <Btn disabled={!deepseek.hasKey || (blocking && busy !== 'test')} loading={busy === 'test'} onClick={test}>
              {busy === 'test' ? '测试中…' : '测试'}
            </Btn>
            {deepseek.hasKey && (
              <Btn
                variant="link"
                size="sm"
                className={styles.dangerLink}
                disabled={blocking && busy !== 'clear'}
                loading={busy === 'clear'}
                onClick={() => {
                  setResult(null)
                  invalidatePull()
                  void run('clear', () => onSave({ apiKey: null }))
                }}
              >
                清除 Key
              </Btn>
            )}
            {list && <ListStatus list={list} />}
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
                {official ? (
                  <button type="button" className={cx(styles.extLink, styles.extStrong)} onClick={() => onOpenUrl(KEY_URL)}>
                    去 DeepSeek 开放平台申请 API Key
                    <IconExternal size={12} />
                  </button>
                ) : (
                  <span>API Key 和模型名请向这个供应商获取。</span>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Section>
  )
}
