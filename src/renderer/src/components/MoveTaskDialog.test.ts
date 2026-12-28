// The question before a Task is started over on another computer (several-remotes design §12, §17), and the window that changes
// the computers of a Job: what each says and what it sends.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account, JobTask } from '../../../core/types'
import type { Computer } from '../../../core/orchestration/computers'
import type { CommandReply, OrchDoor } from '../lib/orchDoor'
import { draw, elements, settle, unmount, type El } from '../lib/testHooks'

vi.mock('react', async (real) => ({ ...(await real<typeof import('react')>()), ...(await import('../lib/testHooks')).hooks }))
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))
vi.mock('../lib/dialogFocus', () => ({ useDialogFocus: () => {} }))
const { MoveTaskDialog } = await import('./MoveTaskDialog')
const { JobComputersDialog } = await import('./JobComputersDialog')
const { TaskComputerField } = await import('./TaskComputerField')
const { TaskAccountsField, TaskChecksField } = await import('./TaskFields')
const { ComputersField } = await import('./ComputersField')

const computer = (over: Partial<Computer>): Computer => ({ runtimeId: 'rt_box', name: 'build-box', state: 'ready', accounts: [{ id: 'acc_9', label: 'Work', provider: 'codex', signedIn: true }], checks: [], ...over })
const COMPUTERS: Computer[] = [
  computer({ checks: [{ id: 'chk_7', name: 'test', type: 'npm' }, { id: 'chk_8', name: 'build', type: 'npm' }] }),
  computer({ runtimeId: 'rt_mac', name: 'mac-mini', state: 'offline', accounts: [] })
]
const HERE_ACCOUNT: Account = { id: 'acc_1', label: 'me', configDir: '', color: '#000', createdAt: '', provider: 'claude' }
const lost: JobTask = { id: 'tsk_1', title: 'Parser', status: 'dispatched', deps: [], openGates: 0, computer: { name: 'mac-mini', runtimeId: 'rt_mac', provider: 'claude', checks: ['test', 'lint'], lost: { at: '2026-12-28T05:06:00.000Z' }, movable: true } } as unknown as JobTask

let answers: Record<string, CommandReply>
let command: ReturnType<typeof vi.fn<(cmd: string, args: Record<string, unknown>) => Promise<CommandReply>>>
const onClose = vi.fn()
beforeEach(() => {
  unmount()
  onClose.mockReset()
  answers = {}
  command = vi.fn(async (cmd, args) => {
    if (answers[cmd]) return answers[cmd]
    if (cmd !== 'computers-list') return { status: 200, body: {} }
    if (args.names === true) return { status: 200, body: { here: true, remotes: COMPUTERS.map(({ runtimeId, name }) => ({ runtimeId, name, chosen: true })) } }
    return { status: 200, body: { here: true, remotes: COMPUTERS.filter((c) => c.runtimeId === args.computer) } }
  })
})
const door = { projectKey: 'D:/p', readOnlyReason: null, command: (cmd: string, args: Record<string, unknown>) => command(cmd, args) } as unknown as OrchDoor
const find = (tree: unknown, type: unknown): El | undefined => elements(tree).find((el) => el.type === type)
const primary = (tree: unknown): El => elements(tree).find((el) => el.props.className === 'primary')!
const words = (tree: unknown): string => JSON.stringify(elements(tree).filter((el) => el.type === 'p').map((el) => el.props.children))
const press = async (tree: unknown): Promise<void> => {
  ;(primary(tree).props.onClick as () => void)()
  await settle()
}
const change = (el: El | undefined, name: string, v: unknown): void => (el!.props[name] as (v: unknown) => void)(v)

describe('MoveTaskDialog', () => {
  const open = (task: JobTask = lost) => () => MoveTaskDialog({ door, jobId: 'job_1', task, accounts: [HERE_ACCOUNT], runConfigs: [{ id: 'cfg_1', name: 'test' }], onClose })
  const shown = async (f: () => unknown): Promise<unknown> => {
    draw(f)
    await settle()
    return draw(f)
  }

  it('says the lost computer’s result is not taken any more, and offers the others of the Job', async () => {
    const tree = await shown(open())
    expect(words(tree)).toContain('jobs.move.body')
    expect(words(tree)).toContain('jobs.move.lost')
    expect(words(tree)).toContain('mac-mini')
    expect(find(tree, TaskComputerField)!.props).toMatchObject({ value: 'here', without: 'rt_mac' })
    // One that stopped where it was has no result to come
    unmount()
    expect(words(await shown(open({ ...lost, computer: { ...lost.computer, lost: undefined } })))).not.toContain('jobs.move.lost')
    // Nor has one that was not started there
    unmount()
    expect(words(await shown(open({ ...lost, status: 'ready', computer: { ...lost.computer, lost: { at: '2026-12-28T05:06:00.000Z', unsent: true } } })))).not.toContain('jobs.move.lost')
  })

  it('fills in the checks it had by their names there, and says the one that is not', async () => {
    const f = open()
    await shown(f)
    change(find(draw(f), TaskComputerField), 'onChange', 'rt_box')
    let tree = draw(f)
    expect(find(tree, TaskAccountsField)!.props).toMatchObject({ on: 'build-box', accounts: [{ id: 'acc_9', provider: 'codex' }], value: [] })
    expect(find(tree, TaskChecksField)!.props).toMatchObject({ on: 'build-box', value: ['chk_7'] })
    expect(JSON.stringify(find(tree, TaskChecksField)!.props.children)).toContain('jobs.move.noCheck{\\"name\\":\\"build-box\\",\\"check\\":\\"lint\\"}')
    // Nobody works it until an account is picked
    expect(primary(tree).props.disabled).toBe(true)
    change(find(tree, TaskAccountsField), 'onChange', ['acc_9'])
    tree = draw(f)
    expect(primary(tree).props.disabled).toBe(false)
    await press(tree)
    expect(command).toHaveBeenLastCalledWith('tasks-move', { task: 'tsk_1', on: 'rt_box', account: 'acc_9', validate: 'chk_7' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('sends that no check is wanted when none is left, and stays with the reason when refused', async () => {
    const f = open()
    let tree = await shown(f)
    expect(find(tree, TaskChecksField)!.props.value).toEqual(['cfg_1'])
    change(find(tree, TaskAccountsField), 'onChange', ['acc_1'])
    change(find(tree, TaskChecksField), 'onChange', [])
    answers['tasks-move'] = { status: 409, body: { error: 'build-box still works on it' } }
    await press(draw(f))
    expect(command).toHaveBeenLastCalledWith('tasks-move', { task: 'tsk_1', on: 'here', account: 'acc_1', validate: 'none' })
    tree = draw(f)
    expect(words(tree)).toContain('build-box still works on it')
    expect(primary(tree).props.disabled).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('takes a Task from this computer with the checks it has here', async () => {
    answers['tasks-get'] = { status: 200, body: { validation: { checks: [{ configId: 'cfg_1' }, { configId: 'plugin:x' }] } } }
    const tree = await shown(open({ ...lost, computer: { movable: true } }))
    expect(find(tree, TaskComputerField)!.props).toMatchObject({ value: 'rt_box', without: 'here' })
    expect(find(tree, TaskChecksField)!.props.value).toEqual(['chk_7'])
    expect(JSON.stringify(find(tree, TaskChecksField)!.props.children)).toContain('plugin:x')
  })

  it('leaves the checks out when the ones it had cannot be read, so that they go with it by name', async () => {
    for (const failing of [{ status: 500, body: { error: 'x' } }, null]) {
      unmount()
      command.mockClear()
      const answer = command.getMockImplementation()!
      command.mockImplementation(async (cmd, args) => {
        if (cmd !== 'tasks-get') return await answer(cmd, args)
        if (!failing) throw new Error('gone')
        return failing
      })
      const f = open({ ...lost, computer: { movable: true } })
      let tree = await shown(f)
      expect(find(tree, TaskChecksField)).toBeUndefined()
      change(find(tree, TaskAccountsField), 'onChange', ['acc_9'])
      tree = draw(f)
      expect(primary(tree).props.disabled).toBe(false)
      await press(tree)
      expect(command).toHaveBeenLastCalledWith('tasks-move', { task: 'tsk_1', on: 'rt_box', account: 'acc_9' })
    }
  })

  it('offers nothing to fill in on one that does not answer', async () => {
    const f = open({ ...lost, computer: { movable: true } })
    await shown(f)
    change(find(draw(f), TaskComputerField), 'onChange', 'rt_mac')
    const tree = draw(f)
    expect(find(tree, TaskAccountsField)).toBeUndefined()
    expect(find(tree, TaskChecksField)).toBeUndefined()
    expect(primary(tree).props.disabled).toBe(true)
  })
})

describe('JobComputersDialog', () => {
  const open = () => JobComputersDialog({ door, jobId: 'job_1', onClose })
  const shown = async (): Promise<unknown> => {
    draw(open)
    await settle()
    return draw(open)
  }

  it('has the Job’s own ticked, and saves another choice of them', async () => {
    let tree = await shown()
    expect(find(tree, ComputersField)!.props.picked).toEqual(['here', 'rt_box', 'rt_mac'])
    expect(primary(tree).props.disabled).toBe(true)
    change(find(tree, ComputersField), 'onPick', ['here', 'rt_box'])
    tree = draw(open)
    expect(primary(tree).props.disabled).toBe(false)
    await press(tree)
    expect(command).toHaveBeenLastCalledWith('jobs-computers', { job: 'job_1', set: 'here,rt_box' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([['rt_mac', 'mac-mini'], ['here', 'jobs.runtime.local']])('names %s when it still has Tasks to run', async (id, name) => {
    const tree = await shown()
    answers['jobs-computers'] = { status: 409, body: { error: 'e', computer: id, tasks: ['tsk_1'] } }
    change(find(tree, ComputersField), 'onPick', ['rt_box'])
    await press(draw(open))
    expect(words(draw(open))).toContain(`jobs.computers.inUse{\\"name\\":\\"${name}\\"}`)
    expect(onClose).not.toHaveBeenCalled()
  })

  // Saved as it looked then, the Job would lose every other computer it has
  it('has nothing to save when who there is could not be read', async () => {
    answers['computers-list'] = { status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'not running' } }
    const tree = await shown()
    expect(find(tree, ComputersField)).toBeUndefined()
    expect(primary(tree).props.disabled).toBe(true)
  })
})
