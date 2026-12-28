// The computers in the windows that make a Job and a Task (several-remotes design §17): there only when there is a choice, and
// what is picked goes with the command, with the accounts and the checks of the computer picked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '../../../core/types'
import type { Computer } from '../../../core/orchestration/computers'
import type { CommandReply, OrchDoor } from '../lib/orchDoor'
import { draw, elements, settle, unmount, type El } from '../lib/testHooks'

vi.mock('react', async (real) => ({ ...(await real<typeof import('react')>()), ...(await import('../lib/testHooks')).hooks }))
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))
vi.mock('../lib/agentProfiles', () => ({ useAgentProfiles: () => [] }))
const { NewRunModal } = await import('./NewRunModal')
const { NewTaskModal } = await import('./NewTaskModal')
const { CoordinatorField } = await import('./CoordinatorField')
const { ComputersField } = await import('./ComputersField')
const { TaskComputerField } = await import('./TaskComputerField')
const { TaskAccountsField, TaskChecksField } = await import('./TaskFields')

const ACCOUNTS: Account[] = [{ id: 'x1', label: 'me@home', configDir: '', color: '#000', createdAt: '', provider: 'claude' }]
const box: Computer = {
  runtimeId: 'rt_box', name: 'build-box', state: 'ready', accounts: [{ id: 'acc_9', label: 'Work', provider: 'codex', signedIn: true }], checks: [{ id: 'chk_7', name: 'test', type: 'npm' }]
}
let paired: Computer[]
let here: boolean
let refusal: CommandReply | null
const command = vi.fn(async (cmd: string, args: Record<string, unknown>): Promise<CommandReply> => {
  if (cmd !== 'computers-list') return refusal ?? { status: 200, body: { id: 'new_1' } }
  if (args.names === true) return { status: 200, body: { here, remotes: paired.map(({ runtimeId, name }) => ({ runtimeId, name, ...(args.job !== undefined ? { chosen: true } : {}) })) } }
  return { status: 200, body: { here, remotes: paired.filter((c) => c.runtimeId === args.computer) } }
})
const door = (runtimeId?: string): OrchDoor => ({ ...(runtimeId ? { runtimeId } : {}), projectKey: 'D:/p', readOnlyReason: null, command }) as unknown as OrchDoor
const find = (tree: unknown, type: unknown): El | undefined => elements(tree).find((el) => el.type === type)
const submit = (tree: unknown): El => elements(tree).find((el) => el.type === 'button' && el.props.className === 'primary')!
const change = (el: El | undefined, name: string, v: unknown): void => (el!.props[name] as (v: unknown) => void)(v)
const shown = async (f: () => unknown): Promise<unknown> => {
  draw(f)
  await settle()
  return draw(f)
}
const sent = async (f: () => unknown, cmd: string): Promise<Record<string, unknown> | undefined> => {
  ;(submit(draw(f)).props.onClick as () => void)()
  await settle()
  return command.mock.calls.find((c) => c[0] === cmd)?.[1]
}

beforeEach(() => {
  unmount()
  command.mockClear()
  paired = [box]
  here = true
  refusal = null
  vi.stubGlobal('window', { api: { settings: { getReviewerSettings: async () => ({ reviewers: [{ id: 'ext_gm', name: 'Gemini', command: 'gemini', args: [], preset: 'gemini' }], reviewBy: null }) } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NewRunModal', () => {
  const form = (d = door()) => () =>
    NewRunModal({ door: d, cwd: 'D:/p', projectFolderBusy: false, accounts: ACCOUNTS, agentCoordinators: true, chatCoordinators: false, onClose: () => {}, onCreated: () => {} } as unknown as Parameters<typeof NewRunModal>[0])
  const filled = async (f: () => unknown): Promise<unknown> => {
    const tree = await shown(f)
    change(elements(tree).find((el) => el.type === 'textarea'), 'onChange', { target: { value: 'ship it' } })
    change(find(draw(f), CoordinatorField), 'onChange', { kind: 'account', id: 'x1' })
    return draw(f)
  }

  it('asks for the computers once one is paired, this one ticked', async () => {
    const tree = await shown(form())
    expect(find(tree, ComputersField)!.props).toMatchObject({ picked: ['here'], computers: { rows: [{ name: 'build-box', offers: { state: 'ready' } }] } })
    unmount()
    paired = []
    expect(find(await shown(form()), ComputersField)).toBeUndefined()
    unmount()
    command.mockClear()
    expect(find(await shown(form(door('rt_far'))), ComputersField)).toBeUndefined()
    expect(command.mock.calls.filter((c) => c[0] === 'computers-list')).toEqual([])
  })

  it('makes a Job of this computer as it always did, and of others with their ids', async () => {
    const f = form()
    await filled(f)
    expect(await sent(f, 'run-create')).not.toHaveProperty('computers')
    unmount()
    command.mockClear()
    change(find(await filled(f), ComputersField), 'onPick', ['here', 'rt_box'])
    expect(await sent(f, 'run-create')).toMatchObject({ objective: 'ship it', computers: 'here,rt_box' })
  })

  it('makes none with no computer ticked', async () => {
    const f = form()
    change(find(await filled(f), ComputersField), 'onPick', [])
    expect(submit(draw(f)).props.disabled).toBe(true)
    expect(await sent(f, 'run-create')).toBeUndefined()
  })

  it('says why one that was ticked is not taken', async () => {
    const f = form()
    change(find(await filled(f), ComputersField), 'onPick', ['rt_box'])
    refusal = { status: 409, body: { error: 'build-box does not answer' } }
    await sent(f, 'run-create')
    expect(JSON.stringify(draw(f))).toContain('build-box does not answer')
  })
})

describe('NewTaskModal', () => {
  const form = (jobId?: string) => () =>
    NewTaskModal({ door: door(), runId: 'run_1', tasks: [], accounts: ACCOUNTS, runConfigs: [{ id: 'cfg_1', name: 'lint' }], ...(jobId ? { jobId } : {}), onClose: () => {}, onCreated: () => {} } as unknown as Parameters<typeof NewTaskModal>[0])
  const write = (f: () => unknown): void => {
    for (const el of elements(draw(f)).filter((x) => x.type === 'textarea' || (x.type === 'input' && x.props.type === 'text'))) change(el, 'onChange', { target: { value: 'do it' } })
  }

  it('asks nothing for a Job that runs on this computer alone', async () => {
    const f = form()
    const tree = await shown(f)
    expect(find(tree, TaskComputerField)).toBeUndefined()
    expect(find(tree, TaskAccountsField)!.props.accounts).toBe(ACCOUNTS)
    expect(command).not.toHaveBeenCalled()
  })

  it('has this computer first, with its accounts and checks as before', async () => {
    const f = form('job_1')
    // Not known yet: nothing to fill in that another computer might not have
    expect(find(draw(f), TaskAccountsField)).toBeUndefined()
    await settle()
    const tree = draw(f)
    expect(find(tree, TaskComputerField)!.props.value).toBe('here')
    expect(find(tree, TaskAccountsField)!.props.accounts).toBe(ACCOUNTS)
    write(f)
    change(find(draw(f), TaskAccountsField), 'onChange', ['x1'])
    expect(await sent(f, 'task-create')).not.toHaveProperty('on')
  })

  it('fills its fields from the computer picked, and sends the Task there', async () => {
    const f = form('job_1')
    let tree = await shown(f)
    change(find(tree, TaskAccountsField), 'onChange', ['x1'])
    change(find(tree, TaskChecksField), 'onChange', ['cfg_1'])
    const before = elements(draw(f)).filter((el) => el.type === 'select' || typeof el.type === 'function').length
    change(find(draw(f), TaskComputerField), 'onChange', 'rt_box')
    tree = draw(f)
    expect(find(tree, TaskAccountsField)!.props).toMatchObject({ on: 'build-box', value: [], accounts: [{ id: 'acc_9' }] })
    expect(find(tree, TaskChecksField)!.props).toMatchObject({ on: 'build-box', value: [], configs: [{ id: 'chk_7', name: 'test' }] })
    // The agents registered here are not there
    expect(elements(tree).filter((el) => el.type === 'select' || typeof el.type === 'function').length).toBeLessThan(before)
    write(f)
    change(find(draw(f), TaskAccountsField), 'onChange', ['acc_9'])
    change(find(draw(f), TaskChecksField), 'onChange', ['chk_7'])
    expect(await sent(f, 'task-create')).toMatchObject({ on: 'rt_box', account: 'acc_9', validate: 'chk_7' })
  })

  it('begins with the first there is when this computer is not one of them, and offers nothing while it does not answer', async () => {
    here = false
    paired = [{ ...box, state: 'offline', accounts: [], checks: [] }]
    const f = form('job_1')
    const tree = await shown(f)
    expect(find(tree, TaskComputerField)!.props.value).toBe('rt_box')
    expect(find(tree, TaskAccountsField)).toBeUndefined()
    write(f)
    expect(submit(draw(f)).props.disabled).toBe(true)
  })
})
