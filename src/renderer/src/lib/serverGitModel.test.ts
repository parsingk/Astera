// Server Git writes (design Part 2): what the server Git view says and turns off, read from git-status, and which kind of
// failure a write answered.
import { describe, expect, it } from 'vitest'
import type { ServerGitStatus } from '../../../core/remote/serverGit'
import { commitBlock, credentialRemote, networkButtons, operationBand, writeFailureKind } from './serverGitModel'

const st = (over: Partial<ServerGitStatus> = {}): ServerGitStatus => ({
  branch: 'main',
  head: 'a'.repeat(40),
  upstream: 'origin/main',
  ahead: 1,
  behind: 0,
  entries: [],
  total: 0,
  operation: null,
  remotes: ['origin'],
  subfolder: false,
  outsideStaged: 0,
  outsideConflicts: 0,
  ...over,
})
const conflicted = { path: 'c.txt', index: 'conflicted' as const, worktree: 'conflicted' as const }

describe('writeFailureKind', () => {
  it('reads a missing credential from git words, a missing identity from the reason, and anything else as other', () => {
    for (const output of [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      'remote: Invalid username or password.\nfatal: Authentication failed for https://x/',
      'git@github.com: Permission denied (publickey).',
      'fatal: terminal prompts disabled',
    ])
      expect(writeFailureKind({ reason: 'failed', output }), output).toBe('credential')
    expect(writeFailureKind({ reason: 'identity', output: '' })).toBe('identity')
    expect(writeFailureKind({ reason: 'rejected', output: '! [rejected] main -> main (fetch first)' })).toBe('other')
  })
  // Remote short resources design §5.6: git's own words for a disk with no room
  it('reads a full disk from git’s words, whatever else git said and whatever the reason', () => {
    for (const output of [
      'error: unable to write file .git/objects/ab/cdef: No space left on device\nfatal: unable to write new index file',
      'fatal: sha1 file \'.git/objects/pack/tmp_pack_x\' write error: No space left on device',
      'error: copy-fd: write returned: No space left on device\nfatal: Authentication failed'
    ])
      expect(writeFailureKind({ reason: 'failed', output }), output).toBe('disk-full')
    expect(writeFailureKind({ reason: 'identity', output: 'error: No space left on device' })).toBe('disk-full')
    expect(writeFailureKind({ reason: 'failed', output: 'error: Disk quota exceeded' })).toBe('disk-full')
  })
})

describe('networkButtons', () => {
  it('turns pull off in a subfolder first, then with no branch, then with no upstream; push needs a branch and a place to go', () => {
    expect(networkButtons(st())).toEqual({ pull: null, push: null, behind: 0, ahead: 1 })
    expect(networkButtons(st({ subfolder: true }))).toMatchObject({ pull: 'subfolder', push: null })
    expect(networkButtons(st({ subfolder: true, branch: null }))).toMatchObject({ pull: 'subfolder', push: 'detached' })
    expect(networkButtons(st({ branch: null, upstream: null, ahead: null, behind: null }))).toEqual({ pull: 'detached', push: 'detached', behind: null, ahead: null })
    expect(networkButtons(st({ upstream: null, ahead: null, behind: null }))).toMatchObject({ pull: 'noUpstream', push: null })
    expect(networkButtons(st({ upstream: null, ahead: null, behind: null, remotes: ['origin', 'fork'] }))).toMatchObject({ pull: 'noUpstream', push: 'noUpstream' })
    expect(networkButtons(st({ upstream: null, ahead: null, behind: null, remotes: [] }))).toMatchObject({ push: 'noUpstream' })
  })
})

describe('commitBlock', () => {
  it('says why a commit is off, and nothing for a clean merge', () => {
    expect(commitBlock(st())).toBeNull()
    expect(commitBlock(st({ outsideStaged: 2 }))).toBe('outside')
    expect(commitBlock(st({ operation: { kind: 'rebase', branch: 'main', step: 1, total: 2 } }))).toBe('rebase')
    expect(commitBlock(st({ operation: { kind: 'cherryPick', commit: null, empty: false } }))).toBe('cherryPick')
    expect(commitBlock(st({ operation: { kind: 'revert', commit: null, empty: false } }))).toBe('revert')
    expect(commitBlock(st({ operation: { kind: 'merge' }, entries: [conflicted], total: 1 }))).toBe('conflicts')
    expect(commitBlock(st({ operation: { kind: 'merge' }, outsideConflicts: 1 }))).toBe('conflicts')
    expect(commitBlock(st({ operation: { kind: 'merge' } }))).toBeNull()
  })
})

describe('operationBand', () => {
  it('counts the conflicts in and outside the folder, and says a merge with none left can be committed', () => {
    expect(operationBand(st())).toBeNull()
    expect(operationBand(st({ operation: { kind: 'merge' }, entries: [conflicted], total: 1, outsideConflicts: 1 }))).toEqual({ kind: 'merge', conflicts: 2 })
    expect(operationBand(st({ operation: { kind: 'merge' }, outsideConflicts: 1 }))).toEqual({ kind: 'merge', conflicts: 1 })
    expect(operationBand(st({ operation: { kind: 'merge' } }))).toEqual({ kind: 'mergeReady' })
    expect(operationBand(st({ operation: { kind: 'rebase', branch: null, step: null, total: null } }))).toEqual({ kind: 'rebase' })
  })
})

describe('credentialRemote', () => {
  it("names the upstream's remote for pull and push, the only remote without one, and every remote for fetch", () => {
    expect(credentialRemote(st({ upstream: 'fork/main', remotes: ['origin', 'fork'] }), 'push')).toBe('fork')
    expect(credentialRemote(st({ upstream: null }), 'pull')).toBe('origin')
    expect(credentialRemote(st({ remotes: ['origin', 'fork'] }), 'fetch')).toBe('origin, fork')
  })
  // Real check: a fetch of every remote that one of them refused named both, though the other had answered
  it('names only the remotes a fetch says it could not fetch, in any letter case git writes it', () => {
    const out = "Fetching origin\nFetching web\nfatal: could not read Username for 'http://127.0.0.1:18089': terminal prompts disabled\nerror: Could not fetch web\n"
    expect(credentialRemote(st({ remotes: ['origin', 'web'] }), 'fetch', out)).toBe('web')
    expect(credentialRemote(st({ remotes: ['origin', 'web', 'b'] }), 'fetch', 'error: could not fetch web\nerror: could not fetch b')).toBe('web, b')
    // A name git printed that is not a remote here is not trusted
    expect(credentialRemote(st({ remotes: ['origin', 'web'] }), 'fetch', 'error: could not fetch other')).toBe('origin, web')
  })
})
