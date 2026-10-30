import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { WALLPAPER_PLAYER_PATH, nextWallpaper, wallpaperUrl, type AppearanceSettings, type WallpaperItem, type WallpaperRuntime } from '@shared/wallpaper'
import { useWallpaper } from '../../store/wallpaper'
import { api } from '../../lib/api'
import { useAppEvent } from '../../lib/useAppEvent'
import PointerEffects from './PointerEffects'
import LiquidGlassFilter from './LiquidGlassFilter'
import { useAccent } from '../../theme/accent'
import './wallpaper.css'

function Media({ item, settings, paused, onEnd, onError }: { item: WallpaperItem; settings: AppearanceSettings; paused: boolean; onEnd(): void; onError(error: string): void }): React.JSX.Element {
  const video = useRef<HTMLVideoElement>(null), frame = useRef<HTMLIFrameElement>(null), frameReady = useRef(false)
  const origin = `sswallpaper://${item.id}`
  const { picture: p, playback: b } = settings
  const fit = p.fit === 'stretch' ? 'fill' : p.fit === 'center' ? 'none' : p.fit
  const style: CSSProperties = { width: '100%', height: '100%', objectFit: fit, objectPosition: `${p.x}% ${p.y}%` }
  const configure = (): void => {
    if (!frameReady.current) return
    frame.current?.contentWindow?.postMessage({ springWallpaper: true, type: 'configure', id: item.id, kind: item.kind, entry: item.entry, fit: p.fit === 'center' ? 'contain' : p.fit, fps: b.fps, quality: b.quality, volume: b.muted ? 0 : b.volume / 100, paused, values: Object.fromEntries(item.properties.filter(x => x.type !== 'label').map(x => [x.key, item.values[x.key] ?? x.value])) }, origin)
  }
  useEffect(() => {
    const v = video.current
    if (v) { v.muted = b.muted; v.volume = b.volume / 100; v.playbackRate = b.rate; if (paused) v.pause(); else void v.play().catch(e => onError(`视频无法播放：${String(e)}`)) }
    configure()
  }, [paused, b.muted, b.volume, b.rate, b.fps, b.quality, p.fit, item.values])
  const latestConfigure = useRef(configure), latestError = useRef(onError)
  latestConfigure.current = configure; latestError.current = onError
  useEffect(() => {
    if (item.kind !== 'web' && item.kind !== 'scene') return
    let pointerFrame = 0, latestPointer: { x: number; y: number; buttons: number } | undefined
    const receive = (e: MessageEvent): void => {
      if (e.source !== frame.current?.contentWindow || e.origin !== origin || !e.data?.springWallpaper) return
      if (e.data.type === 'listening') { frameReady.current = true; latestConfigure.current() }
      if (e.data.type === 'error') latestError.current(`动态壁纸无法完整播放：${String(e.data.value).slice(0, 500)}`)
    }
    const pointer = (e: PointerEvent): void => {
      if (!frameReady.current || paused) return
      latestPointer = { x: e.clientX / innerWidth, y: e.clientY / innerHeight, buttons: e.buttons }
      if (!pointerFrame) pointerFrame = requestAnimationFrame(() => {
        pointerFrame = 0
        frame.current?.contentWindow?.postMessage({ springWallpaper: true, type: 'pointer', ...latestPointer }, origin)
      })
    }
    window.addEventListener('message', receive); window.addEventListener('pointermove', pointer, { passive: true })
    return () => { cancelAnimationFrame(pointerFrame); window.removeEventListener('message', receive); window.removeEventListener('pointermove', pointer) }
  }, [item.id, item.kind, origin, paused])
  if (item.kind === 'image') return <img src={wallpaperUrl(item)} alt="" style={style} onError={() => onError('图片无法读取，请重新导入完整文件')} />
  if (item.kind === 'video') return <video ref={video} src={wallpaperUrl(item)} style={style} autoPlay={!paused} muted={b.muted} playsInline loop={!b.rotation || !b.waitForEnd} onEnded={onEnd} onError={() => onError('视频无法读取或播放：请确认原文件还在（移动硬盘已连接）；否则转为 H.264 MP4 或 WebM 后重新导入，或在壁纸库里移除')} />
  // 不能用 Tab 走进壁纸
  return <iframe ref={frame} title={`${item.name} 动态背景`} src={`${origin}/${WALLPAPER_PLAYER_PATH}/index.html`} sandbox="allow-scripts allow-same-origin" allow="autoplay" tabIndex={-1} onLoad={() => { frameReady.current = true; configure() }} style={{ ...style, border: 0 }} />
}

export default function WallpaperLayer(): React.JSX.Element | null {
  const { state, load, change, error: saveError } = useWallpaper()
  const s = state.appearance, b = s.playback, p = s.picture, effects = s.effects
  const item = state.items.find(x => x.id === s.activeId && !x.hidden)
  // 真正显示的那张（壁纸关着时没有）：过渡按它算，打开壁纸时不会从一张没显示过的旧壁纸淡入
  const shown = s.enabled ? item : undefined
  const [runtime, setRuntime] = useState<WallpaperRuntime>({ visible: true, onBattery: false, suspended: false })
  const [error, setError] = useState(''), [hidden, setHidden] = useState(document.hidden)
  // 切换壁纸：原来那张（previous）留着淡出，新的从「未进入」开始。在渲染时就算出来，两层用壁纸 id 作 key，原来那张不会被重新加载
  const [layers, setLayers] = useState<{ shown?: WallpaperItem; previous?: WallpaperItem; entered: boolean }>({ entered: false })
  // 同一张壁纸换了对象（改了参数、名称）时也更新，淡出时用的是最新的
  if (layers.shown !== shown) setLayers(layers.shown?.id === shown?.id ? { ...layers, shown } : { shown, previous: layers.shown, entered: false })
  const { previous, entered } = layers
  const surface = useRef<HTMLDivElement>(null)
  const elapsed = useRef(0)
  const accent = useAccent()
  // 动态壁纸拿到焦点时马上还给之前的输入框（菜单里的「粘贴」、输入法上屏不经过按键，主进程拦不到）；按键被主进程拦下时还会提示
  const lastFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const remember = (e: FocusEvent): void => { if (e.target instanceof HTMLElement && e.target.tagName !== 'IFRAME') lastFocus.current = e.target }
    const inWallpaper = (el: Element | null): el is HTMLIFrameElement => el instanceof HTMLIFrameElement && !!el.closest('.wallpaper-layer')
    let timer = 0
    // 焦点进了子 frame 时顶层窗口收到 blur；在 blur 里同步改焦点会让渲染进程和浏览器的焦点对不上，所以放到下一轮
    const bounce = (): void => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!inWallpaper(document.activeElement)) return
        document.activeElement.blur()
        lastFocus.current?.focus()
      }, 0)
    }
    document.addEventListener('focusin', remember)
    window.addEventListener('blur', bounce)
    return () => { clearTimeout(timer); document.removeEventListener('focusin', remember); window.removeEventListener('blur', bounce) }
  }, [])
  useAppEvent(['wallpaper-focus'], () => {
    if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur()
    lastFocus.current?.focus()
    setError('这个动态壁纸想接收键盘输入，已被拦下。如果打字没反应，请关闭这个壁纸')
  })
  useEffect(() => { void load() }, [load])
  // 只在显示壁纸时查窗口是否可见、是否用电池（壁纸默认关闭，不用每 2 秒跑一次）
  const active = s.enabled && !!item
  useEffect(() => {
    if (!active) return
    let alive = true
    const check = (): void => { void api.wallpaper.runtime().then(v => { if (alive) setRuntime(old => old.visible === v.visible && old.onBattery === v.onBattery && old.suspended === v.suspended ? old : v) }).catch(() => {}) }
    check(); const timer = setInterval(check, 2000)
    const visibility = (): void => setHidden(document.hidden)
    visibility(); document.addEventListener('visibilitychange', visibility)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [active])
  const paused = b.paused || runtime.suspended || (b.pauseHidden && (hidden || !runtime.visible)) || (b.pauseBattery && runtime.onBattery)
  const advance = (): void => {
    const state = useWallpaper.getState().state, next = nextWallpaper(state)
    if (next && next !== state.appearance.activeId) change(a => { a.activeId = next })
  }
  useEffect(() => {
    elapsed.current = 0; setError('')
    let secondFrame = 0
    const frame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(() => setLayers(l => ({ ...l, entered: true }))) })
    const timer = setTimeout(() => setLayers(l => ({ ...l, previous: undefined })), b.transition === 'cut' ? 0 : b.duration + 50)
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(secondFrame); clearTimeout(timer) }
  }, [shown?.id, b.duration, b.transition])
  useEffect(() => {
    // 视频放不了（文件不见了等）时不等它放完，按间隔照常轮播
    if (!s.enabled || !b.rotation || paused || (item?.kind === 'video' && b.waitForEnd && !error)) return
    const timer = setInterval(() => { elapsed.current++; if (elapsed.current >= b.interval) { elapsed.current = 0; advance() } }, 1000)
    return () => clearInterval(timer)
  }, [s.enabled, item?.id, b.rotation, b.interval, b.waitForEnd, b.order, b.playlist, paused, error])
  useEffect(() => {
    const node = surface.current
    if (!s.enabled || !item || !effects.parallax || paused) {
      node?.style.removeProperty('--wall-dx'); node?.style.removeProperty('--wall-dy')
      return
    }
    let raf = 0, x = 0, y = 0
    const move = (event: PointerEvent): void => {
      x = event.clientX; y = event.clientY
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0
        node?.style.setProperty('--wall-dx', `${(x / innerWidth - .5) * effects.parallax}px`)
        node?.style.setProperty('--wall-dy', `${(y / innerHeight - .5) * effects.parallax}px`)
      })
    }
    window.addEventListener('pointermove', move, { passive: true })
    return () => { cancelAnimationFrame(raf); window.removeEventListener('pointermove', move) }
  }, [s.enabled, item?.id, effects.parallax, paused])
  if (!s.enabled || !item) return saveError ? <div role="alert" className="wallpaper-notice">{saveError}</div> : null
  const mascot = state.items.find(x => x.id === effects.mascotId && x.kind === 'image')
  const transform = `translate(var(--wall-dx,0px),var(--wall-dy,0px)) scale(${p.zoom / 100}) scaleX(${p.flipX ? -1 : 1}) scaleY(${p.flipY ? -1 : 1})`
  const mediaStyle: CSSProperties = { transform, filter: `blur(${p.blur}px) brightness(${p.brightness}%) contrast(${p.contrast}%) saturate(${p.saturation}%)`, opacity: p.opacity / 100 }
  return <>
    <div className="wallpaper-layer" aria-hidden="true" ref={surface} style={{ '--wall-duration': `${b.duration}ms`, '--wall-push-x': b.direction === 'left' ? '100%' : b.direction === 'right' ? '-100%' : '0%', '--wall-push-y': b.direction === 'up' ? '100%' : b.direction === 'down' ? '-100%' : '0%' } as CSSProperties}>
      <div className="wallpaper-picture" style={mediaStyle}>
        {/* 两层按 id 排固定的顺序、当前那张用 z-index 放上面：来回切换（A → B → A）时 React 不用挪动节点，iframe 不会重新加载 */}
        {[previous && previous.id !== item.id ? previous : undefined, item].filter((x): x is WallpaperItem => !!x).sort((x, y) => (x.id < y.id ? -1 : 1)).map(x => x === item
          ? <div className={`wallpaper-media wall-transition-${b.transition} ${entered ? 'wall-entered' : ''}`} style={{ zIndex: 1 }} key={x.id}><Media item={x} settings={s} paused={paused} onEnd={advance} onError={setError} /></div>
          : <div className="wallpaper-media" key={x.id}><Media item={x} settings={s} paused onEnd={() => {}} onError={() => {}} /></div>)}
      </div>
      <div className="wallpaper-scrim" style={{ background: `rgb(0 0 0 / ${p.scrim}%)` }} />
    </div>
    {mascot && <img className="wallpaper-mascot" src={wallpaperUrl(mascot)} alt="" style={{ width: effects.mascotSize, left: `${effects.mascotX}%`, top: `${effects.mascotY}%`, opacity: effects.mascotOpacity / 100 }} />}
    <PointerEffects effects={effects} accent={accent} />
    {/* 玻璃选了「液态」时 backdrop-filter 引用它；只在显示壁纸时有玻璃，所以放在这里 */}
    <LiquidGlassFilter />
    {(error || saveError) && <div className="wallpaper-notice" role="alert">{error || saveError}<button onClick={() => change(a => { a.enabled = false })}>关闭壁纸</button></div>}
  </>
}
