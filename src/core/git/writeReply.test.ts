import { describe, expect, it } from 'vitest'
import { writeFailure } from './writeReply'

// Messages as git 2.45 prints them.
const IDENTITY = `Author identity unknown

*** Please tell me who you are.

Run

  git config --global user.email "you@example.com"
  git config --global user.name "Your Name"

to set your account's default identity.
Omit --global to set the identity only in this repository.

fatal: unable to auto-detect email address (got 'me@PC.(none)')`

describe('writeFailure', () => {
  it('says locked when git meets index.lock', () => {
    const r = writeFailure({
      stdout: '',
      stderr:
        "fatal: Unable to create 'C:/r/.git/index.lock': File exists.\n\nAnother git process seems to be running in this repository, e.g.\nan editor opened by 'git commit'.",
    })
    expect(r).toMatchObject({ ok: false, reason: 'locked' })
  })

  it('says identity when git does not know who commits', () => {
    expect(writeFailure({ stdout: '', stderr: IDENTITY })).toMatchObject({ ok: false, reason: 'identity' })
    expect(writeFailure({ stdout: '', stderr: 'fatal: empty ident name (for <>) not allowed' })).toMatchObject({ reason: 'identity' })
  })

  it('says failed otherwise, with git output', () => {
    expect(writeFailure({ stdout: '', stderr: 'error: patch failed: a.txt:3\nerror: a.txt: patch does not apply\n' })).toEqual({
      ok: false,
      reason: 'failed',
      output: 'error: patch failed: a.txt:3\nerror: a.txt: patch does not apply',
    })
    expect(writeFailure({ stdout: 'hook said no\n', stderr: 'error: x\n' })).toEqual({ ok: false, reason: 'failed', output: 'error: x\nhook said no' })
  })

  it('cuts output past 16 KiB', () => {
    const r = writeFailure({ stdout: '', stderr: 'x'.repeat(40_000) })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.output.length).toBe(16 * 1024)
  })
})
