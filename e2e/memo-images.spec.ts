// 备忘录里的图片：在标题里粘贴、拖到一行上、「添加图片」选文件（主进程的选文件对话框换成假的），缩略图在这一行下面，重启后还在；
// 点缩略图看大图（Esc、点外面关上），大图里删除和撤销；删掉整条备忘再撤销，图片也回来。图片只存在 userData/memo-images。离线
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { makeTempDir, removeDir } from '../tests/helpers/fixtures'
import { launchApp, nav } from './app'

const env = { SPRINGSENSE_GITHUB_API_BASE: 'http://127.0.0.1:9', SPRINGSENSE_NO_AUTO_REFRESH: '1' }
/** 截图另外放一份的地方（设了才放） */
const SHOTS = process.env.MEMO_SHOTS_DIR

interface Pic {
  b64: string
  name: string
  type: string
}

/** 在页面里画一张 PNG（渐变底 + 一个圆，看得出是哪张），返回 base64 */
async function drawPng(page: Page, w: number, h: number, hue: number): Promise<string> {
  return page.evaluate(
    ([w, h, hue]) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const g = c.getContext('2d')!
      const grad = g.createLinearGradient(0, 0, w, h)
      grad.addColorStop(0, `hsl(${hue} 70% 62%)`)
      grad.addColorStop(1, `hsl(${hue + 50} 65% 38%)`)
      g.fillStyle = grad
      g.fillRect(0, 0, w, h)
      g.fillStyle = 'rgba(255, 255, 255, 0.85)'
      g.beginPath()
      g.arc(w * 0.32, h * 0.38, Math.min(w, h) * 0.16, 0, Math.PI * 2)
      g.fill()
      return c.toDataURL('image/png').split(',')[1]
    },
    [w, h, hue] as const
  )
}

/** 在输入框里「粘贴」（剪贴板里放这些文件和文字）：返回是不是被应用接住了（defaultPrevented = 不粘贴成字） */
function paste(target: Locator, pics: Pic[], text = ''): Promise<boolean> {
  return target.evaluate(
    (el, { pics, text }) => {
      const dt = new DataTransfer()
      for (const p of pics) dt.items.add(new File([Uint8Array.from(atob(p.b64), (c) => c.charCodeAt(0))], p.name, { type: p.type }))
      if (text) dt.setData('text/plain', text)
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      el.dispatchEvent(ev)
      return ev.defaultPrevented
    },
    { pics, text }
  )
}

/** 拖着文件进到这一行（还没松手）；之后 drop() 松手 */
function dragOver(target: Locator, pics: Pic[]): Promise<void> {
  return target.evaluate((el, pics) => {
    const dt = new DataTransfer()
    for (const p of pics) dt.items.add(new File([Uint8Array.from(atob(p.b64), (c) => c.charCodeAt(0))], p.name, { type: p.type }))
    ;(window as unknown as { __dt: DataTransfer }).__dt = dt
    for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }))
  }, pics)
}
function drop(target: Locator): Promise<void> {
  return target.evaluate((el) => {
    const dt = (window as unknown as { __dt: DataTransfer }).__dt
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
}

/** 选文件对话框：返回这些文件（记下应用传的参数） */
async function stubPicker(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      ;(globalThis as unknown as { __pickOpts: unknown }).__pickOpts = args[args.length - 1]
      return { canceled: false, filePaths: paths }
    }) as typeof dialog.showOpenDialog
  }, paths)
}

const memoRow = (page: Page, title: string): Locator => page.getByRole('listitem', { name: title, exact: true })
const thumbs = (row: Locator): Locator => row.getByRole('group', { name: '图片' }).getByRole('button')
/** 每张缩略图加载出来了没有（真的从 hwfile://memo/ 读到了图片） */
const loaded = (row: Locator): Promise<boolean[]> =>
  row
    .getByRole('group', { name: '图片' })
    .locator('img')
    .evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))
const memoFile = (userData: string): { items: { id: string; title: string; images?: string[] }[] } => JSON.parse(readFileSync(join(userData, 'memos.json'), 'utf8'))
const imageFiles = (userData: string, id: string): string[] => {
  const dir = join(userData, 'memo-images', id)
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

test('备忘录的图片：粘贴、拖进来、「添加图片」选文件；缩略图在这一行下面，重启后还在；看大图、删除和撤销；删掉整条再撤销图片也回来', async () => {
  const root = makeTempDir('memo-images-e2e-')
  const userData = join(root, 'userData')
  const { app, page } = await launchApp({ userData, env })
  let id = ''
  try {
    await nav(page, '备忘录').click()
    const newLine = page.getByRole('textbox', { name: '新建备忘' })
    await expect(newLine).toBeFocused()
    await newLine.fill('物理实验的照片')
    await newLine.press('Enter')
    await newLine.fill('周五交报告')
    await newLine.press('Enter')
    const row = memoRow(page, '物理实验的照片')
    await expect(row).toBeVisible()
    const title = row.getByRole('textbox', { name: '标题' })
    const shot: Pic = { b64: await drawPng(page, 640, 400, 200), name: 'image.png', type: 'image/png' }

    // 纯文字、复制文字时顺带的一张图（Excel、Word）：照常粘贴成字，应用不接
    expect(await paste(title, [], '周五前')).toBe(false)
    expect(await paste(title, [shot], '第 3 题 12.5')).toBe(false)
    // 不是图片的文件（PDF 等）：照常粘贴，应用不接
    expect(await paste(title, [{ b64: btoa('%PDF-1.7'), name: '实验报告.pdf', type: 'application/pdf' }])).toBe(false)
    await expect(row.getByRole('group', { name: '图片' })).toHaveCount(0)
    // 在新建的那一行粘贴图片、拖进来：还没有这条，提示先记下
    expect(await paste(newLine, [shot])).toBe(true)
    await expect(page.getByText('先写下这条备忘、按回车，再把图片粘贴到那一行')).toBeVisible()
    await dragOver(newLine, [shot])
    await drop(newLine)
    await expect(page.getByText('先写下这条备忘、按回车，再把图片拖到那一行')).toBeVisible()
    await expect(row.getByRole('group', { name: '图片' })).toHaveCount(0)

    // 粘贴截图：加到这一条，标题不变
    await title.click()
    expect(await paste(title, [shot])).toBe(true)
    await expect(thumbs(row)).toHaveCount(1)
    await expect(title).toHaveValue('物理实验的照片')
    await expect.poll(() => loaded(row)).toEqual([true])
    id = memoFile(userData).items[0].id

    // 拖进来：拖着的时候这一行有标记，松手加上
    const dragged: Pic = { b64: await drawPng(page, 300, 480, 20), name: '草稿纸.png', type: 'image/png' }
    await dragOver(row, [dragged])
    await expect(row).toHaveClass(/dropInto/)
    await drop(row)
    await expect(row).not.toHaveClass(/dropInto/)
    await expect(thumbs(row)).toHaveCount(2)

    // 「添加图片」：主进程的选文件对话框（只能选图片）；HEIC 说为什么不行
    const picked = join(root, '数据表.png')
    writeFileSync(picked, Buffer.from(await drawPng(page, 800, 600, 120), 'base64'))
    const heic = join(root, 'IMG_0001.HEIC')
    writeFileSync(heic, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(16)]))
    await stubPicker(app, [picked, heic])
    await row.hover()
    await row.getByRole('button', { name: '添加图片' }).click()
    await expect(thumbs(row)).toHaveCount(3)
    await expect(page.getByText(/「IMG_0001\.HEIC」是 HEIC 格式（iPhone 的照片），这里显示不了/)).toBeVisible()
    const opts = await app.evaluate(() => (globalThis as unknown as { __pickOpts: { properties: string[]; filters: { extensions: string[] }[] } }).__pickOpts)
    expect(opts.properties).toEqual(['openFile', 'multiSelections'])
    expect(opts.filters[0].extensions).toEqual(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif'])
    await expect.poll(() => loaded(row)).toEqual([true, true, true])

    // ⓘ 弹层里也有「添加图片」
    await stubPicker(app, [picked])
    await row.getByRole('button', { name: '备注和提醒' }).click()
    const details = page.getByRole('dialog', { name: '备注和提醒' })
    await details.getByRole('button', { name: '添加图片' }).click()
    await expect(thumbs(row)).toHaveCount(4)
    await page.keyboard.press('Escape')
    await expect(details).toBeHidden()

    // 只存在这台电脑上：userData/memo-images/<id>/，文件名是随机的，memos.json 里记着
    const names = memoFile(userData).items[0].images!
    expect(names).toHaveLength(4)
    for (const n of names) expect(n).toMatch(/^[0-9a-f]{16}\.png$/)
    expect(imageFiles(userData, id)).toEqual([...names].sort())

    // 截图：浅色、深色
    await page.mouse.move(0, 0)
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/memo-images-light.png' })
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-thumbnails-light.png') })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/memo-images-dark.png' })
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-thumbnails-dark.png') })
    await page.emulateMedia({ colorScheme: 'light' })

    // 看大图：整张图；Esc 关上，点外面关上
    await thumbs(row).nth(1).click()
    const preview = page.getByRole('group', { name: '「物理实验的照片」的图片 2 / 4' })
    await expect(preview).toBeVisible()
    await expect.poll(() => preview.locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(300)
    await page.waitForTimeout(300)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'memo-image-preview.png') })
    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await thumbs(row).nth(1).click()
    await expect(preview).toBeVisible()
    await page.waitForTimeout(300)
    await page.mouse.click(8, 400)
    await expect(preview).toBeHidden()
    // 点大图旁边的空白处（还在弹窗里）：也关上；点图片不关
    await thumbs(row).nth(1).click()
    await expect(preview).toBeVisible()
    await page.waitForTimeout(300)
    const img = (await preview.locator('img').boundingBox())!
    const panel = (await preview.boundingBox())!
    expect(img.x - panel.x).toBeGreaterThan(40)
    await page.mouse.click(img.x + img.width / 2, img.y + img.height / 2)
    await page.waitForTimeout(300)
    await expect(preview).toBeVisible()
    await page.mouse.click(panel.x + 20, img.y + img.height / 2)
    await expect(preview).toBeHidden()

    // 大图里删除这张：不用确认，提示里可以撤销（放回原来的位置）
    await thumbs(row).nth(1).click()
    await preview.getByRole('button', { name: '删除这张图片' }).click()
    await expect(preview).toBeHidden()
    await expect(thumbs(row)).toHaveCount(3)
    await expect.poll(() => memoFile(userData).items[0].images).toEqual([names[0], names[2], names[3]])
    // 文件先留着（这之间可以撤销）
    expect(imageFiles(userData, id)).toHaveLength(4)
    await page.getByRole('status').filter({ hasText: '已删除图片' }).getByRole('button', { name: '撤销' }).click()
    await expect(thumbs(row)).toHaveCount(4)
    await expect.poll(() => memoFile(userData).items[0].images).toEqual(names)
    await expect.poll(() => loaded(row)).toEqual([true, true, true, true])

    // 删掉整条（ⓘ 里删除）再撤销：同一条回到原来的位置，图片都在
    await row.getByRole('button', { name: '备注和提醒' }).click()
    await details.getByRole('button', { name: '删除' }).click()
    await expect(row).toHaveCount(0)
    await expect.poll(() => memoFile(userData).items.map((m) => m.title)).toEqual(['周五交报告'])
    expect(imageFiles(userData, id)).toHaveLength(4)
    await page.getByRole('status').filter({ hasText: '已删除备忘' }).getByRole('button', { name: '撤销' }).click()
    await expect(row).toBeVisible()
    await expect.poll(() => page.getByRole('list', { name: '备忘', exact: true }).getByRole('listitem').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).toEqual([
      '物理实验的照片',
      '周五交报告'
    ])
    await expect(thumbs(row)).toHaveCount(4)
    await expect.poll(() => loaded(row)).toEqual([true, true, true, true])
    expect(memoFile(userData).items[0]).toMatchObject({ id, images: names })
  } finally {
    await app.close()
  }

  // 重启：缩略图还在，照样能看
  const again = await launchApp({ userData, env })
  try {
    await nav(again.page, '备忘录').click()
    const row = memoRow(again.page, '物理实验的照片')
    await expect(thumbs(row)).toHaveCount(4)
    await expect.poll(() => loaded(row)).toEqual([true, true, true, true])
    // 打了勾的：缩略图照样在（和字一样淡）
    await row.getByRole('checkbox', { name: '完成' }).click()
    await again.page.getByRole('dialog').getByRole('button', { name: '不排序' }).click()
    await expect(row.getByRole('checkbox', { name: '完成' })).toHaveAttribute('aria-checked', 'true')
    await expect(thumbs(row)).toHaveCount(4)
    expect(await row.getByRole('group', { name: '图片' }).locator('img').first().evaluate((i) => getComputedStyle(i).opacity)).toBe('0.5')
    expect(imageFiles(userData, id)).toHaveLength(4)
  } finally {
    await again.app.close()
    removeDir(root)
  }
})
