// 部署免费 AI 转发（server/ai-relay）到更新服务器：
//   node scripts/deploy-ai-relay.mjs             更新 relay.mjs、systemd 单元和 nginx 配置，重启转发服务，检查能不能用
//   node scripts/deploy-ai-relay.mjs --set-key   另外把 .env.local 里的 DEEPSEEK_API_KEY 写进服务器的 /etc/springsense-ai-relay.env（只有 root 能读；里面别的设置保留）
// 只动这几样：/opt/springsense-ai-relay/、/etc/systemd/system/springsense-ai-relay.service、/etc/springsense-ai-relay.env、
// /etc/nginx/snippets/springsense-ai-relay.conf，以及 springsense-homework 站点里的一行 include。
// 新的 relay.mjs 起不来就换回原来的；nginx -t 不过就把片段和站点配置都换回原来的。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HOST = process.env.SPRINGSENSE_RELEASE_HOST ?? 'ubuntu@124.221.78.13'
const PUBLIC = 'https://homework.jiling.chat/ai/v1'
const SITE = '/etc/nginx/sites-enabled/springsense-homework'
const SNIPPET = '/etc/nginx/snippets/springsense-ai-relay.conf'
const RELAY = '/opt/springsense-ai-relay/relay.mjs'
const ENV = '/etc/springsense-ai-relay.env'
const { values } = parseArgs({ options: { 'set-key': { type: 'boolean' } } })

class DeployError extends Error {}
const ssh = (command, input) => execFileSync('ssh', [HOST, command], { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
const scp = (from, to) => execFileSync('scp', ['-q', from, `${HOST}:${to}`], { stdio: 'inherit' })
const healthy = () => ssh('curl -s --max-time 2 http://127.0.0.1:8742/ai/v1/health || true').includes('"ok":true')
/** 等服务起来（最多 10 秒） */
function waitHealthy() {
  for (let i = 0; i < 20; i++) {
    if (healthy()) return true
    execFileSync('sleep', ['0.5'])
  }
  return false
}

const dir = join(root, 'server', 'ai-relay')
const files = { 'relay.mjs': join(dir, 'relay.mjs'), 'relay.service': join(dir, 'springsense-ai-relay.service'), 'nginx.conf': join(dir, 'nginx-location.conf') }

let key = null
if (values['set-key']) {
  const envFile = join(root, '.env.local')
  key = existsSync(envFile) ? /^DEEPSEEK_API_KEY=(.*)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim().replace(/^["']|["']$/g, '') : null
  if (!key || /\s/.test(key)) {
    console.error('.env.local 里没有 DEEPSEEK_API_KEY')
    process.exit(1)
  }
}

const stamp = Date.now()
const tmp = ssh('mktemp -d /tmp/ss-ai-relay.XXXXXX').trim()
try {
  for (const [name, from] of Object.entries(files)) scp(from, `${tmp}/${name}`)
  ssh(`/usr/bin/node --check ${tmp}/relay.mjs`)
  if (key !== null) {
    // Key 从标准输入传过去，不出现在命令行里；文件里别的设置（额度）保留
    ssh(
      `sudo sh -c 'umask 077; IFS= read -r line; { [ -f ${ENV} ] && grep -v "^DEEPSEEK_API_KEY=" ${ENV}; printf "%s\\n" "$line"; } > ${ENV}.new && mv ${ENV}.new ${ENV}'`,
      `DEEPSEEK_API_KEY=${key}\n`
    )
    console.log(`已写入 ${ENV}`)
  }
  if (ssh(`sudo test -f ${ENV} && echo yes || echo no`).trim() !== 'yes') throw new DeployError(`服务器上还没有 ${ENV}：加 --set-key 再运行一次`)

  // 转发服务：原来的 relay.mjs 留一份，新的起不来就换回去
  ssh(`sudo test -f ${RELAY} && sudo cp -a ${RELAY} ${RELAY}.prev || true`)
  ssh(
    [
      `sudo install -D -m 644 ${tmp}/relay.mjs ${RELAY}`,
      `sudo install -m 644 ${tmp}/relay.service /etc/systemd/system/springsense-ai-relay.service`,
      'sudo systemctl daemon-reload',
      'sudo systemctl enable --quiet springsense-ai-relay',
      'sudo systemctl restart springsense-ai-relay'
    ].join(' && ')
  )
  if (!waitHealthy()) {
    const log = ssh('sudo journalctl -u springsense-ai-relay -n 20 --no-pager || true')
    if (ssh(`sudo test -f ${RELAY}.prev && echo yes || echo no`).trim() === 'yes') {
      ssh(`sudo cp -a ${RELAY}.prev ${RELAY} && sudo systemctl restart springsense-ai-relay`)
      throw new DeployError(`新的转发服务没有起来，已换回原来的版本${waitHealthy() ? '' : '（原来的也没起来）'}。日志：\n${log}`)
    }
    throw new DeployError(`转发服务没有起来。日志：\n${log}`)
  }
  console.log('转发服务已启动（127.0.0.1:8742）')

  // nginx：先备份片段和站点配置，再换片段、（第一次）在站点里加一行 include；nginx -t 不过就都换回去
  const site = ssh(`readlink -f ${SITE}`).trim()
  const siteBackup = `/home/ubuntu/springsense-homework.nginx.${stamp}.bak`
  const snippetBackup = `/home/ubuntu/springsense-ai-relay.conf.${stamp}.bak`
  const hadSnippet = ssh(`test -f ${SNIPPET} && echo yes || echo no`).trim() === 'yes'
  ssh(`sudo cp ${site} ${siteBackup}${hadSnippet ? ` && sudo cp ${SNIPPET} ${snippetBackup}` : ''}`)
  ssh(`sudo install -m 644 ${tmp}/nginx.conf ${SNIPPET}`)
  const included = ssh(`sudo grep -qF 'snippets/springsense-ai-relay.conf' ${site} && echo yes || echo no`).trim() === 'yes'
  if (!included) {
    const edit = `
import sys
p = sys.argv[1]
lines = open(p).read().split('\\n')
i = next(i for i, l in enumerate(lines) if l.strip().startswith('listen 443 ssl'))
lines.insert(i, '    include snippets/springsense-ai-relay.conf;')
open(p, 'w').write('\\n'.join(lines))
`
    ssh(`sudo python3 - ${site}`, edit)
  }
  try {
    ssh('sudo nginx -t 2>&1')
  } catch (err) {
    ssh(`sudo cp ${siteBackup} ${site} && ${hadSnippet ? `sudo cp ${snippetBackup} ${SNIPPET}` : `sudo rm -f ${SNIPPET}`}`)
    throw new DeployError(`nginx -t 没通过，已换回原来的配置（备份在 ${siteBackup}）：\n${err.stdout ?? ''}${err.stderr ?? ''}`)
  }
  ssh('sudo systemctl reload nginx')
  console.log(included ? '已更新 nginx 配置片段' : `已在 ${site} 里加上 include（原来的备份在 ${siteBackup}）`)
} catch (err) {
  console.error(err instanceof DeployError ? err.message : err)
  process.exitCode = 1
} finally {
  ssh(`rm -rf ${tmp}`)
}

if (!process.exitCode) {
  // 从外面检查
  let ok = false
  for (let i = 0; i < 10 && !ok; i++) {
    ok = !!(await fetch(`${PUBLIC}/health`).catch(() => null))?.ok
    if (!ok) await new Promise((r) => setTimeout(r, 500))
  }
  if (ok) console.log(`已部署：${PUBLIC}/chat/completions`)
  else {
    console.error(`${PUBLIC}/health 访问不了`)
    process.exitCode = 1
  }
}
