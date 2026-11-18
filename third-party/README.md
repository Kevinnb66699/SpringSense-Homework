# Third-party references and notices

- dsh-wallpaper-engine: https://github.com/elysia395/dsh-wallpaper-engine
  - Reference revision: `01fbb8b8e66fd7e405e9c878d18dbd456187f111`.
  - The pointer drawing algorithms, seven glass presets and glass tint calculations are adapted under the MIT license. See `dsh-wallpaper-engine.LICENSE`.
- DeskMotion: https://github.com/Kevinnb66699/DeskMotion
  - Reference revision: `46ab07905fc3a2e82a1337ad89e30cf49b7e1d0b`.
  - Reference for macOS Wallpaper Engine scene playback; no DeskMotion binary or assets are redistributed.
- Catppuccin palette: https://github.com/catppuccin/palette
  - Official Latte, Frappé, Macchiato and Mocha palette values are used in `src/shared/palettes.json`.
  - MIT license: see `catppuccin-palette.LICENSE`.

These notices are included in the packaged application.

- WebWallGL (webwallgl 3.0.0): https://github.com/oneincase/webwallgl
  - Bundled as `out/main/wallpaper/engine.js` for Wallpaper Engine scene / web playback. MIT license: `out/main/wallpaper/LICENSE`.
- Mediabunny (inlined into WebWallGL's browser build): https://github.com/Vanilagy/mediabunny
  - MPL-2.0 license: `out/main/wallpaper/mediabunny.LICENSE`. The inlined code is unmodified.
- Lute (the Markdown engine bundled with Vditor 3.11.3): https://github.com/88250/lute
  - Mulan PSL v2 license: `out/renderer/lute/LICENSE` (copied from `lute.LICENSE`). `out/renderer/lute/lute.min.js` is a modified copy built by `scripts/lute-cjk.mjs`: emphasis next to CJK punctuation is relaxed (one expression in `scanDelims`).
- smol-toml 1.9.1: https://github.com/squirrelchat/smol-toml
  - Bundled into `out/main/index.js` to check `~/.codex/config.toml` before and after adding SpringSense Homework to Codex (设置 → AI 工具接入). BSD-3-Clause license: `smol-toml.LICENSE` (also in `out/main/third-party/`).
