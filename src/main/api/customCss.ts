import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Api } from '@shared/api'
import type { CustomCssState } from '@shared/customCss'
import { readCssFile, type CustomCssStore } from '../core/customCss'
import { UserError } from '../core/errors'

/** 导入 / 导出用的系统对话框（index.ts 用 Electron 的 dialog 实现；E2E 在主进程里换掉 dialog.showOpenDialog / showSaveDialog） */
export interface CssFileDialogs {
  /** 选一个 .css 文件；取消返回 null */
  open(): Promise<string | null>
  /** 存到哪里；取消返回 null */
  save(defaultName: string): Promise<string | null>
}

/** 自定义 CSS 的接口。optionHeld：这次启动时按住了 ⌥ 没有（启动时就开始查，见 core/customCss 的 optionHeldAtLaunch） */
export function createCustomCssApi(store: CustomCssStore, dialogs: CssFileDialogs, optionHeld: Promise<boolean>): Api['customCss'] {
  const state = async (): Promise<CustomCssState> => ({ ...store.read(), skipped: await optionHeld })
  return {
    get: state,
    async save(patch) {
      if (!patch || typeof patch !== 'object') throw new UserError('参数不对')
      store.save({ css: patch.css, enabled: patch.enabled })
      return state()
    },
    async importFile() {
      const path = await dialogs.open()
      if (!path) return null
      store.save({ css: await readCssFile(path) })
      return { state: await state(), name: basename(path) }
    },
    async exportFile() {
      const path = await dialogs.save('SpringSense-theme.css')
      if (!path) return false
      await writeFile(path, store.read().css, 'utf8')
      return true
    }
  }
}
