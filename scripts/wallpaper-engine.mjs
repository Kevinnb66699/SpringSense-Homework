/**
 * WebWallGL 3.0.0's public mount options do not forward webSandbox. Its opaque
 * nested frame taints canvases that upload local images to WebGL. Each project
 * already runs at its own sswallpaper origin in a sandboxed outer frame without
 * preload/IPC, so use the engine's same-origin frame mode inside that boundary.
 * Keep the upstream strict sandbox for every other protocol; fail the build if
 * the pinned engine changes instead of silently shipping blank web wallpapers.
 */
export function wallpaperEngine(source) {
  const pattern = /return ([\w$]+)\.webSandbox!=="legacy"/g
  const matches = [...source.matchAll(pattern)]
  if (matches.length !== 1) throw new Error('WebWallGL sandbox adapter needs review for this engine version')
  // Same-origin entries assume the HTTP host already injected the WE bridge.
  // Our file protocol must use the engine's HTML rewrite path to seed properties,
  // volume and pause controls before the wallpaper's own scripts execute.
  const originCheck = /new URL\([\w$]+,location\.href\)\.origin===location\.origin/g
  if ([...source.matchAll(originCheck)].length !== 1) throw new Error('WebWallGL HTML bridge adapter needs review for this engine version')
  return source.replace(pattern, '$& && location.protocol !== "sswallpaper:"')
    .replace(originCheck, '($& && location.protocol !== "sswallpaper:")')
}
