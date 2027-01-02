import { describe, expect, it } from 'vitest'
import { digitsOfHash, formatPhoneOffer, parsePhoneOffer, phoneAuthText, phoneCodeText, phonePairText, pickProtocol, type PhoneOffer } from './phoneText'

const FP = 'ZQ1f-5xjgnHwr3vC1fykicEjRqP6ffNA9FF1asvzWPM'
const OFFER = 'AAECAwQFBgcICQoLDA0ODw'
const offer: PhoneOffer = { addresses: ['192.0.2.7'], port: 47831, offer: OFFER, fingerprint: FP, runtimeId: 'rt_0011223344556677', protocol: { min: 1, max: 2 } }

describe('the text in the QR code (Mobile M1 design §6)', () => {
  it('is one line a phone reads back whole', () => {
    const text = formatPhoneOffer(offer)
    expect(text).toBe(`astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP}:rt_0011223344556677:1-2`)
    expect(parsePhoneOffer(text)).toEqual(offer)
    expect(parsePhoneOffer(`  ${text}\n`)).toEqual(offer)
  })
  it('keeps an IPv6 address apart from the fields after it', () => {
    const six = { ...offer, addresses: ['fd7a:115c:a1e0::1'] }
    expect(formatPhoneOffer(six)).toContain(':[fd7a:115c:a1e0::1]:47831:')
    expect(parsePhoneOffer(formatPhoneOffer(six))).toEqual(six)
  })
  it('names every address the computer can be reached at, in their order', () => {
    const more = { ...offer, addresses: ['192.0.2.7', '100.64.0.5', 'fd7a:115c:a1e0::1'] }
    expect(formatPhoneOffer(more)).toBe(`astera-phone:v1:192.0.2.7,100.64.0.5,[fd7a:115c:a1e0::1]:47831:${OFFER}:${FP}:rt_0011223344556677:1-2`)
    expect(parsePhoneOffer(formatPhoneOffer(more))).toEqual(more)
  })
  it.each([
    ['another prefix', `astera-pair:v1:192.0.2.7:47831:${OFFER}:${FP}:rt_1:1-1`],
    ['a later version', `astera-phone:v2:192.0.2.7:47831:${OFFER}:${FP}:rt_1:1-1`],
    ['no address', `astera-phone:v1::47831:${OFFER}:${FP}:rt_1:1-1`],
    ['an address missing among others', `astera-phone:v1:192.0.2.7,,10.0.0.5:47831:${OFFER}:${FP}:rt_1:1-1`],
    ['a comma with nothing after it', `astera-phone:v1:192.0.2.7,:47831:${OFFER}:${FP}:rt_1:1-1`],
    ['an open bracket', `astera-phone:v1:[fd7a::1:47831:${OFFER}:${FP}:rt_1:1-1`],
    ['port 0', `astera-phone:v1:192.0.2.7:0:${OFFER}:${FP}:rt_1:1-1`],
    ['port 65536', `astera-phone:v1:192.0.2.7:65536:${OFFER}:${FP}:rt_1:1-1`],
    ['a short offer', `astera-phone:v1:192.0.2.7:47831:${OFFER.slice(1)}:${FP}:rt_1:1-1`],
    ['a short fingerprint', `astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP.slice(1)}:rt_1:1-1`],
    ['a slash in the id', `astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP}:rt/1:1-1`],
    ['a range backwards', `astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP}:rt_1:2-1`],
    ['a range of one number', `astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP}:rt_1:1`],
    ['a missing part', `astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP}:1-1`],
    ['one part more', `astera-phone:v1:192.0.2.7:47831:${OFFER}:${FP}:rt_1:1-1:x`]
  ])('refuses %s', (_what, text) => {
    expect(parsePhoneOffer(text)).toEqual({ error: expect.any(String) })
  })
  it('never says the offer in what it answers to a text it refuses', () => {
    const r = parsePhoneOffer(`astera-phone:v1:192.0.2.7:0:${OFFER}:${FP}:rt_1:1-1`)
    expect(JSON.stringify(r)).not.toContain(OFFER)
  })
})

describe('the protocol both sides know (design §7)', () => {
  it('is the highest one in both ranges, or none', () => {
    expect(pickProtocol({ min: 1, max: 3 }, { min: 2, max: 5 })).toBe(3)
    expect(pickProtocol({ min: 1, max: 1 }, { min: 1, max: 1 })).toBe(1)
    expect(pickProtocol({ min: 1, max: 1 }, { min: 2, max: 2 })).toBeNull()
    expect(pickProtocol({ min: 3, max: 4 }, { min: 1, max: 2 })).toBeNull()
  })
})

describe('the texts that are signed and compared', () => {
  const parts = { fingerprint: FP, offer: OFFER, key: 'AAAA' }
  it('name what they are for, so a signature of one is never one of another', () => {
    expect(phonePairText(parts)).toBe(`astera-phone-pair:v1\n${FP}\n${OFFER}\nAAAA\n`)
    expect(phoneCodeText(parts)).toBe(`astera-phone-code:v1\n${FP}\n${OFFER}\nAAAA\n`)
    expect(phoneAuthText({ fingerprint: FP, device: 'ph_00', nonce: 'BBBB' })).toBe(`astera-phone-auth:v1\n${FP}\nph_00\nBBBB\n`)
  })
  it('take no part that could end its own line', () => {
    expect(() => phonePairText({ ...parts, offer: 'a\nb' })).toThrow('base64url')
    expect(() => phoneCodeText({ ...parts, key: '' })).toThrow('base64url')
    expect(() => phoneAuthText({ fingerprint: FP, device: 'ph 00', nonce: 'BBBB' })).toThrow('base64url')
  })
})

describe('the six digits', () => {
  it('are the first four bytes of the hash, the zeros in front kept', () => {
    expect(digitsOfHash(new Uint8Array([0, 0, 0, 7, 255]))).toBe('000007')
    // 0xffffffff is 4,294,967,295
    expect(digitsOfHash(new Uint8Array([255, 255, 255, 255]))).toBe('967295')
  })
})
