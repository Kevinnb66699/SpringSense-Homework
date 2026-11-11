import { useState } from 'react'
import { Alert, Button, Empty, Input, InputNumber, Popconfirm, Select, Slider, Space, Switch, Tabs, Tag, App } from 'antd'
import { PictureOutlined, FolderOpenOutlined, PauseOutlined, PlayCircleOutlined, StarOutlined, StarFilled } from '@ant-design/icons'
import { defaultAppearance, wallpaperUrl, type AppearanceSettings, type AuthorProperty, type AuthorValue, type GlassRegion, type GlassStyle, type WallpaperItem, type WallpaperState } from '@shared/wallpaper'
import { applyPalette, applyGlassPreset, palettes, glassPresets, colorSwatches } from '@shared/appearancePresets'
import { resolveGlassStyle, setGlassRegionCustom, updateGlassStyle } from '@shared/glass'
import { useAccent } from '../theme/accent'
import { api } from '../lib/api'
import { useWallpaper } from '../store/wallpaper'
import HelpHint from '../components/guide/HelpHint'
import CustomCssPanel from '../components/appearance/CustomCssPanel'
import ThemeWorkshop from '../components/appearance/ThemeWorkshop'
import './AppearancePage.css'

const kindName = { image: '图片', video: '视频', web: '网页', scene: '场景' }
function Field({ label, children, hint }: {label: string; children: React.ReactNode; hint?: string}): React.JSX.Element {
  return <div className="appearance-field"><div><span>{label}</span>{hint && <small>{hint}</small>}</div><div>{children}</div></div>
}
function Range({ label, value, min = 0, max = 100, step = 1, unit = '', onChange }: {label: string; value: number; min?: number; max?: number; step?: number; unit?: string; onChange(value: number): void}): React.JSX.Element {
  return <Field label={label}><div className="appearance-range"><Slider ariaLabelForHandle={label} value={value} min={min} max={max} step={step} onChange={onChange} /><InputNumber aria-label={`${label}数值`} value={value} min={min} max={max} step={step} onChange={v => { if (v !== null) onChange(v) }} /><span>{unit}</span></div></Field>
}
function Color({ label, value, onChange, clear = false }: {label: string; value: string; onChange(v: string): void; clear?: boolean}): React.JSX.Element {
  const palette = useWallpaper(state => state.state.appearance.palette)
  const theme = useWallpaper(state => state.state.appearance.theme)
  const accent = useAccent()
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const swatches = [...colorSwatches(palette, dark), { name: '纯白', color: '#ffffff' }, { name: '纯黑', color: '#000000' }]
  return <Field label={label}><div className="appearance-color">
    <Space wrap><input aria-label={label} type="color" value={value || accent} onChange={e => onChange(e.target.value)} /><span>{value || '跟随主题'}</span>{clear && <Button size="small" onClick={() => onChange('')}>跟随主题</Button>}</Space>
    <div className="appearance-swatches" role="group" aria-label={`${label}预设颜色`}>{swatches.map(swatch => <button key={swatch.name} type="button" aria-label={`${label}：${swatch.name} ${swatch.color}`} title={`${swatch.name} ${swatch.color}`} aria-pressed={value.toLowerCase() === swatch.color} style={{ background: swatch.color }} onClick={() => onChange(swatch.color)} />)}</div>
  </div></Field>
}
function Toggle({ label, value, onChange, hint }: {label: string; value: boolean; onChange(v: boolean): void; hint?: string}): React.JSX.Element {
  return <Field label={label} hint={hint}><Switch aria-label={label} checked={value} onChange={onChange} /></Field>
}
function Choices<T extends string>({ label, value, choices, onChange, hint }: {label: string; value: T; choices: [T, string][]; onChange(v: T): void; hint?: string}): React.JSX.Element {
  return <Field label={label} hint={hint}><Select aria-label={label} value={value} options={choices.map(([value, label]) => ({ value, label }))} onChange={onChange} style={{ minWidth: 170 }} /></Field>
}
function Group({ title, children }: {title: string; children: React.ReactNode}): React.JSX.Element {
  return <section className="appearance-group" data-glass="cards"><h3>{title}</h3>{children}</section>
}
function AuthorControl({ prop, value, onChange }: { prop: AuthorProperty; value: AuthorValue; onChange(v: AuthorValue): void }): React.JSX.Element | null {
  if (prop.editable === false) return null
  if (prop.type === 'label') return <p>{prop.label}</p>
  if (prop.type === 'bool') return <Toggle label={prop.label} value={Boolean(value)} onChange={onChange} />
  if (prop.type === 'slider') return <Range label={prop.label} value={Number(value)} min={prop.min ?? 0} max={prop.max ?? 100} step={prop.step ?? .01} onChange={onChange} />
  if (prop.type === 'combo') return <Field label={prop.label}><Select aria-label={prop.label} value={prop.options?.findIndex(o => o.value === value)} options={prop.options?.map((o, index) => ({ label: o.label, value: index }))} onChange={index => { const option = prop.options?.[index]; if (option) onChange(option.value) }} style={{ minWidth: 180 }} /></Field>
  if (prop.type === 'color') {
    const rgb = String(value).split(' ').map(Number)
    const hex = String(value).startsWith('#') ? String(value) : '#' + rgb.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('')
    return <Color label={prop.label} value={/^#[0-9a-f]{6}$/i.test(hex) ? hex : '#ffffff'} onChange={hex => onChange([1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)).join(' '))} />
  }
  return <Field label={prop.label}><Input aria-label={prop.label} value={String(value)} maxLength={2000} onChange={e => onChange(e.target.value)} /></Field>
}
export default function AppearancePage(): React.JSX.Element {
  const { state, change, flush, accept, error } = useWallpaper(), { message } = App.useApp()
  const [busy, setBusy] = useState(false), [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [importErrors, setImportErrors] = useState<string[]>([])
  const [region, setRegion] = useState<'global' | GlassRegion>('global')
  const s = state.appearance, p = s.picture, b = s.playback, t = s.typography, e = s.effects
  const active = state.items.find(i => i.id === s.activeId)
  // 鼠标特效和桌宠画在壁纸上，没有显示壁纸时不起作用（和 WallpaperLayer 的条件一样）
  const wallOn = s.enabled && !!active && !active.hidden
  const needsWallpaper = !wallOn && <p className="appearance-hint">背景壁纸启用后生效。</p>
  const butterfly = state.items.find(i => i.builtin === 'shorekeeper-butterfly')
  const run = async (action: () => Promise<WallpaperState | void>): Promise<void> => {
    setBusy(true)
    try { await flush(); const result = await action(); if (result) accept(result) } catch (e) { void message.error(String(e)) } finally { setBusy(false) }
  }
  const imported = (folder: boolean): void => { void run(async () => { const result = await api.wallpaper.import(folder); setImportErrors(result.errors); if (result.imported) void message.success(`已导入 ${result.imported} 张壁纸`); return result.state }) }
  const picture = <K extends keyof typeof p>(key: K, value: typeof p[K]): void => change(a => { a.picture[key] = value })
  const playback = <K extends keyof typeof b>(key: K, value: typeof b[K]): void => change(a => { a.playback[key] = value })
  const typography = <K extends keyof typeof t>(key: K, value: typeof t[K]): void => change(a => { a.typography[key] = value })
  const effect = <K extends keyof typeof e>(key: K, value: typeof e[K]): void => change(a => { a.effects[key] = value })
  const glass = resolveGlassStyle(s.glass, region)
  const setGlass = <K extends keyof GlassStyle>(key: K, value: GlassStyle[K]): void => change(a => updateGlassStyle(a.glass, region, key, value))
  const edit = (item: WallpaperItem, patch: Parameters<typeof api.wallpaper.edit>[1]): void => { void run(() => api.wallpaper.edit(item.id, patch)) }
  const items = state.items.filter(i => !i.builtin && i.name.toLowerCase().includes(query.toLowerCase()) && (filter === 'hidden' ? i.hidden : !i.hidden && (filter === 'all' || (filter === 'favorite' ? i.favorite : filter === i.kind))))
  const library = <>
    <div className="appearance-tools"><Input.Search aria-label="搜索壁纸" placeholder="搜索壁纸名称" value={query} onChange={event => setQuery(event.target.value)} /><Select aria-label="筛选壁纸" value={filter} onChange={setFilter} options={[['all','全部壁纸'],['favorite','收藏'],['image','图片'],['video','视频'],['web','网页'],['scene','场景'],['hidden','已隐藏']].map(([value,label]) => ({value,label}))} /><Button icon={<PictureOutlined />} onClick={() => imported(false)} loading={busy}>导入图片 / 视频</Button><Button icon={<FolderOpenOutlined />} onClick={() => imported(true)} disabled={busy}>导入项目 / 文件夹</Button></div>
    <p className="appearance-hint">支持图片、视频和含 project.json 的 Wallpaper Engine 网页 / 场景项目；也可选择 Workshop 根目录，按直属数字文件夹批量导入。仅记录原文件路径，不复制文件；请保留原文件的位置。</p>
    <details className="appearance-migration">
      <summary>从 Windows 迁移 Wallpaper Engine 壁纸到 Mac</summary>
      <ol>
        <li><strong>在 Windows 找到原项目。</strong>在 Wallpaper Engine 中右键壁纸，选择「在资源管理器中打开」；Steam 创意工坊项目通常位于 <code>steamapps/workshop/content/431960/数字ID/</code>。</li>
        <li><strong>复制整个数字文件夹到 Mac。</strong>保留所有子目录，不要只复制预览图、快捷方式、project.json 或 scene.pkg。建议集中存放在固定的本地壁纸目录中；多个项目保留各自的数字文件夹。</li>
        <li><strong>在这里点击「导入项目 / 文件夹」。</strong>可选择单个项目目录，或包含多个直属数字文件夹的父目录。导入只记录路径，不会再复制资源；导入后不要移动、删除原文件。导入不会自动选中或开启背景，确认后点击壁纸卡片使用。</li>
      </ol>
      <div className="appearance-migration-formats">
        <p><strong>场景：</strong>完整项目目录，含 project.json、scene.pkg 或 scene.json，以及项目使用的 materials、textures、models、scripts、音频等资源。项目依赖的其他 Workshop 数字文件夹也需一同迁移，保留相邻目录结构。</p>
        <p><strong>网页：</strong>完整项目目录，含 project.json、入口 HTML 及全部 JS、CSS、图片等资源。</p>
        <p><strong>视频 / 图片：</strong>可迁移完整项目，也可直接导入单文件。视频优先使用 H.264 编码的 MP4 或兼容的 WebM；其他容器能否播放取决于编码。图片支持 PNG、JPG / JPEG、WebP、GIF、AVIF、BMP、SVG。</p>
      </div>
      <p className="appearance-hint">ZIP / RAR 请先解压。Windows 的 EXE、DLL 和专用插件不能在 Mac 播放；部分场景、系统音频响应及特殊效果可能不兼容。请使用有权使用的壁纸资源。</p>
    </details>
    {butterfly && <section className="appearance-recommendation" aria-label="推荐壁纸" data-glass="cards">
      {butterfly?.preview && <img className="appearance-builtin-preview" src={wallpaperUrl(butterfly, butterfly.preview)} alt="守岸人 · 听蝶不语场景预览" loading="lazy" />}
      <div className="appearance-builtin-body"><Tag>内置可选 · 场景</Tag><h3>鸣潮守岸人 · 听蝶不语</h3><p className="appearance-hint">完整场景已随应用提供，无需下载或导入。点击即可作为应用背景；默认不开启，也不会再复制到本机壁纸库。</p>
        <Button aria-label="使用听蝶不语内置场景" disabled={busy || !butterfly} onClick={() => { if (butterfly) change(a => { a.activeId = butterfly.id; a.enabled = true; a.playback.paused = false }) }}>{s.enabled && s.activeId === butterfly?.id ? '正在使用 · 再次播放' : '使用此场景'}</Button>
      </div>
    </section>}
    {importErrors.length > 0 && <Alert type="warning" title="部分资源未导入" description={importErrors.map((v, i) => <div key={i}>{v}</div>)} closable onClose={() => setImportErrors([])} />}
    {!items.length && <Empty description={state.items.some(i => !i.builtin) ? '没有符合筛选条件的壁纸' : '导入你喜欢的第一张壁纸'} />}
    <div className="appearance-library">{items.map(item => <article key={item.id} data-glass="cards" className={`appearance-tile ${item.id === s.activeId ? 'selected' : ''}`}>
      <button className="appearance-preview" disabled={busy || item.hidden} aria-label={`使用壁纸 ${item.name}`} onClick={() => change(a => { a.activeId = item.id; a.enabled = true })}>
        {item.preview ? <img src={wallpaperUrl(item, item.preview)} alt="" loading="lazy" /> : <div className="appearance-placeholder"><PictureOutlined />{kindName[item.kind]}</div>}
        <Tag>{kindName[item.kind]}</Tag>{item.id === s.activeId && <span className="appearance-selected">当前壁纸</span>}
      </button>
      <div className="appearance-tile-body"><Input aria-label={`壁纸名称 ${item.name}`} variant="borderless" key={item.name} defaultValue={item.name} maxLength={150} onBlur={event => { if (event.target.value.trim() && event.target.value !== item.name) edit(item, {name:event.target.value}) }} onPressEnter={event => event.currentTarget.blur()} />
        <Space size={4} wrap><Button aria-label={`${item.favorite ? '取消收藏' : '收藏'} ${item.name}`} size="small" type="text" icon={item.favorite ? <StarFilled /> : <StarOutlined />} disabled={busy} onClick={() => edit(item, {favorite:!item.favorite})} /><Button size="small" type="text" disabled={busy} onClick={() => edit(item, {hidden:!item.hidden})}>{item.hidden ? '恢复' : '隐藏'}</Button><Popconfirm title="从壁纸库移除？" description="仅移除列表记录，原始壁纸文件不受影响。" onConfirm={() => run(() => api.wallpaper.remove(item.id))}><Button size="small" type="text" danger disabled={busy}>移除</Button></Popconfirm></Space>
      </div>
    </article>)}</div>
  </>
  const visual = <>
    <Group title="成套主题配色"><p className="appearance-hint">Catppuccin 官方色卡：同时搭配界面、强调色、玻璃底色、光标及特效颜色。各处仍可单独修改。</p><div className="appearance-palettes">
      <button type="button" className={s.palette === 'default' ? 'selected' : ''} onClick={() => change(a => { a.palette = 'default'; a.theme = 'system'; a.accent = ''; a.typography.text = ''; a.typography.secondary = ''; a.typography.caret = '#93a9f5'; a.effects.color = '#93a9f5'; a.glass.global.color = defaultAppearance().glass.global.color; for (const r of Object.values(a.glass.regions)) r.color = a.glass.global.color })}><strong>纸与墨</strong><small>应用默认配色</small></button>
      {(Object.keys(palettes) as (keyof typeof palettes)[]).map(id => { const palette = palettes[id]; return <button type="button" key={id} className={s.palette === id ? 'selected' : ''} aria-pressed={s.palette === id} onClick={() => change(a => applyPalette(a, id))} style={{background:palette.colors.base,color:palette.colors.text}}><strong>{palette.name}</strong><small>{palette.dark ? '深色' : '浅色'}</small><span className="appearance-palette-colors">{(['blue','mauve','pink','peach','yellow','green','teal'] as const).map(key => <i key={key} style={{background:palette.colors[key]}} />)}</span></button> })}
    </div></Group><Group title="主题与画面"><Choices label="界面主题" value={s.theme} choices={[["system","跟随系统"],["light","浅色"],["dark","深色"]]} onChange={v => change(a => { a.theme = v; a.palette = 'default' })} /><Color label="强调色" value={s.accent} clear onChange={v => change(a => { a.accent = v })} />
      <Choices label="画面适配" value={p.fit} choices={[["cover","填满（裁剪）"],["contain","完整显示"],["stretch","拉伸"],["center","原始大小居中"]]} onChange={v => picture('fit', v)} />
      <Range label="水平位置" value={p.x} onChange={v => picture('x', v)} unit="%" /><Range label="垂直位置" value={p.y} onChange={v => picture('y', v)} unit="%" /><Range label="缩放" value={p.zoom} min={50} max={250} onChange={v => picture('zoom', v)} unit="%" />
      <Toggle label="水平翻转" value={p.flipX} onChange={v => picture('flipX', v)} /><Toggle label="垂直翻转" value={p.flipY} onChange={v => picture('flipY', v)} />
      {([['blur','模糊',40,'px'],['brightness','亮度',200,'%'],['contrast','对比度',200,'%'],['saturation','饱和度',200,'%'],['opacity','壁纸透明度',100,'%'],['scrim','深色遮罩',100,'%']] as const).map(([key,label,max,unit]) => <Range key={key} label={label} value={p[key]} max={max} unit={unit} onChange={v => picture(key, v)} />)}
    </Group>
    <Group title="切换动画"><Choices label="动画效果" value={b.transition} choices={[["cut","直接切换"],["fade","淡入淡出"],["push","推入"],["wipe","擦除"],["iris","圆形展开"],["zoom","缩放"],["bands","条带展开"]]} onChange={v => playback('transition', v)} /><Choices label="切换方向（推入 / 擦除）" value={b.direction} choices={[["left","向左"],["right","向右"],["up","向上"],["down","向下"]]} onChange={v => playback('direction', v)} /><Range label="动画时长" value={b.duration} min={100} max={3000} step={50} unit="ms" onChange={v => playback('duration', v)} /></Group>
  </>
  const playing = <><Group title="播放与节能"><Toggle label="静音" value={b.muted} onChange={v => playback('muted', v)} /><Range label="音量" value={b.volume} onChange={v => playback('volume', v)} unit="%" /><Range label="视频播放速度" value={b.rate} min={.25} max={3} step={.25} unit="×" onChange={v => playback('rate', v)} /><Field label="场景帧率"><Select aria-label="场景帧率" value={b.fps} options={[15,30,60].map(value => ({value,label:`${value} FPS`}))} onChange={v => playback('fps', v)} style={{minWidth:170}} /></Field><Range label="场景渲染比例" value={b.quality} min={50} max={100} step={25} unit="%" onChange={v => playback('quality', v)} /><Toggle label="隐藏或最小化时暂停" value={b.pauseHidden} onChange={v => playback('pauseHidden', v)} /><Toggle label="电池供电时暂停" value={b.pauseBattery} onChange={v => playback('pauseBattery', v)} /></Group>
    <Group title="自动轮播"><Toggle label="启用轮播" value={b.rotation} onChange={v => playback('rotation', v)} /><Range label="切换间隔" value={b.interval} min={5} max={7200} step={5} unit="秒" onChange={v => playback('interval', v)} /><Choices label="播放顺序" value={b.order} choices={[["sequential","按资料库顺序"],["random","随机（避免连续重复）"]]} onChange={v => playback('order', v)} /><Toggle label="等待视频播放结束再切换" value={b.waitForEnd} onChange={v => playback('waitForEnd', v)} /><Field label="轮播列表" hint="留空时使用全部未隐藏壁纸"><Select aria-label="轮播列表" mode="multiple" value={b.playlist} options={state.items.filter(i => !i.hidden).map(i => ({label:i.name,value:i.id}))} onChange={v => playback('playlist', v)} style={{width:'100%'}} placeholder="全部未隐藏壁纸" /></Field></Group></>
  const glassTab = <><Group title="dsh 玻璃预设"><p className="appearance-hint">七套参考预设已降低磨砂强度，保留更多壁纸细节。应用玻璃参数及遮罩后，仍可在下面逐项调整。</p><Field label="选择玻璃预设"><Select aria-label="选择玻璃预设" placeholder="自定义玻璃" value={glassPresets.find(preset => preset.scrim === s.picture.scrim && Object.entries(preset.global).every(([key,value]) => s.glass.global[key as keyof GlassStyle] === value) && (Object.keys(preset.regions) as GlassRegion[]).every(key => Object.entries(preset.regions[key]).every(([field,value]) => (s.glass.regions[key] as unknown as Record<string, unknown>)[field] === value)))?.id} style={{minWidth:220}} options={glassPresets.map(preset => ({value:preset.id,label:preset.name}))} onChange={id => { const preset = glassPresets.find(p => p.id === id); if (preset) change(a => applyGlassPreset(a, preset)) }} /></Field></Group><Group title="分区玻璃效果"><p className="appearance-hint">壁纸启用后生效。调整全局时，会同步所有分区的对应参数，保留其他参数；单独调整分区时，会自动启用独立样式。关闭独立样式后，该区域重新跟随全局。<HelpHint id="glassMaterial" /></p><Choices label="调整区域" value={region} choices={[["global","全局默认"],["rail","导航栏"],["header","顶栏"],["content","页面底板"],["cards","卡片与设置面板"],["editor","编辑器"]]} onChange={v => setRegion(v as 'global' | GlassRegion)} />{region !== 'global' && <Toggle label="此区域使用独立样式" value={s.glass.regions[region].custom} onChange={v => change(a => { setGlassRegionCustom(a.glass, region, v) })} />}{region !== 'content' && region !== 'editor' && <Choices label="材质" hint="液态：透过玻璃的壁纸带一点折射，边缘有高光。只用于导航栏、顶栏和卡片与设置面板" value={glass.material ?? 'frost'} choices={[["frost","磨砂"],["liquid","液态"]]} onChange={v => setGlass('material', v === 'liquid' ? v : undefined)} />}<Color label="玻璃底色" value={glass.color} onChange={v => setGlass('color', v)} /><Range label="不透明度" value={glass.opacity} onChange={v => setGlass('opacity', v)} unit="%" /><Range label="玻璃可读性保真" value={glass.fidelity ?? 100} unit="%" onChange={v => setGlass('fidelity', v)} /><Range label="背景模糊" value={glass.blur} max={60} unit="px" onChange={v => setGlass('blur', v)} /><Range label="边框亮度" value={glass.border} unit="%" onChange={v => setGlass('border', v)} /><Range label="圆角" value={glass.radius} max={40} unit="px" onChange={v => setGlass('radius', v)} /></Group></>
  const fonts = <Group title="字体与文字"><Toggle label="启用自定义字体" value={t.enabled} onChange={v => typography('enabled', v)} /><Field label="界面字体" hint="填写这台 Mac 已安装的字体名称"><Input aria-label="界面字体" value={t.family} maxLength={150} placeholder="例如 PingFang SC" onChange={v => typography('family', v.target.value)} /></Field><Range label="字号" value={t.size} min={10} max={24} unit="px" onChange={v => typography('size', v)} /><Range label="字重" value={t.weight} min={300} max={800} step={100} onChange={v => typography('weight', v)} /><Range label="行高" value={t.lineHeight} min={1} max={2.5} step={.1} onChange={v => typography('lineHeight', v)} /><Color label="正文颜色" value={t.text} clear onChange={v => typography('text', v)} /><Color label="次要文字颜色" value={t.secondary} clear onChange={v => typography('secondary', v)} /><Field label="代码字体"><Input aria-label="代码字体" value={t.codeFamily} maxLength={150} placeholder="例如 Menlo" onChange={v => typography('codeFamily', v.target.value)} /></Field><Range label="代码字号" value={t.codeSize} min={10} max={24} unit="px" onChange={v => typography('codeSize', v)} /><Color label="光标颜色" value={t.caret} onChange={v => typography('caret', v)} /></Group>
  const fx = <><Group title="鼠标互动 · dsh">{needsWallpaper}<Toggle label="启用鼠标特效" value={e.enabled} onChange={v => effect('enabled', v)} />
    <Choices label="点击特效" value={e.click} choices={[["none","关闭"],["ripple","轻柔涟漪"],["spark","星火"],["both","涟漪 + 星火"]]} onChange={v => effect('click', v)} />
    <Range label="点击半径" value={e.clickSize} min={40} max={400} unit="px" onChange={v => effect('clickSize', v)} /><Range label="点击光晕" value={e.clickGlow} unit="%" onChange={v => effect('clickGlow', v)} />
    <Choices label="鼠标轨迹" value={e.trail} choices={[["none","关闭"],["comet","彗尾"],["dust","星尘"]]} onChange={v => effect('trail', v)} />
    <Range label="轨迹时长" value={e.trailLength} min={80} max={2000} step={10} unit="ms" onChange={v => effect('trailLength', v)} /><Range label="轨迹粗细" value={e.trailWidth} min={1} max={12} unit="px" onChange={v => effect('trailWidth', v)} /><Range label="轨迹光晕" value={e.trailGlow} unit="%" onChange={v => effect('trailGlow', v)} />
    <Choices label="特效配色" value={e.colorMode} choices={[["accent","跟随强调色"],["rainbow","流动彩虹"],["custom","自定义"]]} onChange={v => effect('colorMode', v)} />
    <Color label="特效颜色" value={e.color} onChange={v => change(a => { a.effects.color = v; a.effects.colorMode = 'custom' })} />
    <Range label="特效不透明度" value={e.opacity} min={10} unit="%" onChange={v => effect('opacity', v)} />
    <Choices label="特效混合模式" value={e.blend} choices={[["screen","滤色（发光）"],["normal","正常"],["overlay","叠加"],["multiply","正片叠底"],["lighten","变亮"]]} onChange={v => effect('blend', v)} />
    <Range label="鼠标视差幅度" value={e.parallax} max={30} unit="px" onChange={v => effect('parallax', v)} />
    <p className="appearance-hint">涟漪采用轻量单圈扩散；星火与组合效果仍可单独选择。鼠标特效以 60fps 为目标，仅重绘特效区域，保留 Retina 清晰度与完整轨迹；空闲和窗口隐藏时停止绘制。复杂场景、视频源帧率和设备负载会影响实际帧率，不能保证始终不掉帧。控件点击不触发背景点击效果。</p>
    </Group><Group title="自定义桌宠图片">{needsWallpaper}<Field label="图片" hint="从已经导入的图片壁纸中选择，支持透明 PNG / GIF"><Select aria-label="桌宠图片" allowClear value={e.mascotId ?? undefined} onChange={v => effect('mascotId', v ?? null)} style={{width:'100%'}} options={state.items.filter(i => i.kind === 'image').map(i => ({value:i.id,label:i.name}))} /></Field><Range label="图片大小" value={e.mascotSize} min={40} max={500} unit="px" onChange={v => effect('mascotSize', v)} /><Range label="水平位置" value={e.mascotX} unit="%" onChange={v => effect('mascotX', v)} /><Range label="垂直位置" value={e.mascotY} unit="%" onChange={v => effect('mascotY', v)} /><Range label="图片不透明度" value={e.mascotOpacity} unit="%" onChange={v => effect('mascotOpacity', v)} /></Group></>
  const author = <Group title={active ? `${active.name} · 作者参数` : '作者参数'}><p className="appearance-hint">网页与场景壁纸由 WebWallGL 播放，支持的效果取决于项目兼容性。Windows 插件、可执行程序和需要系统音频采集的效果暂不支持；不兼容时会显示错误。</p>{active?.properties.length ? active.properties.map(prop => <AuthorControl key={prop.key} prop={prop} value={active.values[prop.key] ?? prop.value} onChange={value => edit(active, {values:{[prop.key]:value}})} />) : <Empty description="当前壁纸没有提供可调整的作者参数" />}</Group>
  const credits = <Group title="致谢与参考项目"><p className="appearance-hint">感谢以下开源项目提供设计、实现思路与兼容性参考。</p>{[
    ['dsh-wallpaper-engine', 'https://github.com/elysia395/dsh-wallpaper-engine', '鼠标轨迹、点击特效与玻璃预设。相关移植代码保留 MIT 许可。'],
    ['DeskMotion', 'https://github.com/Kevinnb66699/DeskMotion', 'macOS 壁纸播放方案与 Wallpaper Engine 场景播放参考。'],
    ['Catppuccin Palette', 'https://github.com/catppuccin/palette', 'Latte、Frappé、Macchiato、Mocha 配色及颜色预设。']
  ].map(([name,url,detail]) => <div className="appearance-credit" key={url}><strong>{name}</strong><p>{detail}</p><Button type="link" onClick={() => { void api.app.openExternal(url).catch(err => message.error(String(err))) }}>{url}</Button></div>)}</Group>
  return <div className="appearance-page" aria-busy={busy}>
    <div className="appearance-intro"><div><h2>让作业空间，也有你的风景</h2><p>本机壁纸库 · 动态播放 · 自定义外观</p></div><Space><Switch aria-label="启用背景壁纸" checked={s.enabled} onChange={v => change(a => { a.enabled = v })} /><span>背景壁纸</span><Button icon={b.paused ? <PlayCircleOutlined /> : <PauseOutlined />} onClick={() => playback('paused', !b.paused)}>{b.paused ? '继续播放' : '暂停播放'}</Button></Space></div>
    {error && <Alert type="error" title={error} />}
    <div className="appearance-current"><span>当前：{active?.name ?? '尚未选择壁纸'}</span><span>设置自动保存 · 仅作为 SpringSense 应用背景</span></div>
    <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}><Tabs items={[{key:'library',label:`壁纸库 (${state.items.filter(i => !i.builtin).length})`,children:library},{key:'visual',label:'画面与主题',children:visual},{key:'playback',label:'播放与轮播',children:playing},{key:'glass',label:'玻璃效果',children:glassTab},{key:'fonts',label:'字体',children:fonts},{key:'css',label:'自定义 CSS',children:<CustomCssPanel />},{key:'themes',label:'主题工坊',children:<ThemeWorkshop />},{key:'effects',label:'互动特效',children:fx},{key:'author',label:'作者参数',children:author},{key:'credits',label:'致谢',children:credits}]} /></fieldset>
    <div className="appearance-footer"><Space wrap><Button disabled={busy} onClick={() => run(async () => { if (await api.wallpaper.exportPreset()) void message.success('外观预设已导出') })}>导出外观预设</Button><Button disabled={busy} onClick={() => run(() => api.wallpaper.importPreset())}>导入外观预设</Button><Popconfirm title="恢复默认外观？" description="壁纸库和导入的文件会保留。" onConfirm={() => change(a => { const defaults: AppearanceSettings = defaultAppearance(); defaults.activeId = a.activeId; Object.assign(a, defaults) })}><Button disabled={busy}>恢复默认外观</Button></Popconfirm></Space></div>
  </div>
}
