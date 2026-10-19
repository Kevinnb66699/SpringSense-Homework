// 安装包兼容指纹：热更新包只能装在指纹相同的安装包上。
// 安装包里不随热更新变化的部分（Electron、运行时依赖如内置 git（dugite）、编辑器资源（vditor）、启动器与应用代码之间的约定）
// 任何一项变了，指纹就变，应用会提示下载新安装包，而不是加载一份和安装包不匹配的代码。
// 构建（electron.vite.config.ts）和发布脚本（release-hot.mjs）共用。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 启动器（src/boot）与应用代码之间的约定变了就 +1（例如启动器传给应用代码的环境变量、更新包目录结构） */
export const SHELL_API = 1

export function shellFingerprint(root) {
  const ver = (name) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version
  // 运行时依赖装在安装包的 node_modules 里，热更新的代码从那里加载（见 src/boot/index.ts 的 NODE_PATH）
  const deps = Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies ?? {}).sort()
  const parts = [`api=${SHELL_API}`, `electron=${ver('electron')}`, `vditor=${ver('vditor')}`, 'builtin-wallpapers=shorekeeper-butterfly-v1', ...deps.map((d) => `${d}=${ver(d)}`)]
  return { fingerprint: createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16), parts }
}
