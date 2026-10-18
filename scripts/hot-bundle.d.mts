export interface BundleSourceFile {
  path: string
  data: Buffer
}
export declare function collectFiles(outDir: string): BundleSourceFile[]
export declare function unknownRequires(files: BundleSourceFile[], dependencies: Record<string, string> | undefined): string[]
export declare function packBundle(opts: {
  files: BundleSourceFile[]
  version: string
  shell: string
  notes?: string | null
  installer?: { version: string; url: string } | null
  privateKey: string | import('node:crypto').KeyObject
  publishedAt?: string
}): { latest: { manifest: string; signature: string }; bundle: Buffer; bundlePath: string }
