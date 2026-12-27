// Remote workspace polish design, M9 and M6: two failures read in our words; any other as the Host said it.
import { describe, expect, it } from 'vitest'
import { describeServerFailure } from './serverFailure'

const t = (k: string): string => `<${k}>`
const f = (code: string, message = '') => ({ status: 400, code, message, offline: false })

describe('describeServerFailure', () => {
  it('OUTSIDE_ROOT and BAD_ANSWER read in our words, anything else as the Host said', () => {
    expect(describeServerFailure(f('OUTSIDE_ROOT', 'outside the project'), t as never)).toBe('<workspace.server.outsideLink>')
    expect(describeServerFailure(f('BAD_ANSWER'), t as never)).toBe('<workspace.server.badAnswer>')
    expect(describeServerFailure(f('RUNTIME_OUTCOME_UNKNOWN', 'the answer to files-write was lost'), t as never)).toBe('<serverGit.fail.unknown>')
    expect(describeServerFailure(f('RUNTIME_IDENTITY_CHANGED', 'the Runtime presented a different identity'), t as never)).toBe('<settings.remote.link.identityChanged>')
    expect(describeServerFailure(f('RUNTIME_AUTH_FAILED', 'no'), t as never)).toBe('<settings.remote.link.authFailed>')
    expect(describeServerFailure({ ...f('RUNTIME_AUTH_FAILED', 'no'), reason: 'ssh-auth' }, t as never)).toBe('<settings.remote.connect.fail.ssh-auth.title>. <settings.remote.connect.fail.ssh-auth.body>')
    expect(describeServerFailure(f('FILE_NOT_FOUND', 'no such file'), t as never)).toBe('no such file')
    expect(describeServerFailure(f('FILE_NOT_FOUND'), t as never)).toBe('FILE_NOT_FOUND')
  })
})

// Remote short resources design §5.6: a write the disk has no room for reads as one sentence, from a remote that names
// it by its code and from an older one that only says the system's error
describe('a write on a full disk', () => {
  it('reads as the one sentence, by the code or by an older remote’s message', () => {
    expect(describeServerFailure(f('DISK_FULL', '"a.txt" could not be written: the disk is full (ENOSPC)'), t as never)).toBe('<remote.diskFull>')
    expect(describeServerFailure(f('DISK_FULL'), t as never)).toBe('<remote.diskFull>')
    expect(describeServerFailure(f('FILE_FAILED', '"a.txt" could not be read or written (ENOSPC)'), t as never)).toBe('<remote.diskFull>')
    expect(describeServerFailure(f('FILE_FAILED', '"a.txt" could not be read or written (EDQUOT)'), t as never)).toBe('<remote.diskFull>')
  })
  it('leaves every other failed write as the remote said it', () => {
    expect(describeServerFailure(f('FILE_FAILED', '"a.txt" could not be read or written (EIO)'), t as never)).toBe('"a.txt" could not be read or written (EIO)')
    expect(describeServerFailure(f('FILE_BUSY', '"ENOSPC.txt" is in use by another program: try again'), t as never)).toBe('"ENOSPC.txt" is in use by another program: try again')
    // Only the code at the end of the sentence counts: a file may be named anything
    expect(describeServerFailure(f('FILE_FAILED', '"(ENOSPC)" could not be read or written (EIO)'), t as never)).toBe('"(ENOSPC)" could not be read or written (EIO)')
  })
})
