import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron as electron, test } from '@playwright/test'

// 把 design/project/*.dc.html 渲染成 PNG（design/renders/），用来和应用截图对照。
// 运行：npx playwright test -c design/tools/dc-render
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

const PROJECT = join(__dirname, '..', '..', 'project')
const OUT = join(__dirname, '..', '..', 'renders')
// 画板引用 ./support.js：复制到临时目录，配上本地的极简渲染器
const BOARDS = mkdtempSync(join(tmpdir(), 'dc-boards-'))
for (const f of readdirSync(PROJECT)) copyFileSync(join(PROJECT, f), join(BOARDS, f))
copyFileSync(join(__dirname, 'support.js'), join(BOARDS, 'support.js'))
mkdirSync(OUT, { recursive: true })

test('render design boards', async () => {
  test.setTimeout(600_000)
  const canvas = JSON.parse(readFileSync(join(BOARDS, 'canvas.json'), 'utf8'))
  const app = await electron.launch({ args: [join(__dirname, 'main.js')] })
  const page = await app.firstWindow()
  const failures: string[] = []
  for (const [file, b] of Object.entries<{ w: number; h: number }>(canvas.boards)) {
    await page.setViewportSize({ width: b.w, height: b.h })
    await page.goto(pathToFileURL(join(BOARDS, file)).toString())
    await page.waitForFunction(() => document.body.dataset.rendered !== undefined)
    const state = await page.evaluate(() => document.body.dataset.rendered)
    if (state !== '1') failures.push(`${file}: ${state}`)
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(OUT, file.replace('.dc.html', '.png')), fullPage: true })
  }
  await app.close()
  console.log('failures:', failures)
})
