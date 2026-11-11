import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import { closeTheme, editTheme, likeTheme, listThemes, publishTheme, themeCss } from '../core/themes'

/** 主题工坊（#46）：读写公开的 GitHub 仓库（见 core/themes.ts）；参数都在 core 里校验 */
export function createThemesApi(ctx: AppContext): Api['themes'] {
  return {
    list: (opts) => listThemes(ctx, opts ?? {}),
    css: (number) => themeCss(ctx, number),
    publish: (input) => publishTheme(ctx, input),
    edit: (number, input) => editTheme(ctx, number, input),
    close: (number) => closeTheme(ctx, number),
    like: (number, liked) => likeTheme(ctx, number, liked)
  }
}
