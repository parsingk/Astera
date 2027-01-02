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
      /registerRemoteMediaCall\(\(runtimeId, cmd, args\) =>\s+cmd === 'tasks-media-chunk'\s+\? taskMedia\(runtimeId, args\)\s+: isLocalRuntime\(runtimeId\)\s+\? Promise\.resolve\(\{ status: 404, body: \{ code: 'RUNTIME_NOT_FOUND', error: 'this computer is not a remote Runtime' \} \}\)\s+: orchRouter\.command\('', cmd, args, runtimeId\)\s+\)/
    )
    expect(ipc.indexOf('registerRemoteMediaCall(')).toBeGreaterThan(ipc.indexOf('registerServerDownloads(serverDownloads)'))
  })
})

describe('a Task’s file for the viewer and a download', () => {
  it('is asked of another computer only: a Run’s Runtime, or the Host of this one when the Task ran elsewhere', () => {
    expect(ipc).toMatch(
      /const taskMedia = [\s\S]{0,200}!isLocalRuntime\(runtimeId\)\s+\? orchRouter\.command\('', 'tasks-media-chunk', args, runtimeId\)\s+: orch && mediaIsAway\(orch\.deps\.getState\(\), 'tasks-media-chunk', args\)\s+\? hostComputers\('tasks-media-chunk', args\)\s+: Promise\.resolve\(\{ status: 404/
    )
    expect(ipc).toMatch(/ipcMain\.handle\('media\.task', /)
  })
  it('is listed with its length and size where this app answers for its own Runs, as where the Host does', () => {
    expect(ipc).toMatch(/const mediaProbe = createMediaProbe\(\{ find: \(\) => findFfprobe\(/)
    expect(ipc).toMatch(/resultFiles: createResultFiles\(\{ probe: \(real\) => mediaProbe\.probe\(real\) \}\)/)
  })
})
