// 把安装包传到下载站（Cloudflare R2），给发版仓库的「高速下载」用：
//   npm run release:installer -- "release/1.0.0/SpringSense Homework-1.0.0-arm64.dmg"
// 放在 <下载站>downloads/ 下面，文件名里的空格换成 -；只新建、不覆盖（同一个版本号不能换内容）。传完从公开地址下回来核对。
// 凭证和热更新的一样（见 r2.mjs）。GitHub 的 Release 另外发（见 README「打包」）
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createR2, loadEnvLocal, publicGet } from './r2.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { bases, r2: conf } = JSON.parse(readFileSync(join(root, 'src', 'shared', 'updateServer.json'), 'utf8'))
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
function fail(message) {
  console.error(message)
  process.exit(1)
}

const file = process.argv[2]
if (!file || !existsSync(file)) fail('用法：npm run release:installer -- <安装包路径>')
const name = basename(file).replace(/\s+/g, '-')
if (!/^[\w.-]+-\d+\.\d+\.\d+-[\w.-]+$/.test(name)) fail(`文件名里要有版本号，只能用字母、数字、. _ -：${name}`)

loadEnvLocal(join(root, '.env.local'))
const path = `downloads/${name}`
const put = createR2({ bucket: conf.bucket, prefix: conf.prefix }).put(`${conf.prefix}${path}`, file, {
  contentType: 'application/x-apple-diskimage',
  cacheControl: 'public, max-age=31536000, immutable',
  ifNoneMatch: '*'
})
// 412 = 已经有了：下面照样核对，内容不一样会报错
if (put.status !== 200 && put.status !== 412) fail(`上传失败（${put.status}）：${put.body.toString('utf8').slice(0, 200)}`)

const url = `${bases[0]}${path}`
const got = publicGet(url)
const want = sha256(readFileSync(file))
if (got.status !== 200 || sha256(got.body) !== want) fail(`${url} 下回来的和本地的不一样（${got.status}，${got.body.length} 字节）`)
console.log(`${put.status === 412 ? '已经传过，内容一样' : '已上传'}：${url}\nSHA-256 ${want}`)
