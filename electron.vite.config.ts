import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import { rolldown } from 'rolldown'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { writePatchedLute } from './scripts/lute-cjk.mjs'
import { shellFingerprint } from './scripts/shell-fingerprint.mjs'
import { wallpaperEngine } from './scripts/wallpaper-engine.mjs'

const shared = resolve(__dirname, 'src/shared')

/** 把安装包兼容指纹写进 out/main/shell.json（启动器读取；热更新包不带它） */
function shellJson(): Plugin {
  return {
    name: 'shell-json',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'shell.json', source: JSON.stringify(shellFingerprint(__dirname), null, 2) })
    }
  }
}

/**
 * 命令行工具 / MCP 服务（src/agent）：单独打包成一个不依赖别的文件的 out/main/agent.cjs——应用启动时把它一个文件复制到 userData/agent/（core/agentInstall.ts），
 * 所以不能和 index.js 共用拆出来的 chunk（放进 rollupOptions.input 会拆）。只用 Node 自带的模块，跟着热更新包走
 */
function agentBundle(): Plugin {
  const dir = resolve(__dirname, 'src/agent')
  return {
    name: 'agent-bundle',
    // src/agent 里的文件不在 index.js 的模块图里：开发时（electron-vite dev）改了它们也要重新打包（src/shared 里的 agent*.ts 主进程本来就用着）
    buildStart() {
      for (const f of readdirSync(dir)) this.addWatchFile(resolve(dir, f))
    },
    async generateBundle() {
      const bundle = await rolldown({ input: resolve(__dirname, 'src/agent/index.ts'), platform: 'node', resolve: { alias: { '@shared': shared } }, logLevel: 'warn' })
      try {
        const { output } = await bundle.generate({ format: 'cjs' })
        this.emitFile({ type: 'asset', fileName: 'agent.cjs', source: output[0].code })
      } finally {
        await bundle.close()
      }
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    plugins: [shellJson(), agentBundle(), { name: 'wallpaper-engine', generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'wallpaper/engine.js', source: wallpaperEngine(readFileSync(resolve(__dirname, 'node_modules/webwallgl/webwallgl.global.min.js'), 'utf8')) })
      this.emitFile({ type: 'asset', fileName: 'wallpaper/LICENSE', source: readFileSync(resolve(__dirname, 'node_modules/webwallgl/LICENSE')) })
      // engine.js 里打包了 mediabunny（MPL-2.0），许可证跟着它走（热更新包里也有）
      this.emitFile({ type: 'asset', fileName: 'wallpaper/mediabunny.LICENSE', source: readFileSync(resolve(__dirname, 'node_modules/mediabunny/LICENSE')) })
      // 第三方说明也放进 out/：现在的用户都是热更新拿到这些代码的，安装包里的 third-party/ 是旧的
      for (const f of ['README.md', 'dsh-wallpaper-engine.LICENSE', 'catppuccin-palette.LICENSE', 'smol-toml.LICENSE'])
        this.emitFile({ type: 'asset', fileName: `third-party/${f}`, source: readFileSync(resolve(__dirname, 'third-party', f)) })
    } }],
    build: {
      rollupOptions: {
        // index = 应用代码（可热更新）；boot = 启动器（随安装包发布，package.json 的 main 指向它）
        input: { index: resolve(__dirname, 'src/main/index.ts'), boot: resolve(__dirname, 'src/boot/index.ts') }
      }
    }
  },
  preload: {
    resolve: { alias: { '@shared': shared } }
  },
  renderer: {
    resolve: { alias: { '@shared': shared, '@renderer': resolve(__dirname, 'src/renderer/src') } },
    // 打过中文标点补丁的 Lute 写到 public/lute/（scripts/lute-cjk.mjs），构建时和 public 里别的文件一起复制到 out/renderer/，进热更新包
    plugins: [react(), { name: 'lute-cjk', buildStart: () => void writePatchedLute(__dirname) }]
  }
})
