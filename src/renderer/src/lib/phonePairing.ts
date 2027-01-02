// One pairing window's life (Mobile M1 design §6): a QR code is made, a phone reads it and asks, and the code is taken back
// when the window closes. The window draws the steps; the person's answer is the window's own to send.
import type { PhonePlatform } from '../../../core/remote/phoneStatus'
import type { PhonesApi } from '../../../core/types'

export type PairStep =
  | { at: 'making' }
  | { at: 'code'; id: string; text: string; expiresAt: string }
  | { at: 'asked'; id: string; name: string; platform?: PhonePlatform; digits: string; until: string }
  /** `left`: the phone went away before the answer. `over`: the code's time is up, or another one took its place. */
  | { at: 'ended'; why: 'left' | 'over' }
  | { at: 'failed'; code: string; message: string }

export type PairingApi = Pick<PhonesApi, 'offer' | 'offerWait' | 'cancel'>

export function startPairing(api: PairingApi, show: (step: PairStep) => void): { stop(): void } {
  let stopped = false
  let id: string | null = null
  const takeBack = (): void => {
    if (id !== null) void api.cancel(id).catch(() => {})
  }
  const run = async (): Promise<void> => {
    show({ at: 'making' })
    const made = await api.offer()
    if (!made.ok) {
      if (!stopped) show({ at: 'failed', code: made.code, message: made.message })
      return
    }
    id = made.body.id
    if (stopped) return takeBack()
    show({ at: 'code', id, text: made.body.text, expiresAt: made.body.expiresAt })
    for (let seen: 'waiting' | 'asked' = 'waiting'; ; ) {
      const r = await api.offerWait(id, seen)
      if (stopped) return
      if (!r.ok) return show({ at: 'failed', code: r.code, message: r.message })
      const s = r.body
      if (s.state === seen) continue
      if (s.state === 'asked') {
        seen = 'asked'
        show({ at: 'asked', id, name: s.name, ...(s.platform ? { platform: s.platform } : {}), digits: s.digits, until: s.until })
        continue
      }
      // Paired or refused is what the person answered, in this window
      if (s.state === 'paired' || s.state === 'refused') return
      return show({ at: 'ended', why: s.state === 'left' ? 'left' : 'over' })
    }
  }
  void run().catch((err: unknown) => {
    if (!stopped) show({ at: 'failed', code: 'FAILED', message: err instanceof Error ? err.message : String(err) })
  })
  return {
    stop: () => {
      stopped = true
      takeBack()
    }
  }
}
