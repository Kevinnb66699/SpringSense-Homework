// 把 vditor 的运行时资源（lute、KaTeX、主题等）复制到渲染进程 public 目录，编辑器离线可用（cdn: './vditor'）
import { cpSync, existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'node_modules', 'vditor', 'dist')
const dest = join(root, 'src', 'renderer', 'public', 'vditor', 'dist')
if (!existsSync(src)) {
  console.warn('[copy-vditor] node_modules/vditor/dist 不存在，跳过')
  process.exit(0)
}
rmSync(dest, { recursive: true, force: true })
cpSync(src, dest, { recursive: true })
console.log('[copy-vditor] copied to', dest)
