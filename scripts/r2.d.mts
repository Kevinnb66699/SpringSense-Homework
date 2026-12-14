export declare const R2_ENV: string[]
export declare function loadEnvLocal(file: string, env?: Record<string, string | undefined>): void
export declare function checkKey(key: string, prefix: string): string
export declare function curlQuote(v: string): string
export interface CurlResult {
  status: number
  headers: Record<string, string>
  body: Buffer
}
export declare function publicGet(url: string): CurlResult
export interface R2 {
  get(key: string): CurlResult & { etag: string | null }
  put(key: string, file: string, opts?: { contentType?: string; cacheControl?: string; ifNoneMatch?: string; ifMatch?: string }): { status: number; etag: string | null; body: Buffer }
  remove(key: string): number
}
export declare function createR2(opts: { bucket: string; prefix: string; env?: Record<string, string | undefined> }): R2
