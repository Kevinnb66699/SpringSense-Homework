// Catppuccin palette: https://github.com/catppuccin/palette (MIT; third-party/).
// dsh glass presets: https://github.com/elysia395/dsh-wallpaper-engine (MIT; third-party/).
import { resolveGlassStyle } from './glass'
import palettes from './palettes.json'
import type { AppearanceSettings, GlassRegion, GlassStyle } from './wallpaper'
export { palettes }
export type PaletteId = keyof typeof palettes
export const swatchNames = { blue: '蓝', lavender: '薰衣草', mauve: '紫', pink: '粉', red: '红', peach: '蜜桃', yellow: '黄', green: '绿', teal: '青', sky: '天空', text: '正文', base: '底色', mantle: '面板', crust: '深底' } as const
export function colorSwatches(palette: AppearanceSettings['palette'], dark: boolean): { name: string; color: string }[] {
  const colors = palettes[palette === 'default' ? (dark ? 'mocha' : 'latte') : palette].colors
  return Object.entries(swatchNames).map(([key, name]) => ({ name, color: colors[key as keyof typeof swatchNames] }))
}
export function applyPalette(settings: AppearanceSettings, id: PaletteId): void {
  const p = palettes[id], c = p.colors
  settings.palette = id
  settings.theme = p.dark ? 'dark' : 'light'
  settings.accent = c.blue
  settings.typography.text = ''
  settings.typography.secondary = ''
  settings.typography.caret = c.rosewater
  settings.effects.color = c.mauve
  settings.glass.global.color = c.base
  for (const region of Object.values(settings.glass.regions)) region.color = c.base
}
export interface GlassPreset {
  id: string; name: string; scrim: number; global: GlassStyle
  regions: Record<GlassRegion, GlassStyle & { custom: boolean }>
}

/** The seven dsh presets, with gentler blur for SpringSense layered surfaces. */
export const glassPresets: GlassPreset[] = [
  {
    "id": "factory-default",
    "name": "黑客绿(Fish)",
    "scrim": 60.0,
    "global": {
      "color": "#266d3c",
      "opacity": 13.0,
      "blur": 3,
      "border": 90.0,
      "radius": 14,
      "fidelity": 35
    },
    "regions": {
      "rail": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 3,
        "border": 90.0,
        "radius": 20,
        "fidelity": 35,
        "custom": true
      },
      "header": {
        "color": "#266d3c",
        "opacity": 13.0,
        "blur": 3,
        "border": 90.0,
        "radius": 14,
        "fidelity": 35,
        "custom": false
      },
      "content": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 3,
        "border": 90.0,
        "radius": 14,
        "fidelity": 35,
        "custom": true
      },
      "cards": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 2,
        "border": 90.0,
        "radius": 14,
        "fidelity": 0,
        "custom": true
      },
      "editor": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 2,
        "border": 90.0,
        "radius": 14,
        "fidelity": 0,
        "custom": true
      }
    }
  },
  {
    "id": "factory-frosted",
    "name": "重磨砂",
    "scrim": 25.0,
    "global": {
      "color": "#ffffff",
      "opacity": 18.25,
      "blur": 12,
      "border": 35.0,
      "radius": 14,
      "fidelity": 100
    },
    "regions": {
      "rail": {
        "color": "#ffffff",
        "opacity": 18.25,
        "blur": 10,
        "border": 35.0,
        "radius": 20,
        "fidelity": 100,
        "custom": true
      },
      "header": {
        "color": "#ffffff",
        "opacity": 18.25,
        "blur": 12,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      },
      "content": {
        "color": "#ffffff",
        "opacity": 18.25,
        "blur": 12,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      },
      "cards": {
        "color": "#ffffff",
        "opacity": 18.25,
        "blur": 12,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      },
      "editor": {
        "color": "#ffffff",
        "opacity": 18.25,
        "blur": 12,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      }
    }
  },
  {
    "id": "factory-night",
    "name": "暗夜釉色",
    "scrim": 25.0,
    "global": {
      "color": "#0d1524",
      "opacity": 16.0,
      "blur": 7,
      "border": 35.0,
      "radius": 14,
      "fidelity": 75
    },
    "regions": {
      "rail": {
        "color": "#0d1524",
        "opacity": 16.0,
        "blur": 8,
        "border": 35.0,
        "radius": 20,
        "fidelity": 75,
        "custom": true
      },
      "header": {
        "color": "#0d1524",
        "opacity": 16.0,
        "blur": 7,
        "border": 35.0,
        "radius": 14,
        "fidelity": 75,
        "custom": false
      },
      "content": {
        "color": "#0d1524",
        "opacity": 16.0,
        "blur": 7,
        "border": 35.0,
        "radius": 14,
        "fidelity": 75,
        "custom": false
      },
      "cards": {
        "color": "#0d1524",
        "opacity": 16.0,
        "blur": 7,
        "border": 35.0,
        "radius": 14,
        "fidelity": 75,
        "custom": false
      },
      "editor": {
        "color": "#0d1524",
        "opacity": 16.0,
        "blur": 7,
        "border": 35.0,
        "radius": 14,
        "fidelity": 75,
        "custom": false
      }
    }
  },
  {
    "id": "factory-readable",
    "name": "可读优先",
    "scrim": 25.0,
    "global": {
      "color": "#ffffff",
      "opacity": 19.0,
      "blur": 8,
      "border": 35.0,
      "radius": 14,
      "fidelity": 100
    },
    "regions": {
      "rail": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 7,
        "border": 35.0,
        "radius": 20,
        "fidelity": 100,
        "custom": true
      },
      "header": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 8,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      },
      "content": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 8,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      },
      "cards": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 8,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      },
      "editor": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 8,
        "border": 35.0,
        "radius": 14,
        "fidelity": 100,
        "custom": false
      }
    }
  },
  {
    "id": "factory-vivid",
    "name": "原色直出",
    "scrim": 25.0,
    "global": {
      "color": "#67DCE7",
      "opacity": 17.5,
      "blur": 6,
      "border": 35.0,
      "radius": 14,
      "fidelity": 35
    },
    "regions": {
      "rail": {
        "color": "#ffffff",
        "opacity": 17.5,
        "blur": 5,
        "border": 35.0,
        "radius": 20,
        "fidelity": 35,
        "custom": true
      },
      "header": {
        "color": "#67DCE7",
        "opacity": 17.5,
        "blur": 6,
        "border": 35.0,
        "radius": 14,
        "fidelity": 35,
        "custom": false
      },
      "content": {
        "color": "#67DCE7",
        "opacity": 17.5,
        "blur": 6,
        "border": 35.0,
        "radius": 14,
        "fidelity": 35,
        "custom": false
      },
      "cards": {
        "color": "#67DCE7",
        "opacity": 17.5,
        "blur": 6,
        "border": 35.0,
        "radius": 14,
        "fidelity": 35,
        "custom": false
      },
      "editor": {
        "color": "#67DCE7",
        "opacity": 17.5,
        "blur": 6,
        "border": 35.0,
        "radius": 14,
        "fidelity": 35,
        "custom": false
      }
    }
  },
  {
    "id": "factory-author",
    "name": "作者自用",
    "scrim": 50.0,
    "global": {
      "color": "#0d1524",
      "opacity": 19.0,
      "blur": 3,
      "border": 35.0,
      "radius": 14,
      "fidelity": 20
    },
    "regions": {
      "rail": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 3,
        "border": 35.0,
        "radius": 20,
        "fidelity": 20,
        "custom": true
      },
      "header": {
        "color": "#0d1524",
        "opacity": 19.0,
        "blur": 3,
        "border": 35.0,
        "radius": 14,
        "fidelity": 20,
        "custom": false
      },
      "content": {
        "color": "#0d1524",
        "opacity": 19.0,
        "blur": 3,
        "border": 35.0,
        "radius": 14,
        "fidelity": 20,
        "custom": true
      },
      "cards": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 2,
        "border": 35.0,
        "radius": 14,
        "fidelity": 0,
        "custom": true
      },
      "editor": {
        "color": "#ffffff",
        "opacity": 19.0,
        "blur": 2,
        "border": 35.0,
        "radius": 14,
        "fidelity": 0,
        "custom": true
      }
    }
  },
  {
    "id": "purple-mood",
    "name": "紫色心情",
    "scrim": 50.0,
    "global": {
      "color": "#533b78",
      "opacity": 13.0,
      "blur": 3,
      "border": 90.0,
      "radius": 14,
      "fidelity": 35
    },
    "regions": {
      "rail": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 3,
        "border": 90.0,
        "radius": 20,
        "fidelity": 35,
        "custom": true
      },
      "header": {
        "color": "#533b78",
        "opacity": 13.0,
        "blur": 3,
        "border": 90.0,
        "radius": 14,
        "fidelity": 35,
        "custom": false
      },
      "content": {
        "color": "#252044",
        "opacity": 13.0,
        "blur": 3,
        "border": 90.0,
        "radius": 14,
        "fidelity": 35,
        "custom": true
      },
      "cards": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 2,
        "border": 90.0,
        "radius": 14,
        "fidelity": 10,
        "custom": true
      },
      "editor": {
        "color": "#ffffff",
        "opacity": 13.0,
        "blur": 2,
        "border": 90.0,
        "radius": 14,
        "fidelity": 10,
        "custom": true
      }
    }
  }
]

export function applyGlassPreset(settings: AppearanceSettings, preset: GlassPreset): void {
  const before = settings.glass
  settings.glass = structuredClone({ global: preset.global, regions: preset.regions })
  // 预设只管颜色、模糊这些参数：材质（磨砂 / 液态）保持各区域现在看到的（跟随全局的区域按全局算，不用它存着的旧值）
  const keep = (style: GlassStyle, material: GlassStyle['material']): void => { if (material) style.material = material }
  keep(settings.glass.global, before.global.material)
  for (const key of Object.keys(settings.glass.regions) as GlassRegion[]) keep(settings.glass.regions[key], resolveGlassStyle(before, key).material)
  settings.picture.scrim = preset.scrim
}
