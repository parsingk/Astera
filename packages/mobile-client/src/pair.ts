// From a QR code to a paired computer (Mobile M1 design §6, Mobile M2 design §5): a key of this pairing's own is made, the
// computer asked, six digits shown for the person to compare, and what came of it kept. The key goes with any end but a
// pairing, so a code that failed leaves nothing behind.
import type { PhoneGrant } from '../../../src/core/remote/phoneGrant'
import { digitsOfHash, parsePhoneOffer, PHONE_PROTOCOL, phoneCodeText, phonePairText, pickProtocol, type PhoneOffer, type ProtocolRange } from '../../../src/core/remote/phoneText'
import type { Platform } from './platform'
import { openConn, reachAny, type Conn, type PhoneIn } from './wire'

/** A computer this phone is paired with, as it is kept. */
export interface Computer {
  /** What it is known by, whatever it is called and wherever it is. */
  runtimeId: string
  name: string
  /** What the computer knows this phone by. */
  device: string
  /** Its pinned key. */
  pin: string
  port: number
  /** Where it was reached, the one that worked last first. */
  addresses: string[]
  /** This phone's key for it, in the platform's key store. */
  keyId: string
  grant: PhoneGrant
  pairedAt: number
}

export type PairFailure = 'not-a-code' | 'phone-older' | 'computer-older' | 'unreachable' | 'other-computer' | 'off' | 'used' | 'ended' | 'refused' | 'failed' | 'cancelled'
export type PairStep =
  | { at: 'connecting' }
  /** The computer shows the same digits, and waits until then for the person. `platform` is Node's word for its system. */
  | { at: 'confirm'; digits: string; until: number; name: string; platform: string }
  | { at: 'paired'; computer: Computer }
  | { at: 'failed'; why: PairFailure }

/** Which side has to be updated, where the two know no version of the protocol in common. */
export const olderSide = (theirs: ProtocolRange, ours: ProtocolRange = PHONE_PROTOCOL): 'phone-older' | 'computer-older' => (theirs.min > ours.max ? 'phone-older' : 'computer-older')

const REFUSED: Readonly<Record<string, PairFailure>> = { PHONE_OFF: 'off', PHONE_OFFER_USED: 'used', PHONE_OFFER_ENDED: 'ended', PHONE_REFUSED: 'refused' }

export function startPairing(o: { text: string; name: string; os: 'ios' | 'android'; platform: Platform; onStep(s: PairStep): void }): { cancel(): void; done: Promise<PairStep> } {
  const { platform } = o
  const keyId = platform.newId()
  let conn: Conn | null = null
  let over = false
  let give!: (s: PairStep) => void
  const done = new Promise<PairStep>((r) => (give = r))

  const finish = (s: PairStep): void => {
    if (over) return
    over = true
    conn?.close()
    o.onStep(s)
    // The key goes first: once this has said that it failed, nothing of it is left
    if (s.at === 'paired') give(s)
    else void platform.keys.drop(keyId).catch(() => {}).then(() => give(s))
  }
  const fail = (why: PairFailure): void => finish({ at: 'failed', why })
  const refused = (f: { code: string; protocol?: ProtocolRange }): void =>
    fail(f.code === 'PHONE_PROTOCOL' && f.protocol ? olderSide(f.protocol) : Object.hasOwn(REFUSED, f.code) ? REFUSED[f.code] : 'failed')

  const ask = async (offer: PhoneOffer): Promise<void> => {
    const { publicKey: key } = await platform.keys.make(keyId)
    const parts = { fingerprint: offer.fingerprint, offer: offer.offer, key }
    const signature = await platform.keys.sign(keyId, phonePairText(parts))
    const digits = digitsOfHash(await platform.sha256(phoneCodeText(parts)))
    // Called off meanwhile: the key it made after that goes too
    if (over) return platform.keys.drop(keyId)
    const r = await reachAny(platform, { addresses: offer.addresses, port: offer.port, pin: offer.fingerprint }, () => !over)
    if (typeof r === 'string') return fail(r)
    const { wire, address } = r
    if (over) return wire.close()
    const onFrame = (f: PhoneIn): void => {
      if (f.t === 'phone-waiting') return o.onStep({ at: 'confirm', digits, until: platform.now() + f.ms, name: f.displayName, platform: f.platform })
      if (f.t === 'phone-refused') return refused(f)
      if (f.t !== 'phone-paired') return
      if (f.runtimeId !== offer.runtimeId) return fail('other-computer')
      finish({
        at: 'paired',
        computer: {
          runtimeId: f.runtimeId, name: f.displayName, device: f.device, pin: offer.fingerprint, port: offer.port, addresses: [address, ...offer.addresses.filter((a) => a !== address)],
          keyId, grant: f.grant, pairedAt: platform.now()
        }
      })
    }
    conn = openConn({ wire, platform, onFrame, onEnd: (e) => (e.why === 'closed' ? refused(e) : fail('unreachable')) })
    conn.send({ t: 'phone-pair', offer: offer.offer, key, name: o.name, platform: o.os, signature, protocol: PHONE_PROTOCOL })
  }

  const offer = parsePhoneOffer(o.text)
  if ('error' in offer) fail('not-a-code')
  else if (pickProtocol(PHONE_PROTOCOL, offer.protocol) === null) fail(olderSide(offer.protocol))
  else {
    o.onStep({ at: 'connecting' })
    ask(offer).catch(() => fail('failed'))
  }
  return { cancel: () => fail('cancelled'), done }
}
