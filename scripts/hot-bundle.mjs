// 热更新包的打包与签名（发布脚本 release-hot.mjs 和测试共用）。格式见 src/boot/hot.ts：
// latest.json = { manifest: manifest 原文, signature: 对原文的 Ed25519 签名 }；更新包 = 按 manifest.files 顺序拼接全部文件后 gzip。
import { builtinModules } from 'node:module'
import { createHash, sign } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

/** 更新包包含 out/ 下这些目录 */
const BUNDLE_DIRS = ['main', 'preload', 'renderer']
/** 不进更新包：安装包信息、启动器（随安装包发布）、编辑器资源（太大，安装时从安装包复制） */
const EXCLUDE = ['main/shell.json', 'main/boot.js', 'renderer/vditor']

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

/** out/ 里要进更新包的文件，按路径排序：[{ path: 'main/index.js', data: Buffer }] */
export function collectFiles(outDir) {
  const files = []
  const walk = (rel) => {
    for (const e of readdirSync(join(outDir, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`
      if (EXCLUDE.some((x) => p === x || p.startsWith(`${x}/`))) continue
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) files.push({ path: p, data: readFileSync(join(outDir, p)) })
    }
  }
  for (const d of BUNDLE_DIRS) walk(d)
  return files.sort((a, b) => (a.path < b.path ? -1 : 1))
}

/**
 * 应用代码（main/*.js）require 的外部模块必须在安装包里：只允许 Node 内置模块、electron、相对路径和 package.json 的运行时依赖。
 * 返回不允许的模块名（空数组 = 没问题）。
 */
export function unknownRequires(files, dependencies) {
  const allowed = new Set(['electron', ...Object.keys(dependencies ?? {})])
  const bad = new Set()
  for (const f of files) {
    if (!f.path.startsWith('main/') || !f.path.endsWith('.js')) continue
    for (const m of f.data.toString('utf8').matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
      const id = m[1]
      if (id.startsWith('.') || id.startsWith('node:') || builtinModules.includes(id)) continue
      const pkg = id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0]
      if (!allowed.has(pkg)) bad.add(id)
    }
  }
  return [...bad]
}

/**
 * 打包并签名。privateKey：PEM 字符串或 KeyObject。
 * 返回 { latest: latest.json 的内容, bundle: 更新包, bundlePath: 相对于更新服务地址（latest.json 所在的目录）的路径 }。
 * 更新包的文件名带版本号和内容哈希的前 8 位（bundles/<版本>-<哈希>.ssb）：同一个版本重新打包（--force 重发）是另一个文件名，
 * 下载站、浏览器缓存里的旧包不会顶替新的；客户端照 latest.json 里写的路径下载，不用改
 */
export function packBundle({ files, version, shell, notes = null, installer = null, privateKey, publishedAt = new Date().toISOString() }) {
  const bundle = gzipSync(Buffer.concat(files.map((f) => f.data)), { level: 9 })
  const bundlePath = `bundles/${version}-${sha256(bundle).slice(0, 8)}.ssb`
  const manifest = JSON.stringify({
    format: 1,
    version,
    shell,
    files: files.map((f) => ({ path: f.path, size: f.data.length, sha256: sha256(f.data) })),
    bundle: { path: bundlePath, size: bundle.length, sha256: sha256(bundle) },
    notes,
    publishedAt,
    installer
  })
  const signature = sign(null, Buffer.from(manifest, 'utf8'), privateKey).toString('base64')
  return { latest: { manifest, signature }, bundle, bundlePath }
}
