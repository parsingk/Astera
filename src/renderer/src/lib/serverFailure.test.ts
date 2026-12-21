// Remote workspace polish design, M9 and M6: two failures read in our words; any other as the Host said it.
import { describe, expect, it } from 'vitest'
import { describeServerFailure } from './serverFailure'

const t = (k: string): string => `<${k}>`
const f = (code: string, message = '') => ({ status: 400, code, message, offline: false })

describe('describeServerFailure', () => {
  it('OUTSIDE_ROOT and BAD_ANSWER read in our words, anything else as the Host said', () => {
    expect(describeServerFailure(f('OUTSIDE_ROOT', 'outside the project'), t as never)).toBe('<workspace.server.outsideLink>')
    expect(describeServerFailure(f('BAD_ANSWER'), t as never)).toBe('<workspace.server.badAnswer>')
    expect(describeServerFailure(f('FILE_NOT_FOUND', 'no such file'), t as never)).toBe('no such file')
    expect(describeServerFailure(f('FILE_NOT_FOUND'), t as never)).toBe('FILE_NOT_FOUND')
  })
})
