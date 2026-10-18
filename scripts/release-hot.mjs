// 发布热更新：构建 → 打包 → 用私钥签名 → 上传到更新服务器（https://homework.jiling.chat/updates/）。
// 用法（先 npm run release:keygen 生成过签名密钥）：
//   npm run release:hot -- --version 0.2.1 --notes "修复了……"      构建、签名并上传
//   npm run release:hot -- --version 0.2.1 --dry-run              只在 release/hot/ 生成文件，不上传
//   npm run release:hot -- --version 0.3.0 --installer <dmg 路径>   大版本（换了 Electron 等，安装包兼容指纹变了）：
//                                                                  同时上传安装包，旧版本的应用会提示下载新安装包
// 热更新版本号要比安装包版本（package.json 的 version）大；服务器上已有的版本号只能往上升（--force 可以覆盖）。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { collectFiles, packBundle, unknownRequires } from './hot-bundle.mjs'
import { shellFingerprint } from './shell-fingerprint.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HOST = process.env.SPRINGSENSE_RELEASE_HOST ?? 'ubuntu@124.221.78.13'
const REMOTE_ROOT = '/var/www/springsense-homework'
const PUBLIC_BASE = 'https://homework.jiling.chat'
const KEY = process.env.SPRINGSENSE_SIGNING_KEY ?? join(homedir(), '.springsense-homework', 'update-signing.pem')

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    notes: { type: 'string' },
    installer: { type: 'string' },
    out: { type: 'string' },
    'dry-run': { type: 'boolean' },
    'no-build': { type: 'boolean' },
    force: { type: 'boolean' }
  }
})

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** x.y.z[-pre] 比较（与 src/boot/hot.ts 的 compareVersions 一致） */
function compareVersions(a, b) {
  const parse = (v) => {
    const [main, ...rest] = v.trim().replace(/^v/, '').split('-')
    return { nums: main.split('.').map((n) => Number(n) || 0), pre: rest.length ? rest.join('-') : null }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d) return d
  }
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1
  if (y.pre === null) return -1
  return x.pre < y.pre ? -1 : 1
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = values.version
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) fail('请用 --version 指定版本号，如 --version 0.2.1')
if (compareVersions(version, pkg.version) < 0) fail(`热更新版本 ${version} 不能低于安装包版本 ${pkg.version}`)
if (!existsSync(KEY)) fail(`找不到签名私钥 ${KEY}（npm run release:keygen 生成）`)
if (values.installer && !existsSync(values.installer)) fail(`找不到安装包：${values.installer}`)

if (!values['no-build']) execFileSync('npx', ['electron-vite', 'build'], { cwd: root, stdio: 'inherit' })
const outDir = join(root, 'out')
const { fingerprint } = shellFingerprint(root)
const built = JSON.parse(readFileSync(join(outDir, 'main', 'shell.json'), 'utf8')).fingerprint
if (built !== fingerprint) fail('out/ 不是用当前依赖构建的，请去掉 --no-build 重新构建')

const files = collectFiles(outDir)
const bad = unknownRequires(files, pkg.dependencies)
if (bad.length) fail(`应用代码用到了安装包里没有的模块：${bad.join(', ')}。请把它们加进 package.json 的 dependencies，并发布新安装包`)

// 安装包在服务器上的文件名不带空格
const installerName = values.installer ? basename(values.installer).replace(/\s+/g, '-') : null
if (installerName && !/^[\w.-]+$/.test(installerName)) fail(`安装包文件名只能包含字母、数字、. _ -：${installerName}`)
const installer = installerName ? { version: pkg.version, url: `${PUBLIC_BASE}/downloads/${installerName}` } : null

const { latest, bundle, bundlePath } = packBundle({
  files,
  version,
  shell: fingerprint,
  notes: values.notes?.trim() || null,
  installer,
  privateKey: readFileSync(KEY, 'utf8')
})
const out = values.out ?? join(root, 'release', 'hot')
mkdirSync(join(out, 'bundles'), { recursive: true })
writeFileSync(join(out, bundlePath), bundle)
writeFileSync(join(out, 'latest.json'), JSON.stringify(latest))
console.log(`已生成 ${version}（安装包指纹 ${fingerprint}）：${files.length} 个文件，更新包 ${(bundle.length / 1024).toFixed(0)} KB → ${out}`)
if (values['dry-run']) process.exit(0)

const ssh = (command) => execFileSync('ssh', [HOST, command], { encoding: 'utf8' })
const scp = (from, to) => execFileSync('scp', ['-q', from, `${HOST}:${to}`], { stdio: 'inherit' })

const remote = ssh(`cat ${REMOTE_ROOT}/updates/latest.json 2>/dev/null || true`).trim()
if (remote && !values.force) {
  const current = JSON.parse(JSON.parse(remote).manifest).version
  if (compareVersions(version, current) <= 0) fail(`服务器上已经是 ${current}，新版本号要更大（确定要覆盖就加 --force）`)
}
ssh(`mkdir -p ${REMOTE_ROOT}/updates/bundles ${REMOTE_ROOT}/downloads`)
if (values.installer) scp(values.installer, `${REMOTE_ROOT}/downloads/${installerName}`)
// 都先传到 .tmp 再改名（不会读到传了一半的文件）；先放好更新包，最后才换 latest.json：客户端不会看到指向不存在的更新包的 latest.json
scp(join(out, bundlePath), `${REMOTE_ROOT}/updates/${bundlePath}.tmp`)
ssh(`mv ${REMOTE_ROOT}/updates/${bundlePath}.tmp ${REMOTE_ROOT}/updates/${bundlePath}`)
scp(join(out, 'latest.json'), `${REMOTE_ROOT}/updates/latest.json.tmp`)
ssh(`mv ${REMOTE_ROOT}/updates/latest.json.tmp ${REMOTE_ROOT}/updates/latest.json`)
console.log(`已发布 ${version}：${PUBLIC_BASE}/updates/latest.json${installer ? `\n安装包：${installer.url}` : ''}`)
