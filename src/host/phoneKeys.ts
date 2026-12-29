// A phone's public key and its signatures (Mobile M1 design §6, §7). The key pair is made inside the phone and only its
// public half ever comes here: SPKI DER in base64url, as Android's Keystore gives it and as an iPhone builds from the
// Secure Enclave's point.
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { digitsOfHash, phoneCodeText } from '../core/remote/phoneText'

/** The P-256 public key this text is, or null. Only in the one way it can be written: the same key in another encoding would
 *  give other digits and look like another phone. */
function keyOf(key: string): KeyObject | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(key)) return null
  try {
    const k = createPublicKey({ key: Buffer.from(key, 'base64url'), format: 'der', type: 'spki' })
    if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null
    return k.export({ type: 'spki', format: 'der' }).toString('base64url') === key ? k : null
  } catch {
    return null
  }
}

/** Why this is no key a phone can register, or null when it is one. */
export const phoneKeyProblem = (key: string): string | null => (keyOf(key) ? null : 'the key is not a P-256 public key')

/** Whether the holder of `key` signed `text` (ECDSA P-256 with SHA-256, DER). False, never an error, for anything else. */
export function verifyPhone(key: string, text: string, signature: string): boolean {
  const k = keyOf(key)
  if (!k || !/^[A-Za-z0-9_-]{1,200}$/.test(signature)) return false
  try {
    return verify('sha256', Buffer.from(text, 'utf8'), { key: k, dsaEncoding: 'der' }, Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}

/** The six digits both screens show for this request. */
export const phoneDigits = (a: { fingerprint: string; offer: string; key: string }): string =>
  digitsOfHash(createHash('sha256').update(phoneCodeText(a), 'utf8').digest())
