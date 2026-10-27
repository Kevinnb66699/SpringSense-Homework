import type { IncomingMessage, ServerResponse } from 'node:http'

export interface RelayLimits {
  model: string
  upstream: string
  deviceDaily: number
  ipDaily: number
  ipPerMinute: number
  ipDailyTokens: number
  globalDailyTokens: number
  maxConcurrent: number
  maxBodyBytes: number
  maxInputChars: number
  maxMessages: number
  minTokens: number
  maxTokens: number
  upstreamTimeoutMs: number
  maxTracked: number
}

export declare const DEFAULTS: RelayLimits
export declare function beijingDay(ms: number): string
export declare function upstreamBody(raw: unknown, limits?: RelayLimits): { body: Record<string, unknown>; chars: number }
export declare function createRelay(
  opts: { apiKey: string | undefined; fetch?: typeof fetch; now?: () => number; statePath?: string | null; log?: (line: string) => void } & Partial<RelayLimits>
): {
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  flush(): void
  close(): void
  stats(): { day: string; tokens: number; requests: number; devices: number; ips: number; reserved: number; active: number; reading: number }
  limits: RelayLimits
}
