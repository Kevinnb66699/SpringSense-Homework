// Cloudflare R2（新的下载站 https://dl.s2i2.si/ 背后的存储桶）的读写，用 S3 兼容 API。
// 用系统自带的 curl 签名（--aws-sigv4，curl 7.75 起），不用装 SDK、wrangler。curl 照常走 https_proxy 等代理设置。
// 凭证只从环境变量读（R2_ACCOUNT_ID、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY；loadEnvLocal 可以从 .env.local 补上），
// 经 stdin 交给 curl（-K -：不出现在命令行参数里，ps 看不到），从不打印。
// 存储桶是几个项目共用的：只许读写 src/shared/updateServer.json 里 r2.prefix 下面的对象（checkKey）。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 要的环境变量 */
export const R2_ENV = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']
const CURL = existsSync('/usr/bin/curl') ? '/usr/bin/curl' : 'curl'
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

/** file（.env.local）里的 R2_ 开头的变量补进 env，环境里已经有的不覆盖。只认 KEY=VALUE 的行，值两边的引号去掉 */
export function loadEnvLocal(file, env = process.env) {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(R2_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

/** 对象的 key 要在 prefix 下面，不许有 .、..、空的一段：不然抛错 */
export function checkKey(key, prefix) {
  const rest = key.startsWith(prefix) ? key.slice(prefix.length) : null
  if (!rest || rest.split('/').some((p) => !p || p === '.' || p === '..')) throw new Error(`只许读写 ${prefix} 下面的对象：${key}`)
  return key
}

/** curl 配置文件里的字符串：加引号，\ 和 " 转义 */
export const curlQuote = (v) => `"${String(v).replace(/[\\"]/g, (c) => `\\${c}`)}"`

/** 读 curl 用 -D 存下的响应头：最后一个响应的，名字小写 */
function parseHeaders(text) {
  const blocks = text.split(/\r?\n\r?\n/).filter((b) => /^HTTP\//.test(b.trim()))
  const headers = {}
  for (const line of (blocks.pop() ?? '').split(/\r?\n/).slice(1)) {
    const i = line.indexOf(':')
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
  }
  return headers
}

/**
 * 跑一次 curl：secret 是 curl 配置（凭证），经 stdin 传。返回 { status, headers, body: Buffer }。
 * 连不上、代理出错等（curl 自己报错）时抛错；HTTP 的错误码照常返回
 */
function curl(args, secret = '') {
  const dir = mkdtempSync(join(tmpdir(), 'r2-'))
  try {
    const status = execFileSync(CURL, ['-sS', '-K', '-', '-o', join(dir, 'body'), '-D', join(dir, 'headers'), '-w', '%{http_code}', ...args], {
      input: secret,
      encoding: 'utf8',
      maxBuffer: 1 << 20
    })
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f)) : Buffer.alloc(0))
    return { status: Number(status), headers: parseHeaders(read('headers').toString('utf8')), body: read('body') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 公开地址 GET（不带凭证，走下载站和它的缓存）：发布后确认学生下到的就是刚传的 */
export function publicGet(url) {
  return curl(['-H', 'cache-control: no-cache', url])
}

/**
 * R2 存储桶的读写（S3 兼容 API）。bucket、prefix 来自 updateServer.json 的 r2；env 里要有 R2_ENV，缺了抛错（不说值）。
 * put 的 opts：contentType、cacheControl（对象的元数据，下载站照它回给客户端）、ifNoneMatch（'*'：只在还没有时写）、ifMatch（ETag：
 * 只在还是这个版本时写，用来防两次发布同时进行）。条件不满足时 status 是 412
 */
export function createR2({ bucket, prefix, env = process.env }) {
  const missing = R2_ENV.filter((k) => !env[k])
  if (missing.length)
    throw new Error(
      `缺少 R2 凭证：${missing.join('、')}。在 Cloudflare 的 R2 →「管理 API 令牌」里建一个只对存储桶 ${bucket} 有「对象读和写」权限的令牌，` +
        '把账户 ID、访问密钥 ID、机密访问密钥写进 .env.local（R2_ACCOUNT_ID=…、R2_ACCESS_KEY_ID=…、R2_SECRET_ACCESS_KEY=…）'
    )
  const endpoint = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${encodeURIComponent(bucket)}/`
  const url = (key) => endpoint + checkKey(key, prefix).split('/').map(encodeURIComponent).join('/')
  const secret = `user = ${curlQuote(`${env.R2_ACCESS_KEY_ID}:${env.R2_SECRET_ACCESS_KEY}`)}\naws-sigv4 = "aws:amz:auto:s3"\n`
  /** 签名要的内容哈希：自己算好放进请求头，curl 照它签 */
  const hashHeader = (data) => ['-H', `x-amz-content-sha256: ${sha256(data)}`]
  const etag = (headers) => headers.etag ?? null
  return {
    get(key) {
      const r = curl(['-X', 'GET', ...hashHeader(''), url(key)], secret)
      return { ...r, etag: etag(r.headers) }
    },
    put(key, file, { contentType, cacheControl, ifNoneMatch, ifMatch } = {}) {
      const args = ['-X', 'PUT', '-T', file, ...hashHeader(readFileSync(file))]
      if (contentType) args.push('-H', `content-type: ${contentType}`)
      if (cacheControl) args.push('-H', `cache-control: ${cacheControl}`)
      if (ifNoneMatch) args.push('-H', `if-none-match: ${ifNoneMatch}`)
      if (ifMatch) args.push('-H', `if-match: ${ifMatch}`)
      const r = curl([...args, url(key)], secret)
      return { status: r.status, etag: etag(r.headers), body: r.body }
    },
    remove(key) {
      return curl(['-X', 'DELETE', ...hashHeader(''), url(key)], secret).status
    }
  }
}
