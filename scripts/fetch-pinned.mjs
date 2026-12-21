// A download pinned to its SHA-256, kept under build/.cache: shared by the Windows Host runtime (host-runtime.mjs) and
// the Linux Host package (host-package-linux.mjs), which ship the same pinned Node.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Downloads once and keeps it under `cacheDir`, so a rebuild does not refetch it. The hash is verified on the cached
 *  copy too — a truncated download must not survive as a "cache hit". The pin is the trust anchor, never a checksum
 *  list that arrives over the same channel as the file. */
export async function fetchPinned({ url, sha256, cache }, cacheDir, label) {
  const cached = join(cacheDir, cache)
  if (existsSync(cached)) {
    const have = createHash('sha256').update(readFileSync(cached)).digest('hex')
    if (have === sha256) return readFileSync(cached)
    console.log(`${label}: cached ${cache} does not match its pin — refetching`)
    rmSync(cached, { force: true })
  }
  console.log(`${label}: fetching ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const have = createHash('sha256').update(buf).digest('hex')
  if (have !== sha256) {
    throw new Error(`${url} does not match its pinned hash.\n  expected ${sha256}\n  got      ${have}`)
  }
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(cached, buf)
  return buf
}
