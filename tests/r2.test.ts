// 新的下载站（Cloudflare R2）的上传脚本 scripts/r2.mjs 里不连网的部分，和 src/shared/updateServer.json 里几个地址对得上。
// 真的上传、公开地址下载在发布时由 release-hot.mjs 核对（见 docs/DEVLOG.md）
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkKey, createR2, curlQuote, loadEnvLocal, R2_ENV } from '../scripts/r2.mjs'
import updateServer from '../src/shared/updateServer.json'
import { makeTempDir, removeDir } from './helpers/fixtures'

let dir = ''
beforeEach(() => {
  dir = makeTempDir('r2-')
})
afterEach(() => removeDir(dir))

describe('updateServer.json', () => {
  it('the new download site is first and serves the R2 prefix; the old server stays as fallback and as the second upload target', () => {
    expect(updateServer.bases[0]).toBe(`https://dl.s2i2.si/${updateServer.r2.prefix}`)
    expect(updateServer.r2.prefix).toBe('springsense-homework/')
    expect(updateServer.bases[1]).toBe(`${updateServer.legacy.url}updates/`)
    for (const b of updateServer.bases) expect(b).toMatch(/^https:\/\/[^/]+\/.*\/$/)
  })
})

describe('scripts/r2.mjs', () => {
  it('only allows keys under this project prefix (the bucket is shared by several projects)', () => {
    const prefix = 'springsense-homework/'
    expect(checkKey('springsense-homework/latest.json', prefix)).toBe('springsense-homework/latest.json')
    expect(checkKey('springsense-homework/bundles/0.2.47-0123abcd.ssb', prefix)).toBe('springsense-homework/bundles/0.2.47-0123abcd.ssb')
    for (const bad of ['other-project/latest.json', 'springsense-homework/', 'springsense-homework/../other/x', 'springsense-homework//x', 'springsense-homework/./x', 'latest.json'])
      expect(() => checkKey(bad, prefix)).toThrow(/只许读写/)
  })

  it('quotes strings for the curl config passed on stdin', () => {
    expect(curlQuote('id:sec"ret\\x')).toBe('"id:sec\\"ret\\\\x"')
  })

  it('loads only R2_ variables from .env.local, strips quotes, never overrides the environment', () => {
    const file = join(dir, '.env.local')
    writeFileSync(file, 'DEEPSEEK_API_KEY=sk-abc\nR2_ACCOUNT_ID=acc123\nR2_ACCESS_KEY_ID="key"\n  R2_SECRET_ACCESS_KEY = \'sec\'  \n# R2_X=comment\n')
    const env: Record<string, string | undefined> = { R2_ACCOUNT_ID: 'from-shell' }
    loadEnvLocal(file, env)
    expect(env).toEqual({ R2_ACCOUNT_ID: 'from-shell', R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'sec' })
    loadEnvLocal(join(dir, 'missing'), env)
  })

  it('missing credentials: names the variables, never shows a value', () => {
    expect(R2_ENV).toEqual(['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'])
    let message = ''
    try {
      createR2({ bucket: 's2i2-hotupdate', prefix: 'springsense-homework/', env: { R2_ACCOUNT_ID: 'acc-secret-value' } })
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toContain('R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY')
    expect(message).not.toContain('acc-secret-value')
    expect(() => createR2({ bucket: 'b', prefix: 'p/', env: { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' } })).not.toThrow()
  })
})
