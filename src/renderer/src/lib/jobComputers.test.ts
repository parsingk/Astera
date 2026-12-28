// The computers of a Job as its windows read them (several-remotes design §17): who there is at once, then what each offers.
import { describe, expect, it, vi } from 'vitest'
import type { Computer } from '../../../core/orchestration/computers'
import { accountsOn, checksOn, readComputers, type JobComputers } from './jobComputers'
import type { CommandReply } from './orchDoor'
import { settle } from './testHooks'

const box: Computer = {
  runtimeId: 'rt_box', name: 'build-box', state: 'ready', version: '1.5.12', project: { id: 'prj_1', name: 'app', path: '~/app' },
  accounts: [{ id: 'acc_1', label: 'Work', provider: 'codex', signedIn: true }, { id: 'acc_2', label: 'Old', provider: 'claude', signedIn: false }],
  checks: [{ id: 'chk_1', name: 'test', type: 'npm' }, { id: 'chk_2', name: 'all', type: 'compound' }]
}
const named = { here: true, remotes: [{ runtimeId: 'rt_box', name: 'build-box', chosen: true }, { runtimeId: 'rt_mac', name: 'mac-mini' }] }
const ok = (body: unknown): CommandReply => ({ status: 200, body })

describe('readComputers', () => {
  it('shows who there is before any of them answered, and each as it does', async () => {
    const answers: Record<string, (r: CommandReply) => void> = {}
    const command = vi.fn(async (_cmd: string, args: Record<string, unknown>): Promise<CommandReply> => (args.names === true ? ok(named) : new Promise((r) => (answers[args.computer as string] = r))))
    const seen: JobComputers[] = []
    const done = readComputers(command, { cwd: '/p' }, false, (c) => void seen.push(c))
    await settle()
    expect(command.mock.calls).toEqual([
      ['computers-list', { cwd: '/p', names: true }],
      ['computers-list', { cwd: '/p', computer: 'rt_box' }],
      ['computers-list', { cwd: '/p', computer: 'rt_mac' }]
    ])
    expect(seen).toEqual([{ here: true, rows: [{ runtimeId: 'rt_box', name: 'build-box', chosen: true, offers: null }, { runtimeId: 'rt_mac', name: 'mac-mini', chosen: false, offers: null }] }])
    answers.rt_mac(ok({ here: true, remotes: [{ ...box, runtimeId: 'rt_mac', name: 'mac-mini', state: 'offline' }] }))
    await settle()
    expect(seen.at(-1)!.rows.map((r) => r.offers?.state)).toEqual([undefined, 'offline'])
    answers.rt_box(ok({ here: true, remotes: [box] }))
    await done
    expect(seen.at(-1)!.rows.map((r) => r.offers?.state)).toEqual(['ready', 'offline'])
  })

  it('asks only the ones a Job has, when that is what is chosen from', async () => {
    const command = vi.fn(async (_cmd: string, args: Record<string, unknown>) => (args.names === true ? ok(named) : ok({ remotes: [box] })))
    let last: JobComputers | null = null
    await readComputers(command, { job: 'job_1' }, true, (c) => void (last = c))
    expect(command.mock.calls.map((c) => c[1])).toEqual([{ job: 'job_1', names: true }, { job: 'job_1', computer: 'rt_box' }])
    expect(last!.rows.map((r) => r.name)).toEqual(['build-box'])
  })

  it('has none, and the answer, when the Host cannot say who there is', async () => {
    const seen: JobComputers[] = []
    await readComputers(async () => ({ status: 409, body: { code: 'HOST_NOT_RUNNING' } }), { cwd: '/p' }, false, (c) => void seen.push(c))
    await readComputers(() => Promise.reject(new Error('ipc')), { cwd: '/p' }, false, (c) => void seen.push(c))
    expect(seen).toEqual([
      { here: true, rows: [], refused: { status: 409, body: { code: 'HOST_NOT_RUNNING' } } },
      { here: true, rows: [], refused: { status: 0, body: null } }
    ])
  })

  // A repository with no commit has nothing in common with any other; a Host that went away says nothing of the computer
  it('says of one that could not be asked what is known of it', async () => {
    const read = async (r: CommandReply) => {
      let last: JobComputers | null = null
      await readComputers(async (_c, args) => (args.names === true ? ok({ here: true, remotes: [named.remotes[0]] }) : r), { cwd: '/p' }, false, (c) => void (last = c))
      return last!.rows[0].offers
    }
    expect(await read({ status: 409, body: { error: 'has none to compare' } })).toMatchObject({ name: 'build-box', state: 'no-repo', accounts: [], checks: [] })
    expect(await read({ status: 504, body: { code: 'TIMEOUT' } })).toMatchObject({ state: 'offline' })
    // The pairing was removed in between
    expect(await read(ok({ here: true, remotes: [] }))).toMatchObject({ state: 'offline' })
  })
})

describe('what a computer offers a Task', () => {
  it('is its accounts that are signed in, and its run configurations that have a command of their own', () => {
    expect(accountsOn(box)).toEqual([expect.objectContaining({ id: 'acc_1', label: 'Work', provider: 'codex' })])
    expect(checksOn(box)).toEqual([{ id: 'chk_1', name: 'test' }])
  })
})
