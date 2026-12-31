import { describe, expect, it } from 'vitest'
import type { ControllerPrincipal } from './orchProtocol'
import type { PhoneGrant } from '../remote/phoneGrant'
import { CONTROLLER_CONTROL_COMMANDS, CONTROLLER_FULL_READS, CONTROLLER_READ_COMMANDS, controllerRefusal } from './controllerGate'
import { PHONE_CLOSED, PHONE_COMMANDS, phoneRefusal } from './phoneGate'

const all: PhoneGrant = { actions: ['reply', 'approve', 'control', 'start'], projects: ['p1'], namesOnly: false }
const seeOnly: PhoneGrant = { ...all, actions: [] }
const code = (r: ReturnType<typeof phoneRefusal>): unknown => r && [r.status, r.body.code]

describe('the phone’s table', () => {
  it('says of every command a paired computer may send whether a phone may', () => {
    const computers = [...CONTROLLER_READ_COMMANDS, ...CONTROLLER_FULL_READS, ...CONTROLLER_CONTROL_COMMANDS]
    const open = new Set(Object.keys(PHONE_COMMANDS))
    const closed = new Set<string>(PHONE_CLOSED)
    // A command added for computers is named here until somebody decides about phones
    expect(computers.filter((c) => !open.has(c) && !closed.has(c))).toEqual([])
    expect([...open].filter((c) => closed.has(c))).toEqual([])
    expect(PHONE_CLOSED.length).toBe(closed.size)
  })
  it('opens nothing that types into a terminal, reads a whole file or writes one', () => {
    for (const c of ['sessions-input', 'sessions-resize', 'terminals-open', 'files-read', 'files-list', 'files-write', 'git-push', 'state-get', 'sessions-read', 'accounts-list', 'run-configs-set', 'runtime-stop-all'])
      expect(PHONE_COMMANDS, c).not.toHaveProperty(c)
  })
})

describe('phoneRefusal', () => {
  it('lets a phone see names and states whatever it was allowed', () => {
    expect(phoneRefusal('jobs-list', {}, seeOnly)).toBeNull()
    expect(phoneRefusal('jobs-list', {}, { ...seeOnly, namesOnly: true })).toBeNull()
    // The list of a conversation's models is asked of its CLI: that is the conversation's, which it does not read
    expect(code(phoneRefusal('sessions-models', { id: 's' }, { ...seeOnly, namesOnly: true }))).toEqual([403, 'NAMES_ONLY'])
    expect(phoneRefusal('runs-diff', { id: 'r', file: 'f' }, seeOnly)).toBeNull()
  })
  it('refuses a command that is closed to it', () => {
    for (const c of PHONE_CLOSED) expect(code(phoneRefusal(c, {}, all)), c).toEqual([403, 'PHONE_NOT_ALLOWED'])
  })
  it('says of a command nobody here knows that this Astera has it not, and of a name that every object has', () => {
    for (const c of ['activity-later', 'constructor', '__proto__', 'toString', '']) expect(code(phoneRefusal(c, {}, all)), c).toEqual([501, undefined])
  })
  it('refuses an argument its row does not name, and says which', () => {
    const r = phoneRefusal('sessions-create', { project: 'p1', cwd: 'D:/elsewhere' }, all)
    expect(r?.status).toBe(400)
    expect(r?.body.error).toContain('cwd')
    expect(phoneRefusal('sessions-create', { project: 'p1', bypassPermissions: true }, all)?.body.error).toContain('bypassPermissions')
    expect(phoneRefusal('sessions-send', { id: 's', text: 't', noEnter: true }, all)?.status).toBe(400)
    // Named even when it carries nothing
    expect(phoneRefusal('jobs-get', { id: 'j', cwd: undefined }, all)?.status).toBe(400)
  })
  it('refuses an action that is not switched on for this phone', () => {
    const asked = { reply: 'sessions-send', approve: 'questions-answer', control: 'runs-stop', start: 'jobs-run' } as const
    for (const [action, cmd] of Object.entries(asked)) {
      const without = { ...all, actions: all.actions.filter((a) => a !== action) }
      expect(code(phoneRefusal(cmd, { id: 'x' }, without)), cmd).toEqual([403, 'PHONE_NOT_ALLOWED'])
      expect(phoneRefusal(cmd, { id: 'x' }, { ...seeOnly, actions: [action as 'reply'] }), cmd).toBeNull()
    }
  })
  it('sends a Task back to its agent with leave to reply, and has its checks run again with leave to control', () => {
    const ask = { task: 't', instruction: 'the empty case too' }
    expect(phoneRefusal('tasks-revise', ask, { ...seeOnly, actions: ['reply'] })).toBeNull()
    expect(code(phoneRefusal('tasks-revise', ask, { ...all, actions: ['approve', 'control', 'start'] }))).toEqual([403, 'PHONE_NOT_ALLOWED'])
    expect(phoneRefusal('tasks-recheck', { task: 't' }, { ...seeOnly, actions: ['control'] })).toBeNull()
    expect(code(phoneRefusal('tasks-recheck', { task: 't' }, { ...all, actions: ['reply', 'approve', 'start'] }))).toEqual([403, 'PHONE_NOT_ALLOWED'])
    // A Task by its one name, and nothing of what the commands take besides
    for (const cmd of ['tasks-revise', 'tasks-recheck']) for (const key of ['key', 'finding', 'id', 'taskId']) expect(code(phoneRefusal(cmd, { task: 't', [key]: 'x' }, all)), `${cmd} ${key}`).toEqual([400, 'INVALID_ARGUMENT'])
    // Words go to its agent, which a phone of names only does not read; its checks are a state
    expect(code(phoneRefusal('tasks-revise', ask, { ...all, namesOnly: true }))).toEqual([403, 'NAMES_ONLY'])
    expect(phoneRefusal('tasks-recheck', { task: 't' }, { ...all, namesOnly: true })).toBeNull()
  })
  it('lets any phone leave, and only itself', () => {
    for (const grant of [all, { ...seeOnly, namesOnly: true }]) {
      expect(phoneRefusal('phones-leave', {}, grant)).toBeNull()
      expect(code(phoneRefusal('phones-leave', { id: 'ph_2' }, grant))).toEqual([400, 'INVALID_ARGUMENT'])
    }
    for (const permission of ['read-only', 'full-control'] as const) expect(controllerRefusal('phones-leave', { clientId: 'c1', name: 'laptop', permission, kind: 'person', surface: 'desktop' })?.status, permission).toBe(403)
  })
  it('names and states only: content, and answers to what cannot be read, are closed', () => {
    const names = { ...all, namesOnly: true }
    for (const [cmd, row] of Object.entries(PHONE_COMMANDS)) {
      const shut = row.content === true || row.action === 'reply' || row.action === 'approve'
      expect(code(phoneRefusal(cmd, {}, names)), cmd).toEqual(shut ? [403, 'NAMES_ONLY'] : null)
    }
  })
})

describe('a phone at the controllers’ gate', () => {
  const phone: ControllerPrincipal = { clientId: 'ph_1', name: 'phone', permission: 'read-only', kind: 'person', phone: seeOnly }
  it('is judged by its own table, never by the computers’ lists', () => {
    expect(controllerRefusal('files-read', { ...phone, phone: undefined })).toBeNull()
    expect(controllerRefusal('files-read', phone)?.body.code).toBe('PHONE_NOT_ALLOWED')
    expect(controllerRefusal('state-get', phone)?.status).toBe(403)
    expect(controllerRefusal('jobs-get', phone, { id: 'j', cwd: 'x' })?.status).toBe(400)
    expect(controllerRefusal('jobs-get', phone, { id: 'j' })).toBeNull()
  })
})
