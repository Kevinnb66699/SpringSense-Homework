/** Chromium 自带的 PDF 阅读器（内置扩展）的地址前缀 */
export const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'

/**
 * PDF 阅读器自己的子 frame 跳转（#31）：阅读器（chrome-extension://<id>/index.html）在自己里面再建装文档的 frame，
 * 先跳到 chrome-extension://<id>/<uuid>（数据流地址），再换成 PDF 的地址；拦下它就只剩工具栏、页面一片空白。
 * 只认「跳到阅读器自己的地址，而且是阅读器里面的 frame」：别的 frame（如第三方壁纸）跳到这里照样不行。
 * 按前缀比，不用 new URL().origin：chrome-extension: 的 origin 在 Node 里是 'null'
 */
export function isPdfViewerNavigation(url: string, parentUrl?: string): boolean {
  return url.startsWith(PDF_VIEWER) && !!parentUrl?.startsWith(PDF_VIEWER)
}
