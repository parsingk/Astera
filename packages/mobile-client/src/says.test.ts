import { describe, expect, it } from 'vitest'
import { PHONE_COMMANDS } from '../../../src/core/host/phoneGate'
import type { PhoneGrant } from '../../../src/core/remote/phoneGrant'
import { mayAsk, said } from './says'

describe('what a refusal means', () => {
  it.each([
    [403, { code: 'PHONE_NOT_ALLOWED' }, { say: 'not-allowed' }],
    [403, { code: 'NAMES_ONLY' }, { say: 'names-only' }],
    [503, { code: 'RUNTIME_BUSY' }, { say: 'busy' }],
    [409, { code: 'BUSY' }, { say: 'busy' }],
    [409, { code: 'SESSION_NOT_WAITING', reason: 'working' }, { say: 'not-waiting', reason: 'working' }],
    [409, { code: 'SESSION_NOT_WAITING', reason: 'prompt' }, { say: 'not-waiting', reason: 'prompt' }],
    [409, { code: 'SESSION_NOT_WAITING', reason: 'something new' }, { say: 'not-waiting', reason: 'unknown' }],
    [409, { code: 'SESSION_TEXT_LEFT', reason: 'prompt' }, { say: 'left-in-input', reason: 'prompt' }],
    [409, { reason: 'not-open' }, { say: 'answered-before' }],
    [409, { error: 'it was merged', reason: 'merged' }, { say: 'not-now', why: 'merged' }],
    [409, { error: 'no checks', reason: 'no-checks' }, { say: 'not-now', why: 'no-checks' }],
    [409, { error: 'x', reason: 'something new' }, { say: 'unknown' }],
    [400, { error: 'CWD_MISSING: /work/demo does not exist', code: 'CWD_MISSING' }, { say: 'not-now', why: 'folder-gone' }],
    [404, { code: 'NOT_FOUND' }, { say: 'gone' }],
    [404, {}, { say: 'gone' }],
    [501, { code: 'NOT_OFFERED' }, { say: 'older-astera' }],
    [501, {}, { say: 'older-astera' }],
    [501, { code: 'NOT_OFFERED', on: 'build-box' }, { say: 'older-astera', on: 'build-box' }],
    [503, { code: 'RUNTIME_OFFLINE', on: 'build-box' }, { say: 'not-reached', on: 'build-box' }],
    [409, { code: 'FILE_REPLACED' }, { say: 'changed' }],
    [409, { code: 'FILE_SHRANK' }, { say: 'changed' }],
    [409, { error: 'session s1 has ended' }, { say: 'unknown' }],
    [400, { code: 'INVALID_ARGUMENT' }, { say: 'unknown', code: 'INVALID_ARGUMENT' }],
    [500, { code: 7 }, { say: 'unknown' }]
  ])('%d %o', (status, body, meant) => expect(said({ status, body })).toEqual(meant))
})

describe('what a phone may ask', () => {
  const none: PhoneGrant = { actions: [], projects: ['p'], namesOnly: false }
  const all: PhoneGrant = { actions: ['reply', 'approve', 'control', 'start'], projects: ['p'], namesOnly: false }

  it('is what the computer would let it, for every command', () => {
    for (const [cmd, row] of Object.entries(PHONE_COMMANDS)) {
      expect(mayAsk(cmd, all), cmd).toBeNull()
      expect(mayAsk(cmd, none), cmd).toEqual(row.action === 'see' || row.action === 'leave' ? null : { say: 'not-allowed' })
      const names = row.content === true || row.action === 'reply' || row.action === 'approve'
      expect(mayAsk(cmd, { ...all, namesOnly: true }), cmd).toEqual(names ? { say: 'names-only' } : null)
    }
    expect(mayAsk('git-push', all)).toEqual({ say: 'not-allowed' })
  })
})
