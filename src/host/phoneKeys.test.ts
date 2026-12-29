import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { phoneAuthText, phonePairText } from '../core/remote/phoneText'
import { phoneDigits, phoneKeyProblem, verifyPhone } from './phoneKeys'

/** Worked out by a script of its own, with nothing of this project in it, on 2026-12-29. The app checks itself against the
 *  same values. */
export const VECTOR = {
  key: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEldPsIxrzXvrAmGP47-iNo7YQ0N-hCh-QNS5scSqZh_e2e3qGTLzH1gU0j7IAerf-vYHJS6355gFKlRqK3BSsmw',
  fingerprint: 'ZQ1f-5xjgnHwr3vC1fykicEjRqP6ffNA9FF1asvzWPM',
  offer: 'AAECAwQFBgcICQoLDA0ODw',
  nonce: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
  device: 'ph_0011223344556677',
  digits: '949413',
  pairSignature: 'MEUCIA7aLnjCB_RvttA4bEGBf48wjL-kMtUyWQJwtE4qFzM1AiEAlDqY81XtBc6gjX9eRPFVLjftg6szJBpCYyf3_17emNU',
  authSignature: 'MEYCIQCAVvIVTIseGypHKeyoWqKnRWH6CcNoy5mKARRUMxHpJAIhAIHX0jxFGkrFMpYcCjqaEDmbYYnVgP_fguSXRj-YKm7q'
}

const spki = (k: { export(o: { type: 'spki'; format: 'der' }): Buffer }): string => k.export({ type: 'spki', format: 'der' }).toString('base64url')
const phone = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return { key: spki(publicKey), sign: (t: string) => sign('sha256', Buffer.from(t, 'utf8'), privateKey).toString('base64url') }
}

describe("a phone's key and what it signs (Mobile M1 design §6, §7)", () => {
  it('agrees with the fixed values', () => {
    expect(phoneKeyProblem(VECTOR.key)).toBeNull()
    expect(phoneDigits(VECTOR)).toBe(VECTOR.digits)
    expect(verifyPhone(VECTOR.key, phonePairText(VECTOR), VECTOR.pairSignature)).toBe(true)
    expect(verifyPhone(VECTOR.key, phoneAuthText(VECTOR), VECTOR.authSignature)).toBe(true)
  })
  it('takes a signature for its own text and key only', () => {
    const [a, b] = [phone(), phone()]
    const text = phoneAuthText(VECTOR)
    expect(verifyPhone(a.key, text, a.sign(text))).toBe(true)
    expect(verifyPhone(b.key, text, a.sign(text))).toBe(false)
    expect(verifyPhone(a.key, phoneAuthText({ ...VECTOR, nonce: VECTOR.offer }), a.sign(text))).toBe(false)
    // One purpose's signature is not another's
    expect(verifyPhone(VECTOR.key, phoneAuthText(VECTOR), VECTOR.pairSignature)).toBe(false)
  })
  it.each([
    ['nothing', ''],
    ['no signature', 'AAAA'],
    ['a cut one', VECTOR.authSignature.slice(0, -4)],
    ['not base64url', 'MEUC=IA/7+']
  ])('answers no, without throwing, to %s', (_what, signature) => {
    expect(verifyPhone(VECTOR.key, phoneAuthText(VECTOR), signature)).toBe(false)
  })
  it('refuses a flipped bit', () => {
    const s = Buffer.from(VECTOR.authSignature, 'base64url')
    s[s.length - 1] ^= 1
    expect(verifyPhone(VECTOR.key, phoneAuthText(VECTOR), s.toString('base64url'))).toBe(false)
  })
  it('takes only a P-256 public key, written the one way', () => {
    const p384 = spki(generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey)
    const rsa = spki(generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey)
    const offCurve = Buffer.from(VECTOR.key, 'base64url')
    offCurve[offCurve.length - 1] ^= 1
    for (const bad of [p384, rsa, VECTOR.key.slice(0, -4), '', 'AAAA', `${VECTOR.key}\n`, `${VECTOR.key}==`, offCurve.toString('base64url')])
      expect(phoneKeyProblem(bad), bad.slice(0, 20)).toEqual(expect.any(String))
    expect(verifyPhone(p384, 'x', 'AAAA')).toBe(false)
  })
})
