/** Phase-locked 60 Hz: no extra paints on ProMotion, no catch-up burst after stalls. */
export const EFFECT_FRAME_MS = 1000 / 60
export class EffectClock {
  private next = 0
  reset(): void { this.next = 0 }
  ready(now: number): boolean {
    if (now + 1 < this.next) return false
    this.next = this.next && now - this.next < EFFECT_FRAME_MS
      ? this.next + EFFECT_FRAME_MS : now + EFFECT_FRAME_MS
    return true
  }
}
