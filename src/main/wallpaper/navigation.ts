import { WALLPAPER_PLAYER_PATH, validWallpaperId } from '@shared/wallpaper'

/** Only the isolated player may create a blob frame, at its own project origin. */
export function isWallpaperBlobNavigation(url: string, parentUrl?: string): boolean {
  if (!url.startsWith('blob:sswallpaper://')) return false
  try {
    const blob = new URL(url.slice(5))
    return validWallpaperId(blob.hostname) && parentUrl === `sswallpaper://${blob.hostname}/${WALLPAPER_PLAYER_PATH}/index.html`
  } catch { return false }
}
