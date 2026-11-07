import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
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

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
    plugins: [shellJson(), { name: 'wallpaper-engine', generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'wallpaper/engine.js', source: wallpaperEngine(readFileSync(resolve(__dirname, 'node_modules/webwallgl/webwallgl.global.min.js'), 'utf8')) })
      this.emitFile({ type: 'asset', fileName: 'wallpaper/LICENSE', source: readFileSync(resolve(__dirname, 'node_modules/webwallgl/LICENSE')) })
      // engine.js 里打包了 mediabunny（MPL-2.0），许可证跟着它走（热更新包里也有）
      this.emitFile({ type: 'asset', fileName: 'wallpaper/mediabunny.LICENSE', source: readFileSync(resolve(__dirname, 'node_modules/mediabunny/LICENSE')) })
      // 第三方说明也放进 out/：现在的用户都是热更新拿到这些代码的，安装包里的 third-party/ 是旧的
      for (const f of ['README.md', 'dsh-wallpaper-engine.LICENSE', 'catppuccin-palette.LICENSE'])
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
