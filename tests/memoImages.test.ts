// 备忘录的图片（memoImages.ts + memos.ts）：存在 userData/memo-images、按内容认类型、大小和张数的上限、删掉和撤销、
// hwfile://memo/ 只给列着的图片（走不出去）、启动时的清理、memos.json 里不认识的字段；「完成的自动排到最下面」的偏好
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MEMO_IMAGE_MAX_BYTES, MEMO_IMAGES_MAX, sortMemos } from '@shared/memos'
import type { Memo } from '@shared/types'
import { createMemosApi } from '../src/main/api/memos'
import { sniffImage } from '../src/main/core/memoImages'
import { cleanupMemoImages, MEMO_UNDO_HOLD_MS, serveMemoImage } from '../src/main/core/memos'
import { makeTempDir, removeDir, testContext, type TestContext } from './helpers/fixtures'

const T0 = Date.parse('2026-10-31T09:00:00Z')

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex')
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 ')])
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(8)])
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const PDF = Buffer.from('%PDF-1.7\n')
/** 渲染进程交过来的样子 */
const bytes = (b: Buffer): Uint8Array => new Uint8Array(b)

let root: string
let ctx: TestContext
let clock: number

const userData = (): string => join(root, 'userData')
const imagesDir = (id: string): string => join(userData(), 'memo-images', id)
const files = (id: string): string[] => (existsSync(imagesDir(id)) ? readdirSync(imagesDir(id)).sort() : [])
const memoFile = (): { items: Record<string, unknown>[] } & Record<string, unknown> => JSON.parse(readFileSync(join(userData(), 'memos.json'), 'utf8'))
const restart = (): TestContext => testContext(root, { now: () => new Date(clock) })
const get = async (url: string): Promise<{ status: number; type: string | null; body: Buffer }> => {
  const r = serveMemoImage(ctx, url)
  return { status: r.status, type: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) }
}

beforeEach(() => {
  root = makeTempDir('memo-images-')
  clock = T0
  ctx = restart()
})

afterEach(() => {
  vi.useRealTimers()
  removeDir(root)
})

describe('认图片的类型', () => {
  it('按文件开头的字节认：PNG / JPG / GIF / WebP；iPhone 的 HEIC 单独认出来；SVG、PDF、文字、太短的都不是', () => {
    expect(sniffImage(PNG)).toBe('png')
    expect(sniffImage(JPG)).toBe('jpg')
    expect(sniffImage(GIF)).toBe('gif')
    expect(sniffImage(Buffer.from('GIF87a', 'latin1'))).toBe('gif')
    expect(sniffImage(WEBP)).toBe('webp')
    expect(sniffImage(HEIC)).toBe('heic')
    expect(sniffImage(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmif1')]))).toBe('heic')
    // AVIF 也是 ftyp 开头，但不是 HEIC
    expect(sniffImage(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypavif')]))).toBeNull()
    for (const b of [SVG, PDF, Buffer.from('hello'), Buffer.from([0x89, 0x50]), Buffer.alloc(0)]) expect(sniffImage(b)).toBeNull()
  })
})

describe('备忘录的图片', () => {
  it('粘贴、拖进来的：存在 userData/memo-images/<id>/，文件名是随机的、扩展名按内容（不用拿来的名字）；列表、memos.json 里有，重启后还在', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '实验数据', content: '', remindAt: null })
    const before = ctx.events.length
    clock += 60e3
    const a = await api.addImage(m.id, '../../截图.svg', bytes(PNG))
    const b = await api.addImage(m.id, 'photo', bytes(JPG))
    await api.addImage(m.id, 'x.gif', bytes(GIF))
    const d = await api.addImage(m.id, 'y.webp', bytes(WEBP))
    expect(a.images).toHaveLength(1)
    expect(a.images![0]).toMatch(/^[0-9a-f]{16}\.png$/)
    expect(b.images![1]).toMatch(/\.jpg$/)
    expect(d.images!.map((n) => n.split('.')[1])).toEqual(['png', 'jpg', 'gif', 'webp'])
    expect(d.updatedAt).toBe(new Date(clock).toISOString())
    expect(ctx.events.length - before).toBe(4)
    // 文件都在这条的文件夹里，内容原样
    expect(files(m.id)).toEqual([...d.images!].sort())
    expect(readFileSync(join(imagesDir(m.id), d.images![0]))).toEqual(PNG)
    // 外面没有多出别的文件（没有按拿来的名字写到上面去）
    expect(readdirSync(join(userData(), 'memo-images'))).toEqual([m.id])
    expect(memoFile().items[0].images).toEqual(d.images)
    expect((await api.list())[0].images).toEqual(d.images)
    ctx = restart()
    expect((await createMemosApi(ctx).list())[0].images).toEqual(d.images)
    // 界面能显示
    const shown = await get(`hwfile://memo/${m.id}/${d.images![1]}`)
    expect(shown).toMatchObject({ status: 200, type: 'image/jpeg' })
    expect(shown.body).toEqual(JPG)
    expect((await get(`hwfile://memo/${m.id}/${d.images![3]}`)).type).toBe('image/webp')
  })

  it('不收的说清楚原因：HEIC（iPhone 照片）、不是图片的（SVG、PDF）、空的、超过 20MB 的、满了 20 张的；备忘不变，也不留文件', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '照片', content: '', remindAt: null })
    await expect(api.addImage(m.id, 'IMG_0001.HEIC', bytes(HEIC))).rejects.toThrow(
      '「IMG_0001.HEIC」是 HEIC 格式（iPhone 的照片），这里显示不了。请先在「照片」或「预览」里导出成 JPEG 再加'
    )
    await expect(api.addImage(m.id, 'logo.svg', bytes(SVG))).rejects.toThrow('「logo.svg」不是 PNG、JPG、GIF 或 WebP 图片，没有加上')
    await expect(api.addImage(m.id, 'a.pdf', bytes(PDF))).rejects.toThrow('不是 PNG、JPG、GIF 或 WebP 图片')
    // 截图（浏览器叫它 image.png）没有自己的名字
    await expect(api.addImage(m.id, 'image.png', new Uint8Array(0))).rejects.toThrow('这张图片是空的，没有加上')
    const big = Buffer.alloc(MEMO_IMAGE_MAX_BYTES + 1)
    PNG.copy(big)
    await expect(api.addImage(m.id, '大.png', bytes(big))).rejects.toThrow('「大.png」有 20.1 MB，一张图片最多 20 MB，没有加上')
    await expect(api.addImage(m.id, 'a.png', 'not bytes' as unknown as Uint8Array)).rejects.toThrow('图片的内容不对')
    await expect(api.addImage('gone', 'a.png', bytes(PNG))).rejects.toThrow('找不到这条备忘')
    expect(files(m.id)).toEqual([])
    expect(memoFile().items[0]).not.toHaveProperty('images')

    // 刚好 20MB 的可以；满了 20 张就不收了
    const max = Buffer.alloc(MEMO_IMAGE_MAX_BYTES)
    PNG.copy(max)
    await api.addImage(m.id, 'max.png', bytes(max))
    for (let i = 1; i < MEMO_IMAGES_MAX; i++) await api.addImage(m.id, `${i}.png`, bytes(PNG))
    await expect(api.addImage(m.id, 'more.png', bytes(PNG))).rejects.toThrow('一条备忘最多 20 张图片，有 1 张没有加上')
    expect(files(m.id)).toHaveLength(MEMO_IMAGES_MAX)
  })

  it('id 不能当文件夹名的（手动改过 memos.json）不能加图片，也不会拿它拼路径', async () => {
    mkdirSync(userData(), { recursive: true })
    const at = new Date(T0).toISOString()
    writeFileSync(
      join(userData(), 'memos.json'),
      JSON.stringify({ version: 1, items: [{ id: '../../evil', title: '坏的', content: '', done: false, createdAt: at, updatedAt: at, remindAt: null }] })
    )
    ctx = restart()
    const api = createMemosApi(ctx)
    await expect(api.addImage('../../evil', 'a.png', bytes(PNG))).rejects.toThrow('这条备忘加不了图片')
    await expect(api.pickImages('../../evil')).rejects.toThrow('这条备忘加不了图片')
    expect(existsSync(join(root, 'evil'))).toBe(false)
    expect(existsSync(join(userData(), 'memo-images'))).toBe(false)
  })

  it('「添加图片」：对话框只能选图片（带 HEIC，选了说为什么不行）；选好的一起加，不收的各说一句；太大的不读；取消返回 null', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '照片', content: '', remindAt: null })
    const dir = join(root, 'pick')
    mkdirSync(dir)
    const put = (name: string, data: Buffer): string => {
      writeFileSync(join(dir, name), data)
      return join(dir, name)
    }
    const big = Buffer.alloc(MEMO_IMAGE_MAX_BYTES + 200 * 1024)
    PNG.copy(big)
    const picks = [put('图一.png', PNG), put('IMG_0002.HEIC', HEIC), put('大图.png', big), join(dir, '不在了.png'), put('图二.jpeg', JPG)]
    const pickFiles = vi.fn(async () => picks)
    ctx.shell.pickFiles = pickFiles
    const r = await api.pickImages(m.id)
    expect(pickFiles).toHaveBeenCalledWith({
      title: '选择要加到备忘里的图片',
      filterName: '图片',
      extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif']
    })
    expect(r!.memo.images!.map((n) => n.split('.')[1])).toEqual(['png', 'jpg'])
    expect(r!.rejected).toEqual([
      '「IMG_0002.HEIC」是 HEIC 格式（iPhone 的照片），这里显示不了。请先在「照片」或「预览」里导出成 JPEG 再加',
      '「大图.png」有 20.2 MB，一张图片最多 20 MB，没有加上',
      '「不在了.png」读不出来，没有加上'
    ])
    expect(memoFile().items[0].images).toEqual(r!.memo.images)
    expect(files(m.id)).toHaveLength(2)

    // 快满了：加到 20 张为止，剩下的说一句
    for (let i = 2; i < MEMO_IMAGES_MAX - 1; i++) await api.addImage(m.id, `${i}.png`, bytes(PNG))
    ctx.shell.pickFiles = async () => [picks[0], picks[4], picks[0]]
    const full = await api.pickImages(m.id)
    expect(full!.memo.images).toHaveLength(MEMO_IMAGES_MAX)
    expect(full!.rejected).toEqual(['一条备忘最多 20 张图片，有 2 张没有加上'])
    // 一张都没加上：备忘不变
    ctx.shell.pickFiles = async () => [picks[1]]
    const none = await api.pickImages(m.id)
    expect(none!.memo.updatedAt).toBe(full!.memo.updatedAt)
    expect(none!.rejected).toEqual(['一条备忘最多 20 张图片，有 1 张没有加上'])
    // 取消
    ctx.shell.pickFiles = async () => []
    expect(await api.pickImages(m.id)).toBeNull()
    await expect(api.pickImages('gone')).rejects.toThrow('找不到这条备忘')
  })

  it('「添加图片」选了好几张：一张一张地读、存好就记进去；读的时候这条被删掉了，已经加上的跟着这条（撤销时回来），后面的不读也不留文件', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '一组照片', content: '', remindAt: null })
    const dir = join(root, 'pick')
    mkdirSync(dir)
    const picks = ['1.png', '2.jpg', '3.gif'].map((name, i) => {
      writeFileSync(join(dir, name), [PNG, JPG, GIF][i])
      return join(dir, name)
    })
    ctx.shell.pickFiles = async () => picks
    // 加好第一张（记进 memos.json、通知界面）之后，用户在别处删掉了这条
    const emit = ctx.emit
    let deleting: Promise<void> | undefined
    ctx.emit = (e) => {
      emit(e)
      if (!deleting && e.type === 'memos-changed' && memoFile().items[0]?.images) deleting = api.delete(m.id)
    }
    await expect(api.pickImages(m.id)).rejects.toThrow('找不到这条备忘')
    await deleting
    expect(memoFile().items).toEqual([])
    expect(files(m.id)).toHaveLength(1)
    expect(files(m.id)[0]).toMatch(/\.png$/)
    ctx.emit = emit
    expect((await api.restore(m.id, {})).images).toEqual(files(m.id))
  })

  it('删掉一张：马上不列着、不显示，文件留一会儿，这之间可以撤销（放回原来的位置）；过了就真的删掉，撤销说找不回来', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '三张图', content: '', remindAt: null })
    for (const b of [PNG, JPG, GIF]) await api.addImage(m.id, 'x', bytes(b))
    const [p, j, g] = memoFile().items[0].images as string[]
    const after = await api.deleteImage(m.id, j)
    expect(after.images).toEqual([p, g])
    expect(memoFile().items[0].images).toEqual([p, g])
    expect((await get(`hwfile://memo/${m.id}/${j}`)).status).toBe(404)
    expect(files(m.id)).toContain(j)
    // 已经删掉了也算成功
    expect((await api.deleteImage(m.id, j)).images).toEqual([p, g])
    expect((await api.restoreImage(m.id, j)).images).toEqual([p, j, g])
    expect((await get(`hwfile://memo/${m.id}/${j}`)).status).toBe(200)
    // 已经放回去了（重复点撤销）
    expect((await api.restoreImage(m.id, j)).images).toEqual([p, j, g])

    // 删光了：images 这一项也去掉（0.2.15 看到的和原来一样）
    await api.deleteImage(m.id, p)
    await api.deleteImage(m.id, j)
    await api.deleteImage(m.id, g)
    expect(memoFile().items[0]).not.toHaveProperty('images')
    vi.advanceTimersByTime(MEMO_UNDO_HOLD_MS)
    expect(files(m.id)).toEqual([])
    await expect(api.restoreImage(m.id, p)).rejects.toThrow('删掉太久了，这张图片找不回来了')
  })

  it('删掉备忘：图片先留着；撤销放回同一条（同一个 id、原来的位置、图片和作业都在，带上正在写的字）；过了一会儿图片才删掉，撤销说找不回来', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let api = createMemosApi(ctx)
    const a = await api.create({ title: '第一条', content: '', remindAt: null })
    clock += 1000
    const b = await api.create({ title: '第二条', content: '备注', remindAt: '2026-11-01T09:00:00.000Z' })
    clock += 1000
    const c = await api.create({ title: '第三条', content: '', remindAt: null })
    await api.addImage(b.id, 'x', bytes(PNG))
    await api.update(b.id, { done: true })
    const saved = memoFile().items[1]
    // 重启后（memos.json 好好地读出来了，启动时的清理会做事）再删
    ctx = restart()
    api = createMemosApi(ctx)
    await api.list()
    await api.delete(b.id)
    expect(memoFile().items.map((m) => m.id)).toEqual([a.id, c.id])
    expect((await get(`hwfile://memo/${b.id}/${(saved.images as string[])[0]}`)).status).toBe(404)
    expect(files(b.id)).toHaveLength(1)
    // 清理（下面单独测）也不动还能撤销的；能清理的照样清理
    mkdirSync(imagesDir('orphan'))
    cleanupMemoImages(ctx)
    expect(files(b.id)).toHaveLength(1)
    expect(existsSync(imagesDir('orphan'))).toBe(false)

    clock += 1000
    const back = await api.restore(b.id, { title: '第二条（改了）', content: '备注' })
    expect(back).toMatchObject({ id: b.id, title: '第二条（改了）', content: '备注', done: true, remindAt: '2026-11-01T09:00:00.000Z', images: saved.images })
    expect(back.doneAt).toBe(saved.doneAt)
    expect(back.updatedAt).toBe(new Date(clock).toISOString())
    expect(memoFile().items.map((m) => m.id)).toEqual([a.id, b.id, c.id])
    expect((await get(`hwfile://memo/${b.id}/${(saved.images as string[])[0]}`)).status).toBe(200)
    // 重复点：还是那一条；标题空着的不用
    expect((await api.restore(b.id, { title: '' })).title).toBe('第二条（改了）')
    vi.advanceTimersByTime(MEMO_UNDO_HOLD_MS)
    expect(files(b.id)).toHaveLength(1)

    // 删掉又没撤销：过了一会儿图片删掉
    await api.delete(b.id)
    await api.delete(b.id)
    vi.advanceTimersByTime(MEMO_UNDO_HOLD_MS - 1)
    expect(files(b.id)).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(existsSync(imagesDir(b.id))).toBe(false)
    await expect(api.restore(b.id, {})).rejects.toThrow('删掉太久了，这条备忘找不回来了')
    await expect(api.restore(c.id, { title: 42 as unknown as string })).resolves.toMatchObject({ id: c.id, title: '第三条' })
  })

  it('撤销时提醒过没有照旧：提醒过了的不会再提醒（remindedFor 还在）', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '提醒过的', content: '', remindAt: '2026-10-31T08:00:00.000Z' })
    const { markMemosReminded } = await import('../src/main/core/memos')
    markMemosReminded(ctx, [memoFile().items[0] as unknown as Memo])
    await api.delete(m.id)
    const back = await api.restore(m.id, {})
    expect(back.remindedFor).toBe('2026-10-31T08:00:00.000Z')
    expect(back.remindAt).toBe('2026-10-31T08:00:00.000Z')
  })
})

describe('hwfile://memo/：只给还在的备忘列着的图片', () => {
  it('走不出 memo-images：.. 、编码过的斜杠、绝对路径、别的备忘的图片名、没列着的、不是这里起的名字一律不给', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '图', content: '', remindAt: null })
    const other = await api.create({ title: '别的', content: '', remindAt: null })
    const [name] = (await api.addImage(m.id, 'x', bytes(PNG))).images!
    // 外面有几个不该被读到的文件
    writeFileSync(join(userData(), 'secret.png'), PNG)
    writeFileSync(join(imagesDir(m.id), 'notes.txt'), 'secret')
    writeFileSync(join(imagesDir(m.id), 'aaaaaaaaaaaaaaaa.png'), PNG)
    expect((await get(`hwfile://memo/${m.id}/${name}`)).status).toBe(200)
    for (const url of [
      'hwfile://memo/',
      `hwfile://memo/${m.id}`,
      `hwfile://memo/${m.id}/${name}/x`,
      `hwfile://memo/..%2F..%2Fsecret.png`,
      'hwfile://memo/%E0%A4%A/x.png',
      'hwfile://repo/x/y.png'
    ])
      expect((await get(url)).status).toBe(400)
    for (const url of [
      `hwfile://memo/${m.id}/..%2F..%2Fsecret.png`,
      `hwfile://memo/..%2F/${name}`,
      `hwfile://memo/${m.id}/..`,
      `hwfile://memo/${m.id}/%2E%2E%2Fsecret.png`,
      `hwfile://memo/${m.id}/notes.txt`,
      // 在文件夹里、名字也对，但这条备忘没列着
      `hwfile://memo/${m.id}/aaaaaaaaaaaaaaaa.png`,
      // 别的备忘没有这张
      `hwfile://memo/${other.id}/${name}`,
      'hwfile://memo/gone/0123456789abcdef.png'
    ])
      expect((await get(url)).status).toBe(404)
  })

  it('图片文件、备忘的文件夹被换成了符号链接（指到外面）：不跟着走', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '图', content: '', remindAt: null })
    const n = await api.create({ title: '另一条', content: '', remindAt: null })
    const [name] = (await api.addImage(m.id, 'x', bytes(PNG))).images!
    const [name2] = (await api.addImage(n.id, 'x', bytes(PNG))).images!
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.png'), 'secret')
    // m 的图片换成指到外面的链接
    removeDir(join(imagesDir(m.id), name))
    symlinkSync(join(outside, 'secret.png'), join(imagesDir(m.id), name))
    expect((await get(`hwfile://memo/${m.id}/${name}`)).status).toBe(404)
    // n 的整个文件夹换成指到外面的链接
    writeFileSync(join(outside, name2), 'secret')
    removeDir(imagesDir(n.id))
    symlinkSync(outside, imagesDir(n.id))
    expect((await get(`hwfile://memo/${n.id}/${name2}`)).status).toBe(404)
  })
})

describe('启动时清理没人用的图片', () => {
  /** 0.2.15–0.2.19 删备忘时不删图片：直接从 memos.json 里拿掉这条 */
  const oldVersionDeletes = (id: string): void => {
    const file = memoFile()
    writeFileSync(join(userData(), 'memos.json'), JSON.stringify({ ...file, items: file.items.filter((m) => m.id !== id) }))
  }

  it('删掉了的备忘（旧版本删的）的文件夹、还在的备忘没列着的图片（写到一半的）删掉；不是这里起的名字不碰', async () => {
    let api = createMemosApi(ctx)
    const keep = await api.create({ title: '留着', content: '', remindAt: null })
    const gone = await api.create({ title: '旧版本删了', content: '', remindAt: null })
    const [kept] = (await api.addImage(keep.id, 'x', bytes(PNG))).images!
    await api.addImage(gone.id, 'x', bytes(PNG))
    writeFileSync(join(imagesDir(keep.id), '0000000000000000.png'), PNG)
    writeFileSync(join(imagesDir(keep.id), '.DS_Store'), '')
    mkdirSync(join(userData(), 'memo-images', 'not a memo id!'))
    writeFileSync(join(userData(), 'memo-images', '.DS_Store'), '')
    oldVersionDeletes(gone.id)

    ctx = restart()
    api = createMemosApi(ctx)
    await api.list()
    cleanupMemoImages(ctx)
    expect(existsSync(imagesDir(gone.id))).toBe(false)
    expect(files(keep.id)).toEqual(['.DS_Store', kept].sort())
    expect(readdirSync(join(userData(), 'memo-images')).sort()).toEqual(['.DS_Store', keep.id, 'not a memo id!'].sort())
    expect((await get(`hwfile://memo/${keep.id}/${kept}`)).status).toBe(200)
  })

  it('memos.json 不在、坏了（另存成 .bak，图片可能是那些备忘的）、一时读不出来时都不删', async () => {
    const api = createMemosApi(ctx)
    const m = await api.create({ title: '图', content: '', remindAt: null })
    await api.addImage(m.id, 'x', bytes(PNG))
    const json = readFileSync(join(userData(), 'memos.json'))

    // 坏了
    writeFileSync(join(userData(), 'memos.json'), '{ 坏了')
    ctx = restart()
    cleanupMemoImages(ctx)
    expect(files(m.id)).toHaveLength(1)
    expect(existsSync(join(userData(), 'memos.json.bak'))).toBe(true)

    // 不在
    removeDir(join(userData(), 'memos.json'))
    ctx = restart()
    cleanupMemoImages(ctx)
    expect(files(m.id)).toHaveLength(1)

    // 一时读不出来（这里用一个同名的文件夹让读取失败）
    mkdirSync(join(userData(), 'memos.json'))
    ctx = restart()
    expect(() => cleanupMemoImages(ctx)).not.toThrow()
    expect(files(m.id)).toHaveLength(1)

    // 好了：照常
    removeDir(join(userData(), 'memos.json'))
    writeFileSync(join(userData(), 'memos.json'), json)
    ctx = restart()
    cleanupMemoImages(ctx)
    expect(files(m.id)).toHaveLength(1)
  })

  it('坏了另存成 .bak 以后又存了新的 memos.json：以后的启动也不删 .bak 里列着的图片（把 .bak 改回来时还在），别的照常清理；.bak 读不出来时不清理', async () => {
    let api = createMemosApi(ctx)
    const m = await api.create({ title: '坏掉之前记的', content: '', remindAt: null })
    const [name] = (await api.addImage(m.id, 'x', bytes(PNG))).images!
    // 写到一半的（.bak 里也没有）
    writeFileSync(join(imagesDir(m.id), '0000000000000000.png'), PNG)
    const json = readFileSync(join(userData(), 'memos.json'), 'utf8')
    // 同步软件冲突等：memos.json 只剩前面一截
    writeFileSync(join(userData(), 'memos.json'), json.slice(0, -3))
    ctx = restart()
    api = createMemosApi(ctx)
    expect(await api.list()).toEqual([])
    cleanupMemoImages(ctx)
    // 这次启动里又记了一条：存了新的 memos.json
    await api.create({ title: '坏了以后记的', content: '', remindAt: null })
    mkdirSync(imagesDir('orphan'))

    // 下次启动：新的 memos.json 好好地读出来了
    ctx = restart()
    await createMemosApi(ctx).list()
    cleanupMemoImages(ctx)
    expect(files(m.id)).toEqual([name])
    expect(existsSync(imagesDir('orphan'))).toBe(false)
    // 再下次也一样
    ctx = restart()
    await createMemosApi(ctx).list()
    cleanupMemoImages(ctx)
    expect(files(m.id)).toEqual([name])

    // .bak 读不出来（这里用一个同名的文件夹）：这次不清理
    mkdirSync(join(userData(), 'memos.json.1.bak'))
    mkdirSync(imagesDir('orphan'))
    ctx = restart()
    await createMemosApi(ctx).list()
    cleanupMemoImages(ctx)
    expect(existsSync(imagesDir('orphan'))).toBe(true)

    // 把 .bak 改回 memos.json 找回来：图片照样显示
    writeFileSync(join(userData(), 'memos.json'), json)
    ctx = restart()
    expect((await createMemosApi(ctx).list()).map((x) => x.images)).toEqual([[name]])
    expect((await get(`hwfile://memo/${m.id}/${name}`)).status).toBe(200)
  })
})

describe('memos.json：新加的字段和以后的版本', () => {
  it('打勾记下 doneAt（取消勾去掉），已完成的按它排（最近完成的在前，旧版本打的勾按 updatedAt）；没完成的不留 doneAt', async () => {
    const api = createMemosApi(ctx)
    const a = await api.create({ title: 'a', content: '', remindAt: null })
    const b = await api.create({ title: 'b', content: '', remindAt: null })
    clock += 60e3
    expect((await api.update(a.id, { done: true })).doneAt).toBe(new Date(clock).toISOString())
    clock += 60e3
    await api.update(b.id, { done: true })
    // 之后改 a 的备注：不算重新完成，顺序不变
    clock += 60e3
    await api.update(a.id, { content: '后来写的备注' })
    expect((await api.list()).map((m) => m.title)).toEqual(['b', 'a'])
    const undone = await api.update(a.id, { done: false })
    expect(undone).not.toHaveProperty('doneAt')
    expect(memoFile().items[0]).not.toHaveProperty('doneAt')
    // 旧版本打的勾没有 doneAt：按 updatedAt
    const old = { id: 'o', title: 'o', content: '', done: true, createdAt: '', updatedAt: '2026-10-31T09:30:00.000Z', remindAt: null }
    const recent = { ...old, id: 'r', doneAt: '2026-10-31T09:20:00.000Z', updatedAt: '2026-10-31T09:40:00.000Z' }
    expect(sortMemos([recent, old]).map((m) => m.id)).toEqual(['o', 'r'])
  })

  it('读进来时：图片只认这里起的名字（别的、重复的去掉），没完成的去掉 doneAt；不认识的字段（顶层的、每条上的）原样写回去', async () => {
    mkdirSync(userData(), { recursive: true })
    const at = new Date(T0).toISOString()
    const base = { content: '', createdAt: at, updatedAt: at, remindAt: null }
    writeFileSync(
      join(userData(), 'memos.json'),
      JSON.stringify({
        version: 1,
        future: { x: 1 },
        migrated: [],
        items: [
          { ...base, id: 'a', title: 'a', done: false, doneAt: at, images: ['0123456789abcdef.png', '../x.png', 'a/b.png', 42, '0123456789abcdef.png', 'x.svg'], later: [1, 2] },
          { ...base, id: 'b', title: 'b', done: true, doneAt: at, images: 'nope' }
        ]
      })
    )
    ctx = restart()
    const api = createMemosApi(ctx)
    const [a, b] = await api.list()
    expect(a.images).toEqual(['0123456789abcdef.png'])
    expect(a).not.toHaveProperty('doneAt')
    expect(b).not.toHaveProperty('images')
    expect(b.doneAt).toBe(at)
    await api.update('a', { title: 'a 改了' })
    const file = memoFile()
    expect(file.future).toEqual({ x: 1 })
    expect(file.items[0]).toMatchObject({ title: 'a 改了', images: ['0123456789abcdef.png'], later: [1, 2] })
  })
})

describe('完成的自动排到最下面（偏好）', () => {
  it('没选过是 null；选了存在 config.json（重启后还在，别的设置不动）；只收 true / false', async () => {
    const api = createMemosApi(ctx)
    expect(await api.prefs()).toEqual({ autoSort: null })
    ctx.config.update((c) => {
      ;(c as unknown as Record<string, unknown>).fromLaterVersion = 'keep me'
    })
    expect(await api.setAutoSort(true)).toEqual({ autoSort: true })
    const config = JSON.parse(readFileSync(join(userData(), 'config.json'), 'utf8'))
    expect(config.memoAutoSort).toBe(true)
    expect(config.fromLaterVersion).toBe('keep me')
    ctx = restart()
    expect(await createMemosApi(ctx).prefs()).toEqual({ autoSort: true })
    expect(await createMemosApi(ctx).setAutoSort(false)).toEqual({ autoSort: false })
    await expect(createMemosApi(ctx).setAutoSort('yes' as unknown as boolean)).rejects.toThrow('设置的格式不对')
    // 不在备忘录的文件里
    expect(existsSync(join(userData(), 'memos.json'))).toBe(false)
  })
})
