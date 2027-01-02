import { describe, expect, it } from 'vitest'
import { PHONES_RELEASED, phonesShown } from './phonesReleased'

// Mobile M1 design §5: the computer's side ships before the phone app does, and says nothing of itself until then
describe('phonesShown', () => {
  it('is only for a development build and whoever asked, until the phone app is out', () => {
    expect(phonesShown({ env: {}, packaged: true })).toBe(PHONES_RELEASED)
    expect(phonesShown({ env: { ASTERA_PHONES: '0' }, packaged: true })).toBe(PHONES_RELEASED)
    expect(phonesShown({ env: { ASTERA_PHONES: '1' }, packaged: true })).toBe(true)
    expect(phonesShown({ env: {}, packaged: false })).toBe(true)
  })
})
