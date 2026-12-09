import { describe, expect, it } from 'vitest'
import { pushFailure, writeFailure } from './writeReply'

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

  // `git push --porcelain` as git 2.45 prints it (captured from a local bare remote): the ref lines on stdout, the
  // error and hints on stderr. The flag and the bracketed summary are not translated.
  const PUSH_ERR = "error: failed to push some refs to '../origin.git'\n"
  const pushOut = (summary: string): string => ['To ../origin.git', ['!', 'refs/heads/main:refs/heads/main', summary].join('\t'), 'Done', ''].join('\n')
  it('pushFailure reads [rejected] lines as rejected and [remote rejected] as failed', () => {
    expect(pushFailure({ stdout: pushOut('[rejected] (fetch first)'), stderr: PUSH_ERR + 'hint: Updates were rejected because the remote contains work\n' })).toMatchObject({ ok: false, reason: 'rejected' })
    expect(pushFailure({ stdout: pushOut('[rejected] (non-fast-forward)'), stderr: PUSH_ERR })).toMatchObject({ reason: 'rejected' })
    expect(pushFailure({ stdout: pushOut('[rejected] (stale info)'), stderr: PUSH_ERR })).toMatchObject({ reason: 'rejected' })
    expect(pushFailure({ stdout: pushOut('[rejected] (remote ref updated since checkout)'), stderr: PUSH_ERR })).toMatchObject({ reason: 'rejected' })
    const hook = pushFailure({ stdout: pushOut('[remote rejected] (pre-receive hook declined)'), stderr: 'remote: hook says no\n' + PUSH_ERR })
    expect(hook).toMatchObject({ ok: false, reason: 'failed' })
    if (!hook.ok) expect(hook.output).toContain('hook says no')
    expect(pushFailure({ stdout: '', stderr: "fatal: 'nowhere' does not appear to be a git repository\n" })).toMatchObject({ reason: 'failed' })
  })

  it('pushFailure reads a refusal that pulling would not cure as failed', () => {
    expect(pushFailure({ stdout: pushOut('[rejected] (already exists)'), stderr: PUSH_ERR })).toMatchObject({ reason: 'failed' })
    expect(pushFailure({ stdout: pushOut('[rejected] (remote does not support deleting refs)'), stderr: PUSH_ERR })).toMatchObject({ reason: 'failed' })
  })

  it('cuts output past 16 KiB', () => {
    const r = writeFailure({ stdout: '', stderr: 'x'.repeat(40_000) })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.output.length).toBe(16 * 1024)
  })
})
