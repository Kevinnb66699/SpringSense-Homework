import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { BUILTIN_BUTTERFLY_ID, normalizeAppearance, validWallpaperId, type AuthorProperty, type AuthorValue, type WallpaperImportResult, type WallpaperItem, type WallpaperState } from '@shared/wallpaper'

export const isInside = (root: string, path: string): boolean => path === root || path.startsWith(root + sep)
export function safeAssetPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\') || isAbsolute(value) || value.split('/').some(s => s === '..' || s === '.')) return null
  return value
}
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
const scalar = (v: unknown): v is AuthorValue => typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))
export function authorProperties(project: unknown): AuthorProperty[] {
  const props = object(object(object(project).general).properties)
  const label = (v: unknown): string => {
    const translations = object(v)
    return String(typeof v === 'string' ? v : translations['zh-chs'] ?? translations['zh-cht'] ?? translations['en-us'] ?? '').replace(/<[^>]*>/g, '').slice(0, 500)
  }
  return Object.entries(props).sort(([a, x], [b, y]) => Number(object(x).order ?? 0) - Number(object(y).order ?? 0) || (a < b ? -1 : 1)).slice(0, 100).flatMap(([key, raw]) => {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) return []
    const p = object(raw), type = p.type === 'text' ? 'label' : String(p.type)
    if (!['slider', 'bool', 'color', 'textinput', 'label', 'combo'].includes(type) || (type !== 'label' && !scalar(p.value))) return []
    return [{ key, label: label(p.text) || key, type: type as AuthorProperty['type'], value: scalar(p.value) ? p.value : '', editable: p.editable !== false,
      min: typeof p.min === 'number' ? p.min : undefined, max: typeof p.max === 'number' ? p.max : undefined,
      step: typeof p.step === 'number' && p.step > 0 ? p.step : undefined,
      options: Array.isArray(p.options) ? p.options.slice(0, 100).flatMap(v => { const o = object(v); return scalar(o.value) ? [{ label: label(o.label) || String(o.value), value: o.value }] : [] }) : undefined }]
  })
}
export function validateProperty(property: AuthorProperty, value: unknown): AuthorValue {
  if (property.type === 'bool' && typeof value === 'boolean') return value
  if (property.type === 'slider' && typeof value === 'number' && Number.isFinite(value)) return Math.max(property.min ?? 0, Math.min(property.max ?? 100, value))
  if (property.type === 'combo' && property.options?.some(o => o.value === value)) return value as AuthorValue
  if (property.type === 'textinput' && typeof value === 'string') return value.slice(0, 2000)
  if (property.type === 'color' && typeof value === 'string' && /^(#[a-f0-9]{6}|\d*\.?\d+ \d*\.?\d+ \d*\.?\d+)$/i.test(value)) return value
  throw new Error('壁纸参数值无效')
}
const images = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp', '.svg'])
const videos = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv'])
async function containedFile(root: string, asset: string): Promise<string | null> {
  if (!safeAssetPath(asset)) return null
  try {
    const [r, p] = await Promise.all([realpath(root), realpath(resolve(root, asset))])
    return isInside(r, p) && (await lstat(p)).isFile() ? p : null
  } catch { return null }
}

async function validateScene(root: string, entry: string | null): Promise<void> {
  const loose = entry?.toLowerCase().endsWith('.json') ? await containedFile(root, entry) : null
  if (loose) {
    const scene = object(JSON.parse(await readFile(loose, 'utf8')))
    if (!Array.isArray(scene.objects) || !scene.general) throw new Error('场景入口内容无效')
    return
  }
  const pkg = await containedFile(root, 'scene.pkg')
  if (!pkg) throw new Error('缺少 scene.pkg 或有效的场景入口，请选择完整项目')
  const file = await open(pkg, 'r')
  try {
    const size = (await file.stat()).size
    const read = async (offset: number, length: number): Promise<Buffer> => {
      if (offset + length > size) throw new Error('场景包不完整')
      const buffer = Buffer.alloc(length)
      if ((await file.read(buffer, 0, length, offset)).bytesRead !== length) throw new Error('场景包不完整')
      return buffer
    }
    const magicLength = (await read(0, 4)).readUInt32LE()
    if (magicLength < 4 || magicLength > 16 || !(await read(4, magicLength)).toString().startsWith('PKGV')) throw new Error('无效的场景包格式')
    const count = (await read(4 + magicLength, 4)).readUInt32LE()
    if (!count || count > 30000) throw new Error('场景包文件表无效')
    let offset = 8 + magicLength, sceneEntry: { offset: number; size: number } | undefined
    const entries: { offset: number; size: number }[] = []
    for (let i = 0; i < count; i++) {
      const length = (await read(offset, 4)).readUInt32LE(); offset += 4
      if (!length || length > 4096) throw new Error('场景包文件名无效')
      const name = (await read(offset, length)).toString(); offset += length
      const range = await read(offset, 8); offset += 8
      const entry = { offset: range.readUInt32LE(0), size: range.readUInt32LE(4) }
      entries.push(entry)
      if (name === 'scene.json') sceneEntry = entry
    }
    if (!sceneEntry || sceneEntry.size > 20_000_000 || entries.some(e => offset + e.offset + e.size > size)) throw new Error('场景包缺少有效的 scene.json 或资源不完整')
    const scene = object(JSON.parse((await read(offset + sceneEntry.offset, sceneEntry.size)).toString()))
    if (!Array.isArray(scene.objects) || !scene.general) throw new Error('场景内容无效')
  } finally { await file.close() }
}

async function readProject(path: string, visited = new Set<string>()): Promise<{ data: Record<string, unknown>; roots: string[] }> {
  if (visited.has(path) || visited.size >= 8) throw new Error('壁纸预设存在循环依赖或依赖层级过多')
  visited.add(path)
  const file = await containedFile(path, 'project.json')
  if (!file) throw new Error('缺少 project.json，不是完整壁纸项目')
  if ((await lstat(file)).size > 2_000_000) throw new Error('project.json 过大')
  const data = object(JSON.parse(await readFile(file, 'utf8')))
  if (!data.dependency) return { data, roots: [path] }
  const dependency = String(data.dependency)
  if (!/^\d+$/.test(dependency)) throw new Error('壁纸依赖编号无效')
  const sibling = join(dirname(path), dependency)
  let base: string
  try { base = await realpath(sibling) } catch { throw new Error(`缺少依赖壁纸 ${dependency}，请保留在同级目录`) }
  if (!isInside(await realpath(dirname(path)), base) || (await lstat(sibling)).isSymbolicLink()) throw new Error('依赖壁纸超出 Workshop 目录')
  const parent = await readProject(base, visited), general = object(parent.data.general)
  const properties = structuredClone(object(general.properties)), preset = object(data.preset)
  for (const [key, value] of Object.entries(preset)) {
    if (Object.hasOwn(properties, key) && scalar(value)) properties[key] = { ...object(properties[key]), value }
  }
  return { data: { ...parent.data, ...data, type: parent.data.type, file: parent.data.file, workshopid: parent.data.workshopid, general: { ...general, properties } }, roots: [path, ...parent.roots] }
}

async function describeWallpaper(path: string): Promise<WallpaperItem> {
  const info = await lstat(path), ext = extname(path).toLowerCase()
  if (info.isSymbolicLink()) throw new Error('不导入符号链接，请选择实际文件夹')
  const item: WallpaperItem = { id: randomUUID(), sourcePath: path, name: basename(path, ext), entry: basename(path), kind: 'image', addedAt: new Date().toISOString(), hidden: false, favorite: false, properties: [], values: {} }
  if (info.isFile()) {
    if (!images.has(ext) && !videos.has(ext)) throw new Error('请选择图片、视频或完整壁纸项目')
    if (!info.size) throw new Error('文件为空')
    item.kind = videos.has(ext) ? 'video' : 'image'
    item.preview = item.kind === 'image' ? item.entry : undefined
    return item
  }
  const { data: project, roots } = await readProject(path)
  const type = String(project.type ?? '').toLowerCase(), entry = safeAssetPath(project.file)
  if (!['scene', 'web', 'video'].includes(type)) throw new Error(`不支持的项目类型：${type || '未声明'}`)
  const contentRoot = roots[roots.length - 1]
  if (type === 'scene') await validateScene(contentRoot, entry)
  else {
    let file: string | null = null
    if (entry) for (const root of roots) { file = await containedFile(root, entry); if (file) break }
    if (!file || !(await lstat(file)).size) throw new Error('项目入口文件不存在、为空或超出项目目录')
    if (type === 'video' && !videos.has(extname(entry!).toLowerCase())) throw new Error('项目的视频入口格式不支持')
    if (type === 'web' && !['.html', '.htm'].includes(extname(entry!).toLowerCase())) throw new Error('项目的网页入口格式不支持')
  }
  Object.assign(item, { project: true, dependencyPaths: roots.slice(1), name: String(project.title || basename(path)).slice(0, 150), kind: type, entry: type === 'scene' ? 'project.json' : entry, properties: authorProperties(project) })
  const preview = safeAssetPath(project.preview)
  if (preview && await containedFile(path, preview)) item.preview = preview
  return item
}

/** Validate the bundled project just like a local import, without copying or enabling it. */
export async function loadBuiltinWallpapers(resourceRoot: string): Promise<WallpaperItem[]> {
  const item = await describeWallpaper(await realpath(join(resourceRoot, 'shorekeeper-butterfly')))
  if (item.kind !== 'scene' || item.dependencyPaths?.length) throw new Error('内置场景不完整：需要独立的完整场景项目')
  return [{ ...item, id: BUILTIN_BUTTERFLY_ID, builtin: 'shorekeeper-butterfly', addedAt: '2026-10-19T00:00:00.000Z' }]
}

export class WallpaperLibrary {
  readonly root: string
  private readonly file: string
  private state: WallpaperState
  constructor(userData: string, builtins: WallpaperItem[] = []) {
    this.root = join(userData, 'wallpapers')
    this.file = join(userData, 'wallpapers.json')
    let raw: Partial<WallpaperState> = {}
    try { raw = JSON.parse(readFileSync(this.file, 'utf8')) } catch { /* first run */ }
    const items: WallpaperItem[] = Array.isArray(raw.items) ? raw.items.filter(i => i && i.id !== BUILTIN_BUTTERFLY_ID && !i.builtin && validWallpaperId(i.id) && safeAssetPath(i.entry) && (!i.sourcePath || isAbsolute(i.sourcePath)) && ['image', 'video', 'web', 'scene'].includes(i.kind)).map(i => ({ ...i, preview: safeAssetPath(i.preview) ?? undefined, properties: Array.isArray(i.properties) ? i.properties : [], values: i.values ?? {}, hidden: !!i.hidden, favorite: !!i.favorite })) : []
    // 源文件暂时找不到的（移动硬盘没插、网盘还没同步）照样留在库里：播放时报「无法读取」，用户可以自己删
    // Only trusted resources supplied by the main process can introduce built-in items.
    // Never trust an old saved sourcePath: app bundles can move or update between launches.
    for (const bundled of builtins) {
      const previous = Array.isArray(raw.items) ? raw.items.find(i => i?.id === bundled.id) : undefined
      const values: Record<string, AuthorValue> = {}
      for (const prop of bundled.properties) {
        if (previous?.values && Object.hasOwn(previous.values, prop.key)) {
          try { values[prop.key] = validateProperty(prop, previous.values[prop.key]) } catch { /* stale or invalid author value */ }
        }
      }
      items.push({ ...structuredClone(bundled), favorite: previous?.favorite === true, values, hidden: false })
    }
    this.state = { version: 1, items, appearance: normalizeAppearance(raw.appearance) }
    this.reconcile(this.state)
  }
  get(): WallpaperState { return structuredClone(this.state) }
  private reconcile(s: WallpaperState): void {
    const ids = new Set(s.items.map(i => i.id))
    // 正在用的壁纸没了（被移除）：不自动换成别的，等用户自己选
    if (s.appearance.activeId !== null && !ids.has(s.appearance.activeId)) s.appearance.activeId = null
    if (!ids.has(s.appearance.effects.mascotId ?? '')) s.appearance.effects.mascotId = null
    s.appearance.playback.playlist = s.appearance.playback.playlist.filter(id => ids.has(id))
  }
  private update(fn: (s: WallpaperState) => void): WallpaperState {
    const next = this.get(); fn(next); this.reconcile(next)
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file + '.tmp', JSON.stringify(next, null, 2), 'utf8')
    renameSync(this.file + '.tmp', this.file); this.state = next
    return this.get()
  }
  save(settings: unknown): WallpaperState { return this.update(s => { s.appearance = normalizeAppearance(settings) }) }
  edit(id: string, patch: { name?: string; hidden?: boolean; favorite?: boolean; values?: Record<string, AuthorValue> }): WallpaperState {
    return this.update(s => {
      const item = s.items.find(i => i.id === id); if (!item) throw new Error('壁纸已不存在')
      if (typeof patch.name === 'string' && patch.name.trim()) item.name = patch.name.trim().slice(0, 150)
      if (typeof patch.hidden === 'boolean' && !item.builtin) item.hidden = patch.hidden
      if (typeof patch.favorite === 'boolean') item.favorite = patch.favorite
      if (patch.values) for (const [key, value] of Object.entries(patch.values)) { const prop = item.properties.find(p => p.key === key); if (prop) item.values[key] = validateProperty(prop, value) }
    })
  }
  async remove(id: string, trash: (path: string) => Promise<void>): Promise<WallpaperState> {
    if (!validWallpaperId(id) || !this.state.items.some(i => i.id === id)) throw new Error('壁纸已不存在')
    if (this.state.items.find(i => i.id === id)?.builtin) throw new Error('内置场景不能移除，请关闭背景壁纸或选择其他壁纸')
    const dir = join(this.root, id)
    if (!this.state.items.find(i => i.id === id)?.sourcePath && existsSync(dir)) await trash(dir)
    return this.update(s => { s.items = s.items.filter(i => i.id !== id) })
  }
  async asset(id: string, asset: string): Promise<string | null> {
    const item = this.state.items.find(i => i.id === id)
    if (!validWallpaperId(id) || !item || !safeAssetPath(asset)) return null
    // A standalone image/video grants access to that file only, never its neighbours.
    const single = item.sourcePath && ['image', 'video'].includes(item.kind) && !item.project
    if (single && asset !== item.entry) return null
    const root = item.sourcePath ? (single ? dirname(item.sourcePath) : item.sourcePath) : join(this.root, id)
    for (const directory of [root, ...(item.project ? item.dependencyPaths ?? [] : [])]) {
      const file = await containedFile(directory, asset)
      if (file) return file
    }
    return null
  }
  async project(id: string): Promise<Record<string, unknown> | null> {
    const item = this.state.items.find(i => i.id === id)
    if (!item?.project || !item.sourcePath) return null
    return (await readProject(item.sourcePath)).data
  }
  async import(paths: string[]): Promise<WallpaperImportResult> {
    const errors: string[] = [], candidates = new Set<string>()
    for (const selected of paths) {
      try {
        const info = await lstat(selected)
        if (info.isSymbolicLink()) throw new Error('不导入符号链接，请选择实际文件夹')
        const resolved = resolve(selected), path = await realpath(selected)
        const libraryRoot = await realpath(this.root).catch(() => resolve(this.root))
        if (isInside(resolve(this.root), resolved) || isInside(resolved, resolve(this.root)) || isInside(libraryRoot, path) || isInside(path, libraryRoot)) throw new Error('不能导入壁纸资料库本身或其上层文件夹')
        if (info.isFile() || existsSync(join(path, 'project.json'))) candidates.add(path)
        else if (info.isDirectory()) {
          // Workshop children are projects. Never descend into assets, previews or project internals.
          for (const entry of await readdir(path, { withFileTypes: true })) {
            if (entry.isDirectory() && /^\d+$/.test(entry.name)) candidates.add(join(path, entry.name))
          }
        }
      } catch (e) { errors.push(`${basename(selected)}：${(e as Error).message}`) }
    }
    let imported = 0
    for (const path of [...candidates].slice(0, 300)) {
      try {
        const item = await describeWallpaper(path)
        const existing = this.state.items.find(i => i.sourcePath === path)
        // A successful re-import refreshes metadata in place, keeping favourites and author settings.
        if (existing) Object.assign(item, { builtin: existing.builtin, id: existing.id, addedAt: existing.addedAt, favorite: existing.favorite, hidden: existing.hidden, values: existing.values })
        this.update(s => {
          s.items = s.items.filter(i => i.id !== item.id); s.items.push(item)
        })
        imported++
      } catch (e) {
        if (this.state.items.some(i => i.sourcePath === path)) this.update(s => { s.items = s.items.filter(i => i.sourcePath !== path) })
        errors.push(`${basename(path)}：${(e as Error).message}`)
      }
    }
    if (candidates.size > 300) errors.push('一次最多导入 300 张壁纸，请分批导入')
    if (!candidates.size && !errors.length) errors.push('没有找到壁纸项目。请选择单张图片、视频、含 project.json 的项目，或直属数字文件夹组成的 Workshop 根目录。')
    return { state: this.get(), imported, errors }
  }
  exportPreset(): string {
    const appearance = this.get().appearance
    // Presets carry style only. Library UUIDs are local to this installation.
    appearance.activeId = null; appearance.playback.playlist = []; appearance.effects.mascotId = null
    return JSON.stringify({ format: 'springsense-appearance', version: 1, appearance }, null, 2)
  }
  importPreset(raw: string): WallpaperState {
    if (raw.length > 200_000) throw new Error('预设文件过大')
    const data = JSON.parse(raw)
    if (data.format !== 'springsense-appearance' || data.version !== 1) throw new Error('不是支持的 SpringSense 外观预设')
    const current = this.get().appearance, appearance = normalizeAppearance(data.appearance)
    appearance.activeId = current.activeId; appearance.playback.playlist = current.playback.playlist; appearance.effects.mascotId = current.effects.mascotId
    return this.save(appearance)
  }
}
