// What a remote preview tab says when the remote's sshd refuses its tunnel (remote preview design §7.6). The real
// check's remote allowed a tunnel only to the Host's own port, through PermitOpen, while AllowTcpForwarding was on:
// a hint that names one of the two settings sends the person to the one that is fine.
import { describe, it, expect } from 'vitest'
import { en } from './messages/en'
import { ko } from './messages/ko'
import { ja } from './messages/ja'
import { es } from './messages/es'

describe('the blocked preview hint', () => {
  it('names both sshd settings that refuse a tunnel, in every language', () => {
    for (const m of [en, ko, ja, es]) {
      expect(m['preview.remote.blockedHint']).toContain('AllowTcpForwarding')
      expect(m['preview.remote.blockedHint']).toContain('PermitOpen')
    }
  })
})

// Remote short resources design §5.8, §6: a forward that stopped restarting
describe('the given-up preview sentence', () => {
  it('is the approved Korean, and is said in every language', () => {
    expect(ko['preview.remote.gaveUp']).toBe('연결이 계속 끊겨 다시 잇기를 멈췄습니다')
    for (const m of [en, ja, es]) {
      expect((m['preview.remote.gaveUp'] ?? '').length).toBeGreaterThan(10)
      expect(m['preview.remote.gaveUp']).not.toBe(ko['preview.remote.gaveUp'])
    }
  })
})
