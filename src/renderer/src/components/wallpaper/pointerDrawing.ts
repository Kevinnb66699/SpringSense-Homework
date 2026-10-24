// Adapted from dsh-wallpaper-engine src/fx-layer.js, Copyright (c) 2026 elysia395.
// MIT license: third-party/dsh-wallpaper-engine.LICENSE.
// Keep the original full-quality eight age bands; no adaptive reduction of effects.
import type { AppearanceSettings } from '@shared/wallpaper'
export interface TrailPoint { x: number; y: number; t: number; hue: number }
export interface ClickPoint { x: number; y: number; t0: number; seed: number; hue: number }
export interface PointerSettings {
  click: boolean; clickStyle: string; size: number; clickGlow: number
  trail: boolean; trailStyle: string; lifeMs: number; width: number; trailGlow: number
  colorMode: string; color: string; accent: string
}
export function pointerSettings(e: AppearanceSettings['effects'], accent: string): PointerSettings {
  return { click: e.click !== 'none', clickStyle: e.click, size: e.clickSize, clickGlow: e.clickGlow,
    trail: e.trail !== 'none', trailStyle: e.trail, lifeMs: e.trailLength, width: e.trailWidth,
    trailGlow: e.trailGlow, colorMode: e.colorMode, color: e.color, accent }
}
function effectColor(st: PointerSettings, hue: number, now: number): string {
  if (st.colorMode === 'custom') return st.color
  if (st.colorMode === 'rainbow') return `hsl(${(((hue + now / 12) % 360 + 360) % 360).toFixed(1)}, 92%, 66%)`
  return st.accent
}
function sparkAngle(seed: number, i: number): number {
  return i / 12 * Math.PI * 2 + ((seed * 9301 + i * 49297) % 233280) / 233280 * 0.6
}
export function drawTrail(g: CanvasRenderingContext2D, now: number, st: PointerSettings, fxTrail: TrailPoint[]) {
  if (!st.trail || fxTrail.length < 2) return;
  const life = st.lifeMs;
  const bands = 8;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (st.trailStyle === 'dust') {
    let acc = 0;
    // 星尘：按带分组，每带一次 fill（把该带所有圆点攒进一条路径）。
    const bucket: { r: TrailPoint[]; f: number; n: number }[] = [];
    for (let i = 1; i < fxTrail.length; i += 1) {
      const p = fxTrail[i];
      const prev = fxTrail[i - 1];
      acc += Math.abs(p.x - prev.x) + Math.abs(p.y - prev.y);
      if (acc < 10) continue;
      acc = 0;
      const f = 1 - (now - p.t) / life;
      if (f <= 0) continue;
      const bi = Math.min(bands - 1, Math.max(0, Math.floor((1 - f) * bands)));
      if (!bucket[bi]) bucket[bi] = { r: [], f: 0, n: 0 };
      bucket[bi].r.push(p);
      bucket[bi].f += f;
      bucket[bi].n += 1;
    }
    for (let bi = 0; bi < bucket.length; bi += 1) {
      const b = bucket[bi];
      if (!b) continue;
      const f = b.f / b.n;
      g.globalAlpha = Math.max(0, Math.min(1, f * f * 0.9));
      g.fillStyle = effectColor(st, b.r[0].hue, now);
      g.shadowColor = g.fillStyle;
      g.shadowBlur = st.trailGlow * f * 0.4;
      const rad = Math.max(0.6, st.width * (0.45 + f * 0.75));
      g.beginPath();
      for (let k = 0; k < b.r.length; k += 1) {
        const p = b.r[k];
        g.moveTo(p.x + rad, p.y);
        g.arc(p.x, p.y, rad, 0, Math.PI * 2);
      }
      g.fill();
    }
    return;
  }
  // 彗尾：按带分组，每带一条路径、一次 stroke。
  const bucket: { seg: TrailPoint[]; f: number; n: number; hue: number }[] = [];
  for (let i = 1; i < fxTrail.length; i += 1) {
    const a = fxTrail[i - 1];
    const b = fxTrail[i];
    const f = 1 - (now - b.t) / life;
    if (f <= 0) continue;
    const bi = Math.min(bands - 1, Math.max(0, Math.floor((1 - f) * bands)));
    if (!bucket[bi]) bucket[bi] = { seg: [], f: 0, n: 0, hue: b.hue };
    bucket[bi].seg.push(a, b);
    bucket[bi].f += f;
    bucket[bi].n += 1;
  }
  for (let bi = 0; bi < bucket.length; bi += 1) {
    const b = bucket[bi];
    if (!b) continue;
    const f = b.f / b.n;
    g.globalAlpha = Math.max(0, Math.min(1, f * f * 0.9));
    g.strokeStyle = effectColor(st, b.hue, now);
    g.shadowColor = g.strokeStyle;
    g.shadowBlur = st.trailGlow * f * 0.35;
    g.lineWidth = Math.max(0.4, st.width * (0.25 + f * 0.75));
    g.beginPath();
    for (let k = 0; k < b.seg.length; k += 2) {
      g.moveTo(b.seg[k].x, b.seg[k].y);
      g.lineTo(b.seg[k + 1].x, b.seg[k + 1].y);
    }
    g.stroke();
  }
}

export function clickLifetime(st: PointerSettings): number { return st.clickStyle === 'ripple' ? 520 : 900 }

/** Conservative CSS-pixel paint bounds, including the complete glow (no resolution reduction). */
export function pointerBounds(st: PointerSettings, trail: TrailPoint[], clicks: ClickPoint[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  const include = (x: number, y: number, padding: number): void => {
    left = Math.min(left, x - padding); top = Math.min(top, y - padding)
    right = Math.max(right, x + padding); bottom = Math.max(bottom, y + padding)
  }
  if (st.trail && trail.length > 1) for (const p of trail) include(p.x, p.y, st.width * 2 + st.trailGlow * 1.5 + 4)
  if (st.click) for (const p of clicks) include(p.x, p.y, st.size + st.clickGlow * 1.5 + 12)
  return Number.isFinite(left) ? { x: Math.floor(left), y: Math.floor(top), width: Math.ceil(right) - Math.floor(left), height: Math.ceil(bottom) - Math.floor(top) } : null
}

/** A quiet single ripple; sparks remain an explicit, independent choice. */
export function drawClicks(g: CanvasRenderingContext2D, now: number, st: PointerSettings, fxClicks: ClickPoint[]) {
  if (!st.click) return;
  g.lineCap = 'round';
  for (let ci = 0; ci < fxClicks.length; ci += 1) {
    const c = fxClicks[ci];
    const p = Math.min(1, Math.max(0, (now - c.t0) / 900));
    if (p >= 1) continue;
    const color = effectColor(st, c.hue, now);
    if (st.clickStyle !== 'spark') {
      const q = Math.min(1, Math.max(0, (now - c.t0) / 520))
      if (q < 1) {
        const fade = (1 - q) * (1 - q)
        g.strokeStyle = color
        g.shadowBlur = 0
        g.beginPath()
        g.arc(c.x, c.y, Math.max(0.5, st.size * .55 * (1 - Math.pow(1 - q, 3))), 0, Math.PI * 2)
        // Reuse one path for a subtle halo: no per-frame Gaussian shadow blur.
        if (st.clickGlow > 0) {
          g.globalAlpha = .1 * fade * st.clickGlow / 100
          g.lineWidth = 2 + st.clickGlow * .08
          g.stroke()
        }
        g.globalAlpha = .65 * fade
        g.lineWidth = Math.max(.7, 1.6 * (1 - q))
        g.stroke()
      }
    }
    if (st.clickStyle !== 'ripple') {
      const ease = 1 - Math.pow(1 - p, 3);
      const fade = (1 - p) * (1 - p);
      g.strokeStyle = color;
      g.shadowColor = color;
      g.shadowBlur = st.clickGlow * 0.35 * fade;
      g.lineWidth = Math.max(0.6, st.width * 0.7 * (1 - p));
      g.globalAlpha = 0.9 * fade;
      // ⚠️ 一簇火花合成**一条路径、只描一次**（issue #190）：这 12 条共享同一套 alpha /
      // 颜色 / 线宽 / 模糊（赋值本来就在循环外），逐条 stroke 等于白付 11 次高斯模糊。
      // 每条的火花角度 / 长度差异全部保留 —— 合并的是**绘制调用**，不是形状。
      g.beginPath();
      for (let i = 0; i < 12; i += 1) {
        const ang = sparkAngle(c.seed, i);
        // 每条飞多远略有差别（同一个 seed 定死）—— 等长会像一朵菊花，不等长才像火花。
        const reach = st.size * (0.45 + 0.55 * (((c.seed * 31 + i * 37) % 100) / 100)) * ease;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        g.moveTo(c.x + cos * reach * 0.7, c.y + sin * reach * 0.7);
        g.lineTo(c.x + cos * reach, c.y + sin * reach);
      }
      g.stroke();
      const flash = Math.max(0, 1 - p * 3); // 中心那一下白闪只在前 1/3 寿命里
      if (flash > 0) {
        g.globalAlpha = 0.75 * flash;
        g.fillStyle = '#ffffff';
        g.shadowColor = color;
        g.shadowBlur = st.clickGlow * 0.5 * flash;
        g.beginPath();
        g.arc(c.x, c.y, Math.max(0.5, st.width * 1.6 * flash + 1), 0, Math.PI * 2);
        g.fill();
      }
    }
  }
}
