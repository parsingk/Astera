// The texts a phone and this computer both build, byte for byte (Mobile M1 design §6, §7): the one in the QR code, the ones
// the phone signs, and the one the six digits come from. Nothing of Node is imported here, so the phone app can use the
// same file.

/** The versions of the phone protocol one side knows, both ends included. */
export interface ProtocolRange {
  min: number
  max: number
}

export const PHONE_PROTOCOL: ProtocolRange = { min: 1, max: 1 }

/** The highest version in both ranges; null when they do not meet. */
export function pickProtocol(a: ProtocolRange, b: ProtocolRange): number | null {
  const top = Math.min(a.max, b.max)
  return top >= Math.max(a.min, b.min) ? top : null
}

/** What the QR code says. It carries the one-time offer, so it is never logged. */
export interface PhoneOffer {
  /** Where the computer can be reached: one at home, say, and one over a VPN. */
  addresses: string[]
  port: number
  /** 16 random bytes, base64url. */
  offer: string
  /** The computer's pinned key: SHA-256 of its SPKI, base64url. */
  fingerprint: string
  runtimeId: string
  protocol: ProtocolRange
}

const OFFER_TEXT =
  /^astera-phone:v1:((?:\[[0-9A-Fa-f:.]+\]|[^:[\]\s,]+)(?:,(?:\[[0-9A-Fa-f:.]+\]|[^:[\]\s,]+))*):(\d{1,5}):([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{43}):([A-Za-z0-9_-]{1,64}):(\d{1,4})-(\d{1,4})$/

export function formatPhoneOffer(o: PhoneOffer): string {
  const at = o.addresses.map((a) => (a.includes(':') ? `[${a}]` : a)).join(',')
  return `astera-phone:v1:${at}:${o.port}:${o.offer}:${o.fingerprint}:${o.runtimeId}:${o.protocol.min}-${o.protocol.max}`
}

export function parsePhoneOffer(text: string): PhoneOffer | { error: string } {
  const m = OFFER_TEXT.exec(text.trim())
  if (!m) return { error: 'not a phone pairing code of Astera (it starts with astera-phone:v1:)' }
  const port = Number(m[2])
  const protocol = { min: Number(m[6]), max: Number(m[7]) }
  if (port < 1 || port > 65535) return { error: 'the port in the pairing code is not 1 to 65535' }
  if (protocol.min < 1 || protocol.max < protocol.min) return { error: 'the versions in the pairing code are not a range' }
  return { addresses: m[1].split(',').map((a) => a.replace(/^\[|\]$/g, '')), port, offer: m[3], fingerprint: m[4], runtimeId: m[5], protocol }
}

/** One field to a line, after the line that says what the text is for: no signature of one purpose is one of another, and a
 *  field that could end its own line is refused rather than signed. */
const lines = (purpose: string, parts: string[]): string => {
  for (const p of parts) if (!/^[A-Za-z0-9_-]+$/.test(p)) throw new Error('a part of the text to sign is not base64url')
  return `${[purpose, ...parts].join('\n')}\n`
}

interface PairParts {
  fingerprint: string
  offer: string
  /** The phone's public key: SPKI DER, base64url. */
  key: string
}

/** What a phone signs with the key it asks to register. */
export const phonePairText = (a: PairParts): string => lines('astera-phone-pair:v1', [a.fingerprint, a.offer, a.key])

/** What the six digits on both screens are made of. */
export const phoneCodeText = (a: PairParts): string => lines('astera-phone-code:v1', [a.fingerprint, a.offer, a.key])

/** What a phone signs at every sign-in. The fingerprint is in it, so another computer cannot pass a challenge on. */
export const phoneAuthText = (a: { fingerprint: string; device: string; nonce: string }): string =>
  lines('astera-phone-auth:v1', [a.fingerprint, a.device, a.nonce])

/** Six digits from a hash of `phoneCodeText`: its first four bytes as one number, modulo a million. */
export function digitsOfHash(hash: Uint8Array): string {
  const n = ((hash[0] << 24) | (hash[1] << 16) | (hash[2] << 8) | hash[3]) >>> 0
  return String(n % 1_000_000).padStart(6, '0')
}
