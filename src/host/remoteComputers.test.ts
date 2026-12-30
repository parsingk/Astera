import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRemoteComputers } from './remoteComputers'
import type { PairedComputer } from './remoteLinks'
import { RemoteError } from '../core/remote/client'
import { removeFixture } from '../core/testFixtures'
import { gitSync, makeRepo, tempDir } from '../core/worktrees/testRepo'

const ACCOUNTS = [{ id: 'a1', label: 'work', provider: 'claude' as const, signedIn: true }]
const CHECKS = [{ id: 'seed:npm:test', name: 'npm test', type: 'npm' }]
let root: string, first: string, second: string
let pairing: PairedComputer, answer: unknown, asked: { cmd: string; args: Record<string, unknown> }[], logs: string[]
beforeEach(async () => {
  root = await makeRepo('astera-computers-')
  first = gitSync(root, ['rev-parse', 'HEAD'])
  gitSync(root, ['commit', '-q', '--allow-empty', '-m', 'second'])
  second = gitSync(root, ['rev-parse', 'HEAD'])
  pairing = { runtimeId: 'rt_box', name: 'build-box', permission: 'full-control', disconnected: false, version: '1.5.12', os: 'linux', capabilities: ['remote.placements'] }
  answer = { status: 200, body: { accounts: ACCOUNTS, projects: [] } }
  asked = []
  logs = []
}, 60_000)
afterEach(() => removeFixture(root))
const computers = () =>
  createRemoteComputers({
    links: {
      paired: async () => [pairing],
      call: async (_id, cmd, args) => {
        asked.push({ cmd, args })
        return (await answer) as RemoteError
      }
    },
    keptByApp: () => false,
    log: (m) => void logs.push(m),
    answerMs: 50
  })
const project = (projectId: string, commits: string[]) => ({ projectId, name: `${projectId} name`, path: `~/${projectId}`, commits, checks: projectId === 'near' ? CHECKS : [] })

describe('what a paired computer offers a Job', { timeout: 60_000 }, () => {
  it('is the clone nearest to this one, with its run configurations and the computer’s accounts', async () => {
    answer = { status: 200, body: { accounts: ACCOUNTS, projects: [project('far', [first]), project('near', [second, first]), project('twin', [second])] } }
    expect(await computers().read(root, 'rt_box')).toEqual({
      runtimeId: 'rt_box', name: 'build-box', os: 'linux', state: 'ready', version: '1.5.12', project: { id: 'near', name: 'near name', path: '~/near' }, accounts: ACCOUNTS, checks: CHECKS
    })
    expect(asked).toEqual([{ cmd: 'placements-match', args: { commits: [second, first], choices: true } }])
  })

  it('is the project the Job has chosen there, though another is nearer, and the nearest once that one is gone', async () => {
    answer = { status: 200, body: { accounts: ACCOUNTS, projects: [project('far', [first]), project('near', [second])] } }
    expect(await computers().read(root, 'rt_box', 'far')).toMatchObject({ state: 'ready', project: { id: 'far' } })
    // Taken out of Astera there and added anew it has another id, and the work goes to it all the same (exec/remoteWork.ts)
    expect(await computers().read(root, 'rt_box', 'removed')).toMatchObject({ state: 'ready', project: { id: 'near' }, checks: CHECKS })
  })

  it.each<[string, () => void, Record<string, unknown>]>([
    ['no-repo with no such repository', () => {}, { state: 'no-repo' }],
    ['offline when it does not answer in time', () => (answer = new Promise(() => {})), { state: 'offline' }],
    ['offline with why, when it took the pairing back', () => (answer = new RemoteError('RUNTIME_AUTH_FAILED', 'no')), { state: 'offline', code: 'RUNTIME_AUTH_FAILED' }],
    ['offline when it failed', () => (answer = { status: 500, body: { error: 'disk' } }), { state: 'offline' }],
    ['read-only when it may only be read', () => (pairing.permission = 'read-only'), { state: 'read-only' }],
    ['old when it knows nothing of this', () => ((pairing.capabilities = ['remote.run']), (answer = { status: 403, body: {} })), { state: 'old', version: '1.5.12' }],
    ['old before it ever said what it can do', () => delete pairing.capabilities, { state: 'old' }]
  ])('is %s', async (_what, given, row) => {
    given()
    expect(await computers().read(root, 'rt_box')).toMatchObject({ name: 'build-box', accounts: [], checks: [], ...row })
  })

  it('is asked nothing when the person disconnected it, and is nothing once the pairing is gone', async () => {
    pairing.disconnected = true
    expect(await computers().read(root, 'rt_box')).toMatchObject({ state: 'offline', code: 'RUNTIME_DISCONNECTED' })
    expect(asked).toEqual([])
    expect(await computers().read(root, 'rt_gone')).toBeNull()
    expect(await computers().paired()).toEqual([{ runtimeId: 'rt_box', name: 'build-box' }])
  })

  it('cannot be told in a folder with no commit', async () => {
    const bare = await tempDir('astera-computers-none-')
    try {
      await expect(computers().read(bare, 'rt_box')).rejects.toThrow()
    } finally {
      await removeFixture(bare)
    }
  })
})

describe('what a Task made on a paired computer', () => {
  const work = { key: 'plc_1', runtimeId: 'rt_box', computer: 'its old name' }
  const media = () => computers().media(work, 'placements-media-chunk', { file: 'a.mp4', offset: 0 })
  it('is asked of it by the work’s key, and its answer passed on', async () => {
    pairing.capabilities = ['remote.placements', 'remote.task-media']
    answer = { status: 409, body: { error: 'again', code: 'FILE_REPLACED' } }
    expect(await media()).toEqual(answer)
    expect(asked).toEqual([{ cmd: 'placements-media-chunk', args: { key: 'plc_1', file: 'a.mp4', offset: 0 } }])
  })
  it.each<[string, () => void]>([
    ['does not answer in time', () => (answer = new Promise(() => {}))],
    ['cannot be reached', () => (answer = new RemoteError('RUNTIME_OFFLINE', 'no'))]
  ])('names the computer that %s', async (_what, given) => {
    given()
    expect(await media()).toMatchObject({ status: 503, body: { code: 'RUNTIME_OFFLINE', on: 'build-box' } })
  })
  it('names one whose Astera is from before this, and one whose pairing is gone', async () => {
    answer = { status: 403, body: { error: 'placements-media-chunk is not available to a remote controller', code: 'RUNTIME_PERMISSION_DENIED' } }
    expect(await media()).toMatchObject({ status: 501, body: { code: 'NOT_OFFERED', on: 'build-box' } })
    pairing = { ...pairing, runtimeId: 'rt_other', name: 'other' }
    answer = new RemoteError('RUNTIME_NOT_FOUND', 'no')
    expect(await media()).toMatchObject({ status: 503, body: { on: 'its old name' } })
  })
})
