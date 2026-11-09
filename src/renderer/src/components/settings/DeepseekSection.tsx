import { useEffect, useRef, useState } from 'react'
import { AutoComplete, Input, Popconfirm, Select, Switch } from 'antd'
import type { SettingsView } from '@shared/types'
import type { AIProviderUpdate } from '@shared/aiProvider'
import { cx } from '../../ui/format'
import { IconCheckCircle, IconExternal, IconXCircle } from '../../ui/icons'
import Btn from '../courses/Btn'
import { IconSparkle } from '../courses/icons'
import HelpHint from '../guide/HelpHint'
import Section from './Section'
import styles from './Settings.module.css'

const KEY_URL = 'https://platform.deepseek.com/api_keys'
const MONO: React.CSSProperties = { fontFamily: 'var(--ss-font-mono)', fontSize: 13 }
type Provider = SettingsView['deepseek']['providers'][number]
interface Draft { name: string; baseUrl: string; model: string; apiKey: string; jsonMode: boolean }
const fromProvider = (p?: Provider): Draft => ({ name: p?.name ?? '', baseUrl: p?.baseUrl ?? '', model: p?.model ?? '', apiKey: '', jsonMode: p?.jsonMode ?? true })
interface Props {
  deepseek: SettingsView['deepseek']
  onSave(opts: AIProviderUpdate): Promise<boolean>
  onListModels(opts?: { providerId?: string; apiKey?: string; baseUrl?: string }): Promise<{ ok: boolean; models: string[]; message: string } | null>
  onTest(): Promise<{ ok: boolean; message: string } | null>
  onOpenUrl(url: string): void
}

/** Keep drafts separate from the active provider; credentials never cross draft boundaries. */
export default function DeepseekSection({ deepseek, onSave, onTest, onListModels, onOpenUrl }: Props): React.JSX.Element {
  const [editingId, setEditingId] = useState(deepseek.providerId)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [models, setModels] = useState<string[]>([])
  const [listMessage, setListMessage] = useState('')
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState('')
  const inFlight = useRef(false), generation = useRef(0), creatingFrom = useRef<string[] | null>(null)
  const provider = deepseek.providers.find(p => p.id === editingId)
  const draft = drafts[editingId] ?? fromProvider(provider)
  const isNew = editingId === 'new'
  /** 免费 AI：没有 Key、模型可以改 */
  const free = !!provider?.free
  const dirty = isNew || !!drafts[editingId]
  useEffect(() => {
    if (!creatingFrom.current) return
    const added = deepseek.providers.find(p => !creatingFrom.current!.includes(p.id))
    if (added) { creatingFrom.current = null; setEditingId(added.id); setModels([]); setListMessage('') }
  }, [deepseek.providers])
  const select = (id: string): void => { generation.current++; setEditingId(id); setModels([]); setListMessage(''); setResult(null) }
  const edit = <K extends keyof Draft>(key: K, value: Draft[K]): void => {
    generation.current++
    setDrafts(all => ({ ...all, [editingId]: { ...draft, [key]: value } }))
    setResult(null)
    if (key === 'apiKey' || key === 'baseUrl') { setModels([]); setListMessage('') }
  }
  const run = async (name: string, action: () => Promise<void>): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true; setBusy(name)
    try { await action() } finally { inFlight.current = false; setBusy('') }
  }
  const discard = (id: string): void => setDrafts(all => { const next = { ...all }; delete next[id]; return next })
  const save = (): void => { void run('save', async () => {
    if (isNew) creatingFrom.current = deepseek.providers.map(p => p.id)
    const ok = await onSave({ providerId: isNew ? undefined : editingId, createProvider: isNew,
      ...(editingId === 'official' ? {} : { name: draft.name, baseUrl: draft.baseUrl, jsonMode: draft.jsonMode }), model: draft.model,
      apiKey: draft.apiKey.trim() || undefined })
    if (ok) { discard(editingId); setResult(null) }
    else creatingFrom.current = null
  }) }
  return <Section icon={<IconSparkle size={18} />} title={<>AI 供应商 <span className={styles.h2Sub}>· 识别作业信息、预计用时、AI 检查</span></>}
    desc={`兼容 OpenAI 接口。当前使用：${deepseek.providerName} · ${deepseek.model}${deepseek.free ? '（不用 Key，每台电脑每天有次数限制）' : ''}。修改后点击保存配置。`}
    badge={dirty ? { text: '未保存', tone: 'warn' } : deepseek.free ? { text: '免费', tone: 'ok' } : deepseek.hasKey ? { text: '已配置', tone: 'ok' } : { text: '未配置', tone: 'neutral' }}>
    <fieldset disabled={!!busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className={styles.field} style={{ marginBottom: 12 }}>
        <label className={styles.label} htmlFor="ds-provider">编辑供应商</label>
        <div className={styles.row}>
          <Select id="ds-provider" aria-label="编辑供应商" disabled={!!busy} value={editingId} className={styles.providerSelect}
            style={{ minWidth: 220, flex: 1 }} popupClassName={styles.providerDropdown}
            options={[...deepseek.providers.map(p => ({ value: p.id, label: `${p.name}${p.free ? '（不用 Key）' : ''}${p.id === deepseek.providerId ? ' · 当前使用' : ''}${!p.baseUrl ? ' · 待配置' : ''}` })), ...(isNew ? [{ value: 'new', label: '新供应商 · 未保存' }] : [])]} onChange={select} />
          <Btn variant="link" disabled={!!busy} onClick={() => select('new')}>添加供应商</Btn>
        </div>
      </div>
      {free && <p className={styles.tiny} style={{ marginBottom: 16 }}>不用填 Key：通过 @fable fan 的服务器使用 DeepSeek（{provider.model}），每台电脑每天有次数限制，用完了第二天自动恢复。没有填自己的 Key 时自动用它（没有课程库的课程读的是你自己的文件，不会自动发给它）；想用自己的额度，在上面选「DeepSeek 官方」或添加供应商，填好 Key 保存后设为当前供应商。<HelpHint id="freeAi" /></p>}
      {editingId !== 'official' && !free && <div className={styles.pair} style={{ marginBottom: 12 }}>
        <div className={styles.field}><label htmlFor="ds-name" className={styles.label}>供应商名称</label><Input id="ds-name" value={draft.name} maxLength={100} placeholder="例如：我的中转站" onChange={e => edit('name', e.target.value)} /></div>
        <div className={styles.field}><label htmlFor="ds-url" className={styles.label}>API 地址</label><Input id="ds-url" value={draft.baseUrl} placeholder="https://api.example.com/v1" onChange={e => edit('baseUrl', e.target.value)} /><span className={styles.tiny}>填写 HTTPS 地址；本机服务支持 HTTP。修改地址后需重新填写 Key。</span></div>
      </div>}
      {!free && <div className={cx(styles.pair, styles.pair32)}>
        <div className={styles.field}><label htmlFor="ds-key" className={styles.label}>API Key</label>
          <Input id="ds-key" type="password" autoComplete="off" spellCheck={false} value={draft.apiKey} style={MONO}
            placeholder={provider?.hasKey ? '已保存；留空保留原 Key' : '粘贴此供应商的 API Key'} onChange={e => edit('apiKey', e.target.value)} />
        </div>
        <div className={styles.field}><label htmlFor="ds-model" className={styles.label}>模型</label>
          {/* 一个框：可以直接输入，拉取过模型列表后点开就能选。框里是列表里的某个模型（或空着）时列出全部，正在输入别的时按输入筛选 */}
          <AutoComplete id="ds-model" value={draft.model} style={{ width: '100%' }} classNames={{ popup: { root: styles.providerDropdown } }}
            options={models.map(m => ({ value: m, label: m }))} onChange={v => edit('model', v)}
            filterOption={(input, option) => !input || models.includes(input) || String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}>
            <Input maxLength={200} spellCheck={false} style={MONO} placeholder={models.length ? '输入模型 ID，或点开选择' : '输入模型 ID，或先拉取模型列表'} />
          </AutoComplete>
        </div>
      </div>}
      {!free && <div className={styles.row} style={{ marginBottom: 16 }}>
        <Switch aria-label="JSON 模式" checked={draft.jsonMode} disabled={!!busy || editingId === 'official'} onChange={v => edit('jsonMode', v)} />
        <span>JSON 模式</span><span className={styles.tiny}>请求结构化输出；供应商不支持时可关闭，仍会解析返回的 JSON。</span>
      </div>}
      <div className={styles.row} style={{ gap: 10, flexWrap: 'wrap' }}>
        {!free && <Btn variant={dirty ? 'primary' : 'default'} disabled={!!busy} loading={busy === 'save'} onClick={save}>保存配置</Btn>}
        {!free && <Btn disabled={!!busy} loading={busy === 'models'} onClick={() => { void run('models', async () => {
          const token = generation.current
          setModels([]); setListMessage('正在拉取模型…')
          const value = await onListModels({ providerId: isNew ? 'new' : editingId, apiKey: draft.apiKey.trim() || undefined, baseUrl: draft.baseUrl })
          if (token === generation.current) { setModels(value?.models ?? []); setListMessage(value?.message ?? '拉取失败，请检查设置') }
        }) }}>拉取模型列表</Btn>}
        {!isNew && editingId !== deepseek.providerId && <Btn disabled={!!busy || dirty || !provider?.hasKey || !provider.baseUrl} onClick={() => { void run('activate', async () => { await onSave({ activateProvider: editingId }) }) }}>设为当前供应商</Btn>}
        {!isNew && editingId === deepseek.providerId && <Btn disabled={!!busy || dirty || !deepseek.hasKey} loading={busy === 'test'} onClick={() => { void run('test', async () => { setResult(await onTest()) }) }}>测试连接</Btn>}
        {provider?.hasKey && !free && <Popconfirm title="清除此供应商保存的 Key？" onConfirm={() => run('clear', async () => { if (await onSave({ providerId: editingId, apiKey: null })) discard(editingId) })}><Btn variant="link" className={styles.dangerLink} disabled={!!busy || dirty}>清除 Key</Btn></Popconfirm>}
        {!isNew && editingId !== 'official' && !free && <Popconfirm title="删除此供应商？" description={editingId === deepseek.providerId ? '删除后改用 DeepSeek 官方（没有填 Key 时用免费 AI）。' : '其他供应商不受影响。'} onConfirm={() => run('delete', async () => { if (await onSave({ removeProvider: editingId })) { discard(editingId); select('official') } })}><Btn variant="link" className={styles.dangerLink} disabled={!!busy}>删除供应商</Btn></Popconfirm>}
        {dirty && <Btn variant="link" disabled={!!busy} onClick={() => { discard(editingId); setModels([]); setListMessage(''); if (isNew) select(deepseek.providerId) }}>放弃修改</Btn>}
      </div>
    </fieldset>
    {listMessage && <p className={styles.tiny} role="status">{listMessage}</p>}
    {result && <p className={cx(styles.status, result.ok ? styles.statusOk : styles.statusBad)} role={result.ok ? 'status' : 'alert'}>{result.ok ? <IconCheckCircle size={15} /> : <IconXCircle size={15} />}{result.message}</p>}
    {editingId === 'official' && <button type="button" className={styles.extLink} onClick={() => onOpenUrl(KEY_URL)}>去 DeepSeek 开放平台申请 API Key <IconExternal size={12} /></button>}
  </Section>
}
