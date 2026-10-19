import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { WALLPAPER_PLAYER_PATH, nextWallpaper, wallpaperUrl, type AppearanceSettings, type WallpaperItem, type WallpaperRuntime } from '@shared/wallpaper'
import { useWallpaper } from '../../store/wallpaper'
import { api } from '../../lib/api'
import PointerEffects from './PointerEffects'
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
  if (item.kind === 'video') return <video ref={video} src={wallpaperUrl(item)} style={style} autoPlay={!paused} muted={b.muted} playsInline loop={!b.rotation || !b.waitForEnd} onEnded={onEnd} onError={() => onError('该视频格式或编码无法播放，建议转为 H.264 MP4 或 WebM 后导入')} />
  return <iframe ref={frame} title={`${item.name} 动态背景`} src={`${origin}/${WALLPAPER_PLAYER_PATH}/index.html`} sandbox="allow-scripts allow-same-origin" allow="autoplay" onLoad={() => { frameReady.current = true; configure() }} style={{ ...style, border: 0 }} />
}

export default function WallpaperLayer(): React.JSX.Element | null {
  const { state, load, change, error: saveError } = useWallpaper()
  const s = state.appearance, b = s.playback, p = s.picture, effects = s.effects
  const item = state.items.find(x => x.id === s.activeId && !x.hidden)
  const [runtime, setRuntime] = useState<WallpaperRuntime>({ visible: true, onBattery: false, suspended: false })
  const [error, setError] = useState(''), [hidden, setHidden] = useState(document.hidden)
  const [previous, setPrevious] = useState<WallpaperItem>(), [entered, setEntered] = useState(true)
  const current = useRef<WallpaperItem>(undefined), surface = useRef<HTMLDivElement>(null)
  const elapsed = useRef(0)
  const accent = useAccent()
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    let alive = true
    const check = (): void => { void api.wallpaper.runtime().then(v => { if (alive) setRuntime(old => old.visible === v.visible && old.onBattery === v.onBattery && old.suspended === v.suspended ? old : v) }).catch(() => {}) }
    check(); const timer = setInterval(check, 2000)
    const visibility = (): void => setHidden(document.hidden)
    document.addEventListener('visibilitychange', visibility)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [])
  const paused = b.paused || runtime.suspended || (b.pauseHidden && (hidden || !runtime.visible)) || (b.pauseBattery && runtime.onBattery)
  const advance = (): void => {
    const state = useWallpaper.getState().state, next = nextWallpaper(state)
    if (next && next !== state.appearance.activeId) change(a => { a.activeId = next })
  }
  useEffect(() => {
    elapsed.current = 0; setError('')
    setPrevious(current.current); current.current = item; setEntered(false)
    let secondFrame = 0
    const frame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(() => setEntered(true)) })
    const timer = setTimeout(() => setPrevious(undefined), b.transition === 'cut' ? 0 : b.duration + 50)
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(secondFrame); clearTimeout(timer) }
  }, [item?.id, b.duration, b.transition])
  useEffect(() => {
    if (!s.enabled || !b.rotation || paused || (item?.kind === 'video' && b.waitForEnd)) return
    const timer = setInterval(() => { elapsed.current++; if (elapsed.current >= b.interval) { elapsed.current = 0; advance() } }, 1000)
    return () => clearInterval(timer)
  }, [s.enabled, item?.id, b.rotation, b.interval, b.waitForEnd, b.order, b.playlist, paused])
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
        {previous && previous.id !== item.id && <div className="wallpaper-media"><Media item={previous} settings={s} paused onEnd={() => {}} onError={() => {}} /></div>}
        <div className={`wallpaper-media wall-transition-${b.transition} ${entered ? 'wall-entered' : ''}`} key={item.id}>
          <Media item={item} settings={s} paused={paused} onEnd={advance} onError={setError} />
        </div>
      </div>
      <div className="wallpaper-scrim" style={{ background: `rgb(0 0 0 / ${p.scrim}%)` }} />
    </div>
    {mascot && <img className="wallpaper-mascot" src={wallpaperUrl(mascot)} alt="" style={{ width: effects.mascotSize, left: `${effects.mascotX}%`, top: `${effects.mascotY}%`, opacity: effects.mascotOpacity / 100 }} />}
    <PointerEffects effects={effects} accent={accent} />
    {(error || saveError) && <div className="wallpaper-notice" role="alert">{error || saveError}<button onClick={() => change(a => { a.enabled = false })}>关闭壁纸</button></div>}
  </>
}
