// Remote render and outputs design §7.3: the media scheme stays one handler on the default session, and the remote
// reader gets main's call to a Runtime where the downloads get theirs. Text pins: neither file can be loaded in a test.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const index = readFileSync(path.join(__dirname, '../index.ts'), 'utf8')
const ipc = readFileSync(path.join(__dirname, '../ipc.ts'), 'utf8')

describe('the media scheme', () => {
  it('is handled once, on the default session, through the router', () => {
    expect(index.match(/protocol\.handle\(MEDIA_SCHEME/g)).toHaveLength(1)
    expect(index).toMatch(/\n  protocol\.handle\(MEDIA_SCHEME, \(req\) =>\s+routeMediaRequest\(req, \{/)
    expect(index).not.toMatch(/(fromPartition\([^)]*\)|ses|session)\.protocol\.handle\(MEDIA_SCHEME/)
  })
  it('keeps the allowlist on the local reader and gives the remote reader nothing of this computer', () => {
    expect(index).toMatch(/local: \(r\) => handleMediaRequest\(r, \{ allowed: \(p\) => mediaAllowlist\.has\(p\) \}\),\s+remote: remoteMediaHandler\(\)/)
  })
  it('registers the remote call where the downloads take theirs, and never for this computer as the Runtime', () => {
    // Final review Important 1: the router would run a call for `local` on this computer's own Host
    expect(ipc).toMatch(
      /registerRemoteMediaCall\(\(runtimeId, cmd, args\) =>\s+isLocalRuntime\(runtimeId\) \? Promise\.resolve\(\{ status: 404, body: \{ code: 'RUNTIME_NOT_FOUND', error: 'this computer is not a remote Runtime' \} \}\) : orchRouter\.command\('', cmd, args, runtimeId\)\s+\)/
    )
    expect(ipc.indexOf('registerRemoteMediaCall(')).toBeGreaterThan(ipc.indexOf('registerServerDownloads(serverDownloads)'))
  })
})
