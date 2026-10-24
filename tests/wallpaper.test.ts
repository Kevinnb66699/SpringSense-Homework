import { existsSync } from 'node:fs'
import { access, mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { authorProperties, loadBuiltinWallpapers, safeAssetPath, validateProperty, WallpaperLibrary } from '../src/main/core/wallpaper'
import { BUILTIN_BUTTERFLY_ID, defaultAppearance, nextWallpaper, normalizeAppearance, validWallpaperId } from '../src/shared/wallpaper'
import { makeTempDir, removeDir } from './helpers/fixtures'

function scenePackage(): Buffer {
  const magic = Buffer.from('PKGV0001'), name = Buffer.from('scene.json')
  const data = Buffer.from(JSON.stringify({ general: {}, objects: [] }))
  const uint = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  return Buffer.concat([uint(magic.length), magic, uint(1), uint(name.length), name, uint(0), uint(data.length), data])
}

const id = '123e4567-e89b-12d3-a456-426614174000'

let temp: string | undefined
afterEach(() => {
  if (temp) removeDir(temp)
  temp = undefined
})

describe('wallpaper shared settings', () => {
  it('normalizes unsafe and out-of-range appearance values', () => {
    const settings = normalizeAppearance({
      enabled: 'yes',
      activeId: id,
      picture: { zoom: 999, fit: 'invalid', scrim: -1 },
      playback: { fps: 100, playlist: [id, id, 'bad'] },
      typography: { text: '#123456', size: 99 },
      effects: { color: 'red', parallax: 99 }
    })

    expect(settings.enabled).toBe(false)
    expect(settings.activeId).toBe(id)
    expect(settings.picture).toMatchObject({ zoom: 250, fit: 'cover', scrim: 0 })
    expect(settings.playback).toMatchObject({ fps: 60, playlist: [id] })
    expect(settings.typography).toMatchObject({ text: '#123456', size: 22 })
    expect(settings.effects).toMatchObject({ color: '#93a9f5', parallax: 30 })
    expect(defaultAppearance().glass.regions.rail.custom).toBe(false)
  })

  it('validates wallpaper ids, asset paths, properties, and playlist order', () => {
    expect(validWallpaperId(id)).toBe(true)
    expect(validWallpaperId('../wallpaper')).toBe(false)
    expect(safeAssetPath('assets/main.html')).toBe('assets/main.html')
    expect(safeAssetPath('../outside.html')).toBeNull()
    expect(safeAssetPath('./main.html')).toBeNull()
    expect(safeAssetPath('/tmp/main.html')).toBeNull()
    expect(validateProperty({ key: 'volume', label: '音量', type: 'slider', value: 50, min: 0, max: 100 }, 120)).toBe(100)
    expect(validateProperty({ key: 'enabled', label: '启用', type: 'bool', value: false }, true)).toBe(true)
    expect(() => validateProperty({ key: 'enabled', label: '启用', type: 'bool', value: false }, 'true')).toThrow()

    const state = {
      version: 1 as const,
      items: [
        { id, name: 'one', kind: 'image' as const, entry: 'one.png', addedAt: '', hidden: false, favorite: false, properties: [], values: {} },
        { id: '223e4567-e89b-12d3-a456-426614174000', name: 'two', kind: 'image' as const, entry: 'two.png', addedAt: '', hidden: false, favorite: false, properties: [], values: {} }
      ],
      appearance: { ...defaultAppearance(), activeId: id, playback: { ...defaultAppearance().playback, order: 'sequential' as const } }
    }
    expect(nextWallpaper(state)).toBe('223e4567-e89b-12d3-a456-426614174000')
  })

  it('parses Wallpaper Engine author properties in display order', () => {
    const properties = authorProperties({
      general: {
        properties: {
          later: { type: 'slider', order: 2, text: { 'en-us': 'Later' }, value: 10, min: 0, max: 100 },
          first: { type: 'bool', order: 1, text: '<b>First</b>', value: true },
          ignored: { type: 'unsupported', value: 'x' }
        }
      }
    })
    expect(properties.map(property => property.key)).toEqual(['first', 'later'])
    expect(properties[0]).toMatchObject({ label: 'First', type: 'bool', value: true })
  })
})

describe('WallpaperLibrary', () => {
  it('keeps wallpapers whose file is missing at launch, and never switches to another one by itself', async () => {
    temp = makeTempDir('wallpaper-missing-')
    const first = join(temp, 'first.png'), second = join(temp, 'second.png')
    await writeFile(first, 'png'); await writeFile(second, 'png')
    let library = new WallpaperLibrary(temp)
    const [a, b] = (await library.import([first, second])).state.items
    library.save({ ...library.get().appearance, enabled: true, activeId: a.id })
    // 移动硬盘没插：文件暂时不在，库里照样留着、照样选中
    await rename(first, join(temp, 'away.png'))
    library = new WallpaperLibrary(temp)
    expect(library.get().items.map(i => i.id)).toEqual([a.id, b.id])
    expect(library.get().appearance.activeId).toBe(a.id)
    expect(await library.asset(a.id, a.entry)).toBeNull()
    // 移除正在用的那张：不自动换成别的
    await library.remove(a.id, async () => {})
    expect(library.get().appearance).toMatchObject({ enabled: true, activeId: null })
  })

  it('new installs get the intended defaults: readable glass and a lighter content panel', () => {
    const fresh = normalizeAppearance(undefined)
    expect(fresh.glass.global.fidelity).toBe(100)
    expect(fresh.glass.regions.content).toMatchObject({ custom: true, opacity: 18, blur: 0 })
    expect(fresh.glass.regions.rail).toMatchObject({ custom: false, opacity: 55 })
  })

  it('does not select or enable imported wallpapers, including after restart; preserves explicit selections', async () => {
    temp = makeTempDir('wallpaper-default-off-')
    const first = join(temp, 'first.png'), second = join(temp, 'second.png')
    await writeFile(first, 'png'); await writeFile(second, 'png')
    let library = new WallpaperLibrary(temp)
    const result = await library.import([first])
    library = new WallpaperLibrary(temp)
    expect(library.get().appearance).toMatchObject({ enabled: false, activeId: null })
    const chosen = result.state.items[0].id
    library.save({ ...library.get().appearance, enabled: true, activeId: chosen, playback: { ...library.get().appearance.playback, fps: 30 } })
    await library.import([second])
    expect(new WallpaperLibrary(temp).get().appearance).toMatchObject({ enabled: true, activeId: chosen, playback: { fps: 30 } })
  })

  it('imports image files and serves only files inside a wallpaper item', async () => {
    temp = makeTempDir('wallpaper-test-')
    const source = join(temp, 'source.png')
    await writeFile(source, 'png')
    const library = new WallpaperLibrary(temp)
    const result = await library.import([source])

    expect(result.imported).toBe(1)
    expect(result.errors).toEqual([])
    const item = result.state.items[0]
    expect(item).toMatchObject({ kind: 'image', entry: 'source.png', name: 'source' })
    expect(result.state.appearance.activeId).toBeNull()
    expect(result.state.appearance.enabled).toBe(false)
    expect(item.sourcePath).toBe(await realpath(source))
    expect(await library.asset(item.id, item.entry)).toBe(await realpath(source))
    expect(await library.asset(item.id, '../wallpapers.json')).toBeNull()
    await expect(access(library.root)).rejects.toThrow()
    await writeFile(source, 'updated')
    expect(await readFile((await library.asset(item.id, item.entry))!, 'utf8')).toBe('updated')
    expect((await library.import([source])).state.items).toHaveLength(1)
  })

  it('imports a Wallpaper Engine scene and keeps editable parameters', async () => {
    temp = makeTempDir('wallpaper-project-')
    const project = join(temp, 'scene')
    await mkdir(project)
    await writeFile(join(project, 'project.json'), JSON.stringify({
      type: 'scene', title: 'Test Scene', file: 'scene.pkg',
      general: { properties: { speed: { type: 'slider', text: 'Speed', value: 25, min: 0, max: 100 } } }
    }))
    await writeFile(join(project, 'scene.pkg'), scenePackage())
    const library = new WallpaperLibrary(temp)
    const result = await library.import([project])

    expect(result.imported).toBe(1)
    expect(result.errors).toEqual([])
    expect(result.state.items[0]).toMatchObject({ kind: 'scene', name: 'Test Scene', entry: 'project.json' })
    expect(result.state.items[0].properties).toMatchObject([{ key: 'speed', type: 'slider', value: 25 }])
    expect(await library.asset(result.state.items[0].id, 'scene.pkg')).not.toBeNull()
  })

  it('rejects the library itself, its parent, and symlink imports', async () => {
    temp = makeTempDir('wallpaper-boundary-')
    const library = new WallpaperLibrary(temp)
    await mkdir(library.root, { recursive: true })
    await writeFile(join(temp, 'outside.png'), 'png')
    const link = join(temp, 'link')
    await symlink(join(temp, 'outside.png'), link)

    const result = await library.import([library.root, temp, link])
    expect(result.imported).toBe(0)
    expect(result.errors).toHaveLength(3)
    expect(result.errors.join('\n')).toContain('壁纸资料库')
    expect(result.errors.join('\n')).toContain('符号链接')
  })

  it('imports only immediate numeric projects, ignoring shared assets and preview files', async () => {
    temp = makeTempDir('wallpaper-workshop-')
    const workshop = join(temp, 'workshop')
    const project = join(workshop, '123456')
    await mkdir(project, { recursive: true })
    await writeFile(join(project, 'project.json'), JSON.stringify({ type: 'video', title: 'Wallpaper', file: 'wall.mp4', preview: 'preview.jpg' }))
    await writeFile(join(project, 'wall.mp4'), 'video')
    await writeFile(join(project, 'preview.jpg'), 'preview')
    await mkdir(join(workshop, 'assets', 'scenes', 'template'), { recursive: true })
    await writeFile(join(workshop, 'assets', 'scenes', 'template', 'project.json'), JSON.stringify({ type: 'scene', file: 'scene.json' }))
    await writeFile(join(workshop, 'sample.png'), 'sample')
    await mkdir(join(workshop, '9999'))
    await writeFile(join(workshop, '9999', 'preview.jpg'), 'preview only')
    const library = new WallpaperLibrary(join(temp, 'app'))
    const result = await library.import([workshop])
    expect(result.imported).toBe(1)
    expect(result.state.items).toHaveLength(1)
    expect(result.errors).toHaveLength(1)
    const item = result.state.items[0]
    expect(item).toMatchObject({ name: 'Wallpaper', kind: 'video', project: true, sourcePath: await realpath(project) })
    expect(await library.asset(item.id, 'wall.mp4')).toBe(await realpath(join(project, 'wall.mp4')))
    expect(await library.asset(item.id, 'preview.jpg')).not.toBeNull()
    expect((await library.import([project])).state.items).toHaveLength(1)
    const trashed: string[] = []
    await library.remove(item.id, async path => { trashed.push(path) })
    expect(trashed).toEqual([])
    expect(await readFile(join(project, 'wall.mp4'), 'utf8')).toBe('video')
  })

  it('keeps missing, corrupt, and escaping project entries out of the library', async () => {
    temp = makeTempDir('wallpaper-invalid-')
    const workshop = join(temp, 'workshop')
    for (const [id, project] of Object.entries({
      '111': { type: 'scene', file: 'scene.json' },
      '222': { type: 'video', file: '../outside.mp4' },
      '333': { dependency: '444', preset: {} },
      '444': { type: 'web', file: 'index.html' },
      '555': { type: 'scene', file: 'scene.pkg' }
    })) {
      await mkdir(join(workshop, id), { recursive: true })
      await writeFile(join(workshop, id, 'project.json'), JSON.stringify(project))
    }
    await writeFile(join(workshop, '555', 'scene.pkg'), 'corrupt')
    const library = new WallpaperLibrary(join(temp, 'app'))
    const result = await library.import([workshop])
    expect(result.imported).toBe(0)
    expect(result.state.items).toEqual([])
    expect(result.state.appearance.activeId).toBeNull()
    expect(result.errors).toHaveLength(5)
  })

  it('resolves preset dependencies without copying and applies author defaults', async () => {
    temp = makeTempDir('wallpaper-preset-dependency-')
    const base = join(temp, 'workshop', '100'), preset = join(temp, 'workshop', '200')
    await mkdir(base, { recursive: true }); await mkdir(join(preset, 'files'), { recursive: true })
    await writeFile(join(base, 'project.json'), JSON.stringify({ workshopid: '100', type: 'web', file: 'index.html', general: { properties: { speed: { type: 'slider', value: 1 }, image: { type: 'file', value: '' } } } }))
    await writeFile(join(base, 'index.html'), '<html></html>')
    await writeFile(join(preset, 'project.json'), JSON.stringify({ workshopid: '200', title: 'Preset', dependency: '100', preset: { speed: 5, image: 'files/photo.png' } }))
    await writeFile(join(preset, 'files', 'photo.png'), 'photo')
    const library = new WallpaperLibrary(join(temp, 'app'))
    const result = await library.import([preset])
    expect(result.errors).toEqual([])
    const item = result.state.items[0]
    expect(item).toMatchObject({ name: 'Preset', kind: 'web', entry: 'index.html', dependencyPaths: [await realpath(base)] })
    expect(item.properties).toMatchObject([{ key: 'speed', value: 5 }])
    expect(await library.asset(item.id, 'index.html')).toBe(await realpath(join(base, 'index.html')))
    expect(await library.asset(item.id, 'files/photo.png')).toBe(await realpath(join(preset, 'files', 'photo.png')))
    expect(await library.project(item.id)).toMatchObject({ workshopid: '100', type: 'web', file: 'index.html', general: { properties: { image: { value: 'files/photo.png' } } } })
    await expect(access(library.root)).rejects.toThrow()
    await writeFile(join(base, 'project.json'), JSON.stringify({ dependency: '200' }))
    const failed = await library.import([preset])
    expect(failed.imported).toBe(0)
    expect(failed.state.items).toEqual([])
    expect(failed.errors.join()).toContain('循环依赖')
  })

  it('does not serve neighbouring files or symlinks outside a referenced project', async () => {
    temp = makeTempDir('wallpaper-reference-boundary-')
    const source = join(temp, 'image.png'), secret = join(temp, 'secret.txt')
    await writeFile(source, 'image'); await writeFile(secret, 'secret')
    const library = new WallpaperLibrary(join(temp, 'app'))
    const item = (await library.import([source])).state.items[0]
    expect(await library.asset(item.id, 'secret.txt')).toBeNull()
    const project = join(temp, 'project')
    await mkdir(project)
    await writeFile(join(project, 'project.json'), JSON.stringify({ type: 'web', file: 'index.html' }))
    await symlink(secret, join(project, 'index.html'))
    expect((await library.import([project])).imported).toBe(0)
  })

  it('exports style-only presets and preserves local wallpaper selection on import', async () => {
    temp = makeTempDir('wallpaper-preset-')
    const source = join(temp, 'source.jpg')
    await writeFile(source, 'jpg')
    const library = new WallpaperLibrary(temp)
    const imported = await library.import([source])
    const item = imported.state.items[0]
    const changed = library.save({ ...imported.state.appearance, accent: '#112233', activeId: item.id, effects: { ...imported.state.appearance.effects, mascotId: item.id } })
    const preset = library.exportPreset()
    expect(JSON.parse(preset)).toMatchObject({ format: 'springsense-appearance', version: 1, appearance: { activeId: null } })

    const restored = library.importPreset(JSON.stringify({ format: 'springsense-appearance', version: 1, appearance: { ...changed.appearance, accent: '#abcdef', activeId: null } }))
    expect(restored.appearance.accent).toBe('#abcdef')
    expect(restored.appearance.activeId).toBe(item.id)
    expect(restored.appearance.effects.mascotId).toBe(item.id)
  })
})


// 内置场景只在随应用发布时（resources/builtin-wallpapers 存在）才测
const resourceRoot = join(__dirname, '../resources/builtin-wallpapers')
describe.skipIf(!existsSync(resourceRoot))('bundled optional scene', () => {
  it('validates the actual package and exposes it without selecting, enabling or copying it', async () => {
    temp = makeTempDir('builtin-wallpaper-')
    const builtins = await loadBuiltinWallpapers(resourceRoot)
    expect(builtins).toMatchObject([{ id: BUILTIN_BUTTERFLY_ID, builtin: 'shorekeeper-butterfly', kind: 'scene', project: true, preview: 'preview.gif', name: '鸣潮守岸人-听蝶不语' }])
    const library = new WallpaperLibrary(temp, builtins)
    expect(library.get().appearance).toMatchObject({ enabled: false, activeId: null })
    expect(library.get().items).toHaveLength(1)
    expect(await library.asset(BUILTIN_BUTTERFLY_ID, 'scene.pkg')).toBe(await realpath(join(resourceRoot, 'shorekeeper-butterfly/scene.pkg')))
    expect(await library.asset(BUILTIN_BUTTERFLY_ID, '../integrity.json')).toBeNull()
    expect(await library.project(BUILTIN_BUTTERFLY_ID)).toMatchObject({ type: 'Scene', workshopid: '3707759348' })
    await expect(access(library.root)).rejects.toThrow()
    library.edit(BUILTIN_BUTTERFLY_ID, { hidden: true, favorite: true })
    expect(library.get().items[0]).toMatchObject({ hidden: false, favorite: true })
    await expect(library.remove(BUILTIN_BUTTERFLY_ID, async () => { throw Error('must never trash resources') })).rejects.toThrow('内置场景不能移除')
  })
  it('preserves built-in identity and removal protection when its folder is re-imported', async () => {
    temp = makeTempDir('builtin-wallpaper-reimport-')
    const builtins = await loadBuiltinWallpapers(resourceRoot)
    const library = new WallpaperLibrary(temp, builtins)
    library.edit(BUILTIN_BUTTERFLY_ID, { favorite: true })
    const result = await library.import([builtins[0].sourcePath!])
    expect(result.errors).toEqual([])
    expect(library.get().items).toHaveLength(1)
    expect(library.get().items[0]).toMatchObject({ id: BUILTIN_BUTTERFLY_ID, builtin: 'shorekeeper-butterfly', favorite: true })
    await expect(library.remove(BUILTIN_BUTTERFLY_ID, async () => {})).rejects.toThrow('内置场景不能移除')
    expect(new WallpaperLibrary(temp, builtins).get().items[0].builtin).toBe('shorekeeper-butterfly')
  })
  it('rebinds saved paths and preserves selection and valid author preferences after app relocation', async () => {
    temp = makeTempDir('builtin-wallpaper-relocation-')
    const builtins = await loadBuiltinWallpapers(resourceRoot)
    const library = new WallpaperLibrary(temp, builtins)
    library.save({ ...library.get().appearance, enabled: true, activeId: BUILTIN_BUTTERFLY_ID })
    const prop = builtins[0].properties.find(p => p.type === 'color')!
    library.edit(BUILTIN_BUTTERFLY_ID, { favorite: true, values: { [prop.key]: '#123456' } })
    const persisted = JSON.parse(await readFile(join(temp, 'wallpapers.json'), 'utf8'))
    persisted.items[0].sourcePath = '/old/removed/application/scene'
    persisted.items[0].dependencyPaths = ['/not/a/trusted/resource']
    await writeFile(join(temp, 'wallpapers.json'), JSON.stringify(persisted))
    const restored = new WallpaperLibrary(temp, builtins)
    expect(restored.get().appearance).toMatchObject({ enabled: true, activeId: BUILTIN_BUTTERFLY_ID })
    expect(restored.get().items[0]).toMatchObject({ sourcePath: builtins[0].sourcePath, dependencyPaths: [], favorite: true, values: { [prop.key]: '#123456' } })
    expect(await restored.asset(BUILTIN_BUTTERFLY_ID, 'scene.pkg')).not.toBeNull()
    expect(new WallpaperLibrary(temp).get().items).toEqual([])
  })
})
