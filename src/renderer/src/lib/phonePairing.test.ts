import { describe, it, expect } from 'vitest'
import type { PhoneOfferState } from '../../../core/remote/phoneStatus'
import { startPairing, type PairStep, type PairingApi } from './phonePairing'

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const ASKED: PhoneOfferState = { state: 'asked', name: 'Pixel 10', digits: '482190', until: '2026-12-29T00:04:00.000Z' }

/** A Host whose waits are answered one by one, by `say`. */
const rig = (o: { offer?: Awaited<ReturnType<PairingApi['offer']>> } = {}) => {
  const steps: PairStep[] = []
  const log: string[] = []
  const waits: Array<(s: Awaited<ReturnType<PairingApi['offerWait']>>) => void> = []
  let n = 0
  const api: PairingApi = {
    offer: async () => (log.push('offer'), o.offer ?? { ok: true, body: { id: `o${++n}`, text: 'astera-phone:v1:x', expiresAt: '2026-12-29T00:02:00.000Z' } }),
    offerWait: (id, seen) => (log.push(`wait ${id} ${seen}`), new Promise((r) => waits.push(r))),
    cancel: async (id) => (log.push(`cancel ${id}`), { ok: true, body: {} })
  }
  const pairing = startPairing(api, (s) => steps.push(s))
  return { steps, log, pairing, say: async (s: PhoneOfferState) => (waits.shift()?.({ ok: true, body: s }), await settled()), fail: async (code: string) => (waits.shift()?.({ ok: false, code, message: 'why' }), await settled()) }
}

describe('startPairing', () => {
  it('shows the code, waits as long as it takes, then the phone that asks', async () => {
    const h = rig()
    await settled()
    expect(h.steps).toEqual([{ at: 'making' }, { at: 'code', id: 'o1', text: 'astera-phone:v1:x', expiresAt: '2026-12-29T00:02:00.000Z' }])
    await h.say({ state: 'waiting', expiresAt: '2026-12-29T00:02:00.000Z' })
    expect(h.steps).toHaveLength(2)
    await h.say(ASKED)
    expect(h.steps.at(-1)).toEqual({ at: 'asked', id: 'o1', name: 'Pixel 10', digits: '482190', until: '2026-12-29T00:04:00.000Z' })
    expect(h.log).toEqual(['offer', 'wait o1 waiting', 'wait o1 waiting', 'wait o1 asked'])
  })

  it('a phone that goes away before the answer is said to have left', async () => {
    const h = rig()
    await settled()
    await h.say(ASKED)
    await h.say({ state: 'left' })
    expect(h.steps.at(-1)).toEqual({ at: 'ended', why: 'left' })
  })

  it('a code whose time is up, or that another one replaced, is over', async () => {
    for (const state of ['expired', 'gone', 'failed'] as const) {
      const h = rig()
      await settled()
      await h.say({ state })
      expect(h.steps.at(-1)).toEqual({ at: 'ended', why: 'over' })
    }
  })

  // The person's own answer: the window says so itself
  it('says nothing of a phone that was paired', async () => {
    const h = rig()
    await settled()
    await h.say(ASKED)
    await h.say({ state: 'paired', phone: 'ph_1' })
    expect(h.steps.at(-1)?.at).toBe('asked')
  })

  it('a refusal, and a Host that goes away in the middle, are said', async () => {
    const refused = rig({ offer: { ok: false, code: 'PHONE_GATEWAY', message: 'not yet' } })
    await settled()
    expect(refused.steps.at(-1)).toEqual({ at: 'failed', code: 'PHONE_GATEWAY', message: 'not yet' })
    const gone = rig()
    await settled()
    await gone.fail('HOST_NOT_RUNNING')
    expect(gone.steps.at(-1)).toEqual({ at: 'failed', code: 'HOST_NOT_RUNNING', message: 'why' })
  })

  it('closing the window takes the code back, also one that was still being made', async () => {
    const h = rig()
    await settled()
    h.pairing.stop()
    await h.say(ASKED)
    expect(h.steps).toHaveLength(2)
    expect(h.log.at(-1)).toBe('cancel o1')
    const early = rig()
    early.pairing.stop()
    await settled()
    expect(early.steps).toEqual([{ at: 'making' }])
    expect(early.log).toEqual(['offer', 'cancel o1'])
  })
})
