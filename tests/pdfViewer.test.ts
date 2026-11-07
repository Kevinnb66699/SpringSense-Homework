// Chromium 的 PDF 阅读器在自己里面装文档的那一跳（#31）：只认「跳到阅读器自己的地址，而且是阅读器里面的 frame」
import { describe, expect, it } from 'vitest'
import { isPdfViewerNavigation, PDF_VIEWER } from '../src/main/pdfViewer'

describe('isPdfViewerNavigation', () => {
  const uuid = `${PDF_VIEWER}22b6207f-1fb0-44d2-88ca-765c8ab77154`

  it('阅读器里面的 frame 跳到阅读器自己的地址（数据流 uuid）：放行', () => {
    expect(PDF_VIEWER).toBe('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')
    expect(isPdfViewerNavigation(uuid, `${PDF_VIEWER}index.html`)).toBe(true)
  })

  it('上一级不是阅读器（主页面、壁纸、PDF 本身、没有上一级）、别的扩展、网页：不放行', () => {
    expect(isPdfViewerNavigation(uuid, 'file:///app/index.html')).toBe(false)
    expect(isPdfViewerNavigation(uuid, 'sswallpaper://abc/index.html')).toBe(false)
    expect(isPdfViewerNavigation(uuid, 'hwfile://repo/c/a.pdf')).toBe(false)
    expect(isPdfViewerNavigation(uuid, undefined)).toBe(false)
    expect(isPdfViewerNavigation(uuid, '')).toBe(false)
    expect(isPdfViewerNavigation('chrome-extension://otherextensionidxxxxxxxxxxxxxxxx/x', `${PDF_VIEWER}index.html`)).toBe(false)
    expect(isPdfViewerNavigation('https://example.com/', `${PDF_VIEWER}index.html`)).toBe(false)
    // 只看开头：地址里别处带着阅读器的地址不算
    expect(isPdfViewerNavigation(`https://example.com/?u=${PDF_VIEWER}`, `${PDF_VIEWER}index.html`)).toBe(false)
    expect(isPdfViewerNavigation(uuid, `https://example.com/?u=${PDF_VIEWER}`)).toBe(false)
  })
})
