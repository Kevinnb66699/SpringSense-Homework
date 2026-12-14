// 发布热更新：构建 → 打包 → 用私钥签名 → 上传到更新服务。地址都在 src/shared/updateServer.json：
//   新的下载站 https://dl.s2i2.si/springsense-homework/（Cloudflare R2 存储桶，scripts/r2.mjs 用 S3 兼容 API 传）
//   原来的服务器 https://homework.jiling.chat/updates/（ssh / scp）：旧版本的应用只认这个地址，靠它发的热更新换到新地址，过渡期两边都发
// 用法（先 npm run release:keygen 生成过签名密钥；R2 的凭证 R2_ACCOUNT_ID、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY 放环境变量或 .env.local）：
//   npm run release:hot -- --version 0.2.1 --notes "修复了……"      构建、签名，先传新的下载站、再传原来的服务器
//   npm run release:hot -- --version 0.2.1 --dry-run              只在 release/hot/ 生成文件，不上传
//   npm run release:hot -- --version 0.2.1 --target r2            只传一边（r2 / legacy；默认 both）
//   npm run release:hot -- --version 0.3.0 --installer <dmg 路径>   大版本（换了 Electron 等，安装包兼容指纹变了）：
//                                                                  同时把安装包传到原来的服务器，旧版本的应用会提示下载新安装包
// 热更新版本号要比安装包版本（package.json 的 version）大；服务器上已有的版本号只能往上升（两边都看，--force 可以覆盖）。
// 更新包的文件名带内容哈希（bundles/<版本>-<哈希>.ssb），R2 上只新建、不覆盖；latest.json 最后才换，换之前先从公开地址下回来核对更新包。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { collectFiles, packBundle, unknownRequires } from './hot-bundle.mjs'
import { createR2, loadEnvLocal, publicGet } from './r2.mjs'
import { shellFingerprint } from './shell-fingerprint.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** 更新服务地址（和应用里的同一份） */
const UPDATE = JSON.parse(readFileSync(join(root, 'src', 'shared', 'updateServer.json'), 'utf8'))
/** 新的下载站：应用先试的地址 */
const R2_BASE = UPDATE.bases[0]
/** 原来的服务器 */
const HOST = process.env.SPRINGSENSE_RELEASE_HOST ?? UPDATE.legacy.host
const REMOTE_ROOT = UPDATE.legacy.root
const LEGACY_URL = UPDATE.legacy.url
const KEY = process.env.SPRINGSENSE_SIGNING_KEY ?? join(homedir(), '.springsense-homework', 'update-signing.pem')
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    notes: { type: 'string' },
    installer: { type: 'string' },
    out: { type: 'string' },
    'dry-run': { type: 'boolean' },
    'no-build': { type: 'boolean' },
    force: { type: 'boolean' },
    target: { type: 'string' }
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
const target = values.target ?? 'both'
if (!['both', 'r2', 'legacy'].includes(target)) fail('--target 只能是 both、r2、legacy')
const toR2 = target !== 'legacy'
const toLegacy = target !== 'r2'
if (values.installer && !toLegacy) fail('安装包放在原来的服务器上：--installer 不能和 --target r2 一起用')
// 0.2.47 起的应用先问新的下载站，那里答应了就不再问原来的服务器：只传原来的服务器，它们看不到这个版本
if (target === 'legacy' && !values.force) fail('只传原来的服务器的话，0.2.47 起的应用（先问新的下载站）看不到这个版本。确定要这样就加 --force')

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
const installer = installerName ? { version: pkg.version, url: `${LEGACY_URL}downloads/${installerName}` } : null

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

/** 服务器上现在的版本（没有 latest.json 时 null） */
const versionIn = (text) => (text ? JSON.parse(JSON.parse(text).manifest).version : null)

// R2：凭证缺了在这里就停（什么都还没传）
loadEnvLocal(join(root, '.env.local'))
let r2 = null
try {
  r2 = toR2 ? createR2({ bucket: UPDATE.r2.bucket, prefix: UPDATE.r2.prefix }) : null
} catch (err) {
  fail(err.message)
}
const r2Key = (path) => `${UPDATE.r2.prefix}${path}`
const r2Latest = r2 ? r2.get(r2Key('latest.json')) : null
if (r2Latest && r2Latest.status !== 200 && r2Latest.status !== 404) fail(`读不了 R2 上的 latest.json（${r2Latest.status}）：${r2Latest.body.toString('utf8').slice(0, 200)}`)

const ssh = (command) => execFileSync('ssh', [HOST, command], { encoding: 'utf8' })
const scp = (from, to) => execFileSync('scp', ['-q', from, `${HOST}:${to}`], { stdio: 'inherit' })
const legacyLatest = toLegacy ? ssh(`cat ${REMOTE_ROOT}/updates/latest.json 2>/dev/null || true`).trim() : ''

// 版本号只能往上升：要传的每一边都看
const current = [r2Latest?.status === 200 ? versionIn(r2Latest.body.toString('utf8')) : null, versionIn(legacyLatest)].filter(Boolean)
const highest = current.sort(compareVersions).pop()
if (highest && !values.force && compareVersions(version, highest) <= 0) fail(`服务器上已经是 ${highest}，新版本号要更大（确定要覆盖就加 --force）`)

/** 从公开地址下回来，和刚传的一样才算数（下载站的缓存、元数据出了问题在这里就停）。stage：停下时说清楚到了哪一步、还要做什么 */
function checkPublic(url, data, stage) {
  const r = publicGet(url)
  const problem =
    r.status !== 200
      ? `返回 ${r.status}`
      : r.headers['content-encoding']
        ? `带着 content-encoding: ${r.headers['content-encoding']}（客户端核对大小会失败）`
        : sha256(r.body) !== sha256(data)
          ? '下回来的内容和刚传的不一样（缓存？）'
          : null
  if (problem) fail(`${url} ${problem}，已停下：${stage}`)
}

const latestText = JSON.stringify(latest)
if (r2) {
  // 1. 更新包：只新建（文件名带内容哈希，同名就是同样的内容）。长期缓存
  const put = r2.put(r2Key(bundlePath), join(out, bundlePath), { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable', ifNoneMatch: '*' })
  if (put.status === 412) {
    const had = r2.get(r2Key(bundlePath))
    if (had.status !== 200 || sha256(had.body) !== sha256(bundle)) fail(`R2 上已经有 ${bundlePath}，内容不一样`)
  } else if (put.status !== 200) fail(`上传更新包到 R2 失败（${put.status}）：${put.body.toString('utf8').slice(0, 200)}`)
  checkPublic(`${R2_BASE}${bundlePath}`, bundle, '新的下载站的 latest.json 还没换，原来的服务器也还没传')
  // 2. latest.json：不缓存（每次检查更新都拿最新的）；只在 R2 上的还是刚才读到的那份时写，防两次发布同时进行
  const cond = r2Latest.status === 200 && r2Latest.etag ? { ifMatch: r2Latest.etag } : { ifNoneMatch: '*' }
  const done = r2.put(r2Key('latest.json'), join(out, 'latest.json'), { contentType: 'application/json', cacheControl: 'no-cache', ...cond })
  if (done.status === 412) fail('R2 上的 latest.json 在这期间被改过了（另一次发布？），重新运行')
  if (done.status !== 200) fail(`上传 latest.json 到 R2 失败（${done.status}）：${done.body.toString('utf8').slice(0, 200)}`)
  checkPublic(
    `${R2_BASE}latest.json`,
    Buffer.from(latestText),
    `新的下载站的 latest.json 已经换成 ${version}（R2 上是对的，公开地址下回来的不对），原来的服务器还没传。查明白后用 --target legacy --force --no-build --version ${version} 补传`
  )
  console.log(`已发布到新的下载站：${R2_BASE}latest.json`)
}

if (toLegacy) {
  ssh(`mkdir -p ${REMOTE_ROOT}/updates/bundles ${REMOTE_ROOT}/downloads`)
  if (values.installer) scp(values.installer, `${REMOTE_ROOT}/downloads/${installerName}`)
  // 都先传到 .tmp 再改名（不会读到传了一半的文件）；先放好更新包，最后才换 latest.json：客户端不会看到指向不存在的更新包的 latest.json
  scp(join(out, bundlePath), `${REMOTE_ROOT}/updates/${bundlePath}.tmp`)
  ssh(`mv ${REMOTE_ROOT}/updates/${bundlePath}.tmp ${REMOTE_ROOT}/updates/${bundlePath}`)
  scp(join(out, 'latest.json'), `${REMOTE_ROOT}/updates/latest.json.tmp`)
  ssh(`mv ${REMOTE_ROOT}/updates/latest.json.tmp ${REMOTE_ROOT}/updates/latest.json`)
  console.log(`已发布到原来的服务器：${LEGACY_URL}updates/latest.json${installer ? `\n安装包：${installer.url}` : ''}`)
}
console.log(`已发布 ${version}`)
