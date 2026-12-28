import { describe, expect, it } from 'vitest'
import { checksNamed, computerNamed, notReady, placeOn, type Computer } from './computers'

const PAIRED = [{ runtimeId: 'rt_a', name: 'box' }, { runtimeId: 'rt_b', name: 'mac' }, { runtimeId: 'rt_c', name: 'mac' }]
const BOX: Computer = {
  runtimeId: 'rt_a', name: 'box', os: 'linux', state: 'ready', version: '1.5.12', project: { id: 'prj', name: 'app', path: '~/app' },
  accounts: [{ id: 'a1', label: 'work', provider: 'claude', signedIn: true }, { id: 'a2', label: 'spare', provider: 'claude', signedIn: true }, { id: 'a3', label: 'gone', provider: 'claude', signedIn: false }, { id: 'c1', label: 'codex', provider: 'codex', signedIn: true }],
  checks: [{ id: 'seed:npm:test', name: 'npm test', type: 'npm' }, { id: 'r1', name: 'lint', type: 'shell' }]
}
const said = (r: { ok: boolean; reply?: { status: number; body: unknown } }): string => (r.ok ? 'ok' : `${r.reply!.status} ${(r.reply!.body as { error: string }).error}`)

describe('naming a computer', () => {
  it('is by its name or its id, and `here` is this one', () => {
    expect(computerNamed(PAIRED, 'here', '--on')).toEqual({ ok: true, runtimeId: null })
    expect(computerNamed(PAIRED, 'box', '--on')).toEqual({ ok: true, runtimeId: 'rt_a' })
    expect(computerNamed(PAIRED, 'rt_c', '--on')).toEqual({ ok: true, runtimeId: 'rt_c' })
  })
  it('is refused with both ids when two share the name, and with the names there are when none has it', () => {
    expect(said(computerNamed(PAIRED, 'mac', '--on'))).toBe('409 2 paired computers are called mac: name one by its id with --on (rt_b, rt_c)')
    expect(said(computerNamed(PAIRED, 'pc', '--on'))).toBe('404 no paired computer is called pc; --on takes here, box, mac, mac')
  })
})

describe('a task’s place on a computer', () => {
  it('has the computer’s own ids, and what it calls them for while it does not answer', () => {
    expect(placeOn(BOX, { accounts: ['a1', 'a2'], checks: ['npm test', 'r1'], review: true, by: 'agent' })).toEqual({
      ok: true,
      placement: { runtimeId: 'rt_a', provider: 'claude', accountIds: ['a1', 'a2'], checkIds: ['seed:npm:test', 'r1'], review: true, names: { rt_a: 'box', a1: 'work', a2: 'spare', 'seed:npm:test': 'npm test', r1: 'lint' }, by: 'agent' }
    })
    expect(placeOn(BOX, { accounts: ['c1'], by: 'person' })).toEqual({ ok: true, placement: { runtimeId: 'rt_a', provider: 'codex', accountIds: ['c1'], names: { rt_a: 'box', c1: 'codex' }, by: 'person' } })
  })
  it.each<[string, Parameters<typeof placeOn>[1], string]>([
    ['no account is named', { accounts: [], by: 'agent' }, '400 --account is required'],
    ['it lacks the account', { accounts: ['x'], by: 'agent' }, '404 box has no account x; it has a1 (work), a2 (spare), a3 (gone), c1 (codex)'],
    ['the account is signed out there', { accounts: ['a1', 'a3'], by: 'agent' }, '409 account a3 is not signed in on box'],
    ['the accounts mix providers', { accounts: ['a1', 'c1'], by: 'agent' }, '400 --account must not mix providers: a1 is claude, c1 is codex'],
    ['it lacks a run configuration', { accounts: ['a1'], checks: ['r1', 'e2e'], by: 'agent' }, '409 box has no run configuration e2e; it has seed:npm:test (npm test), r1 (lint)']
  ])('is refused when %s', (_what, a, why) => {
    expect(said(placeOn(BOX, a))).toContain(why)
  })
  it.each<[Computer['state'], string]>([
    ['offline', 'box does not answer now'],
    ['read-only', 'read-only'],
    ['old', 'box needs a newer Astera (it has 1.5.12)'],
    ['no-repo', 'no project of the same repository']
  ])('is refused on one that is %s, which says so', (state, why) => {
    const c = { ...BOX, state }
    expect(notReady(c)).toContain(why)
    expect(placeOn(c, { accounts: ['a1'], by: 'agent' })).toMatchObject({ ok: false, reply: { status: 409, body: { state } } })
  })
  it('takes a run configuration by id before one of that name', () => {
    expect(checksNamed([{ id: 'x', name: 'r1' }, { id: 'r1', name: 'lint' }], ['r1'])).toEqual({ ok: true, checks: [{ id: 'r1', name: 'lint' }] })
  })
})
