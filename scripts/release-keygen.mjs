// 生成热更新签名用的 Ed25519 密钥对（只需要做一次）。
// 私钥写到 ~/.springsense-homework/update-signing.pem（只在这台电脑上，绝不进仓库）；公钥写进 src/boot/updateKey.ts，随安装包发布。
// 换密钥后，旧安装包就不再接受新的热更新（需要发新安装包），所以私钥要备份好。
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const keyPath = join(homedir(), '.springsense-homework', 'update-signing.pem')
if (existsSync(keyPath) && !process.argv.includes('--force')) {
  console.error(`已经有私钥：${keyPath}\n换新密钥会让已安装的应用不再接受热更新；确定要换就加 --force`)
  process.exit(1)
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 })
writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString().trim()
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
writeFileSync(
  join(root, 'src', 'boot', 'updateKey.ts'),
  `// 热更新签名公钥（scripts/release-keygen.mjs 生成）。启动器和更新程序只接受用对应私钥签名的更新包。\nexport const UPDATE_PUBLIC_KEY = \`${pub}\`\n`
)
console.log(`私钥：${keyPath}（请备份）\n公钥已写入 src/boot/updateKey.ts`)
