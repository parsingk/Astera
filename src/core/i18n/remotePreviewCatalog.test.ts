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
