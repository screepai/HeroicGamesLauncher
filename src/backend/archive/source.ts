import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'

// A cleanup prompt can outlive a download. Bind it to the exact volume set
// and file identities seen before processing, not just the selected filename.
export async function archiveSourceSignature(paths: string[]): Promise<string> {
  const files = []
  for (const path of paths) {
    const info = await lstat(path, { bigint: true })
    if (!info.isFile()) throw new Error('Archive volume is not a regular file')
    files.push(
      [
        resolve(path),
        info.dev,
        info.ino,
        info.size,
        info.mtimeNs,
        info.ctimeNs
      ].map(String)
    )
  }
  return JSON.stringify(files)
}
