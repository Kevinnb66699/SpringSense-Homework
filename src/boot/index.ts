// 启动器：随安装包发布，不参与热更新。
// 决定启动安装包自带的应用代码，还是下载好的新版本（userData/hot/<版本>）：只启动签名正确、和本安装包兼容的版本；
// 新版本同步报错就记为坏版本并重启回到旧版本，连续两次没能正常加载界面也会退回（见 hot.ts）。
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import { delimiter, join } from 'node:path'
import { chooseBundle, markBad, watchBoot, type ShellInfo } from './hot'

// 与应用代码（src/main/index.ts）一致：先定名字和数据目录，热更新状态放在 userData/hot
app.setName('SpringSense Homework')
if (process.env.SPRINGSENSE_USER_DATA) app.setPath('userData', process.env.SPRINGSENSE_USER_DATA)

const nodeRequire = createRequire(__filename)
/** 新版本启动后这么久界面还没显示出来，就算启动失败 */
const READY_TIMEOUT = 90_000
const builtinOut = join(__dirname, '..')

function shellInfo(): ShellInfo {
  const { fingerprint } = JSON.parse(readFileSync(join(__dirname, 'shell.json'), 'utf8')) as { fingerprint: string }
  return { version: app.getVersion(), fingerprint }
}

function startBuiltin(version: string): void {
  process.env.SPRINGSENSE_CODE_SOURCE = 'builtin'
  process.env.SPRINGSENSE_CODE_VERSION = version
  nodeRequire(join(__dirname, 'index.js'))
}

function start(): void {
  const shell = shellInfo()
  // 给应用代码（可热更新）看的安装包信息
  process.env.SPRINGSENSE_SHELL_VERSION = shell.version
  process.env.SPRINGSENSE_SHELL_FINGERPRINT = shell.fingerprint
  process.env.SPRINGSENSE_SHELL_OUT = builtinOut
  if (!app.isPackaged || process.env.SPRINGSENSE_NO_HOT === '1') return startBuiltin(shell.version)

  const hotRoot = join(app.getPath('userData'), 'hot')
  const pick = chooseBundle(hotRoot, shell)
  if (!pick) return startBuiltin(shell.version)
  // 新版本的代码在 userData 里，要能找到安装包里的 node_modules（内置 git）
  process.env.NODE_PATH = [join(app.getAppPath(), 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(delimiter)
  ;(Module as unknown as { _initPaths(): void })._initPaths()
  process.env.SPRINGSENSE_CODE_SOURCE = 'hot'
  process.env.SPRINGSENSE_CODE_VERSION = pick.version
  const fallBack = (): void => {
    app.relaunch()
    app.exit(0)
  }
  try {
    nodeRequire(join(pick.dir, 'main', 'index.js'))
  } catch (err) {
    // 半初始化的代码不能和旧版本混在一个进程里：记为坏版本，重启后用旧版本
    console.error(`[boot] 版本 ${pick.version} 启动失败，退回旧版本`, err)
    markBad(hotRoot, pick.version)
    return fallBack()
  }
  // 加载成功但界面迟迟没有显示（主进程异步出错、页面加载失败……）：同样退回
  watchBoot(hotRoot, pick.version, READY_TIMEOUT, () => {
    console.error(`[boot] 版本 ${pick.version} 的界面没有正常显示，退回旧版本`)
    fallBack()
  })
}

start()
