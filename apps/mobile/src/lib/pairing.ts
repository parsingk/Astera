// One pairing at a time, as the camera, the code screen and the screen of its steps share it, and what each way of failing
// says to the person.
import type { MobileClient, PairFailure, PairStep } from '../../../../packages/mobile-client/src'
import type { Key } from '../words'
import type { Net } from './link'

export interface Pairing {
  /** Null before the first step, and once it was left. */
  step(): PairStep | null
  on(cb: () => void): () => void
  /** False where one is on its way or its end is still shown. */
  start(text: string): boolean
  /** What the camera sees, many times a second. `other`: no code of ours; `spent`: one that has failed for good already. */
  scan(text: string): 'taken' | 'busy' | 'other' | 'spent'
  /** The same code once more. */
  again(): void
  /** Calls off what is on its way, and forgets how it ended. */
  leave(): void
}

export function createPairing(pair: MobileClient['pair'], phoneName: () => string): Pairing {
  let run: { text: string; step: PairStep | null; cancel(): void } | null = null
  let spent: string | null = null
  const listeners = new Set<() => void>()
  const tell = (): void => listeners.forEach((cb) => cb())
  const over = (s: PairStep | null): boolean => s?.at === 'failed' || s?.at === 'paired'

  const begin = (text: string): void => {
    const mine = { text, step: null as PairStep | null, cancel: () => {} }
    run = mine
    // A code that is none ends it before this answers
    mine.cancel = pair(text, phoneName(), (s) => {
      if (run !== mine) return
      mine.step = s
      if (s.at === 'failed' && s.why !== 'cancelled' && failureView(s.why, 'other').then === 'scan') spent = text
      tell()
    }).cancel
  }

  const start = (text: string): boolean => {
    if (run) return false
    begin(plain(text))
    return true
  }
  const leave = (): void => {
    const was = run
    run = null
    if (was && !over(was.step)) was.cancel()
    tell()
  }

  return {
    step: () => run?.step ?? null,
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    start,
    scan: (text) => {
      if (run) return 'busy'
      if (plain(text) === spent) return 'spent'
      start(text)
      const s = run!.step
      if (s?.at !== 'failed' || s.why !== 'not-a-code') return 'taken'
      leave()
      return 'other'
    },
    again: () => {
      if (!run) return
      begin(run.text)
      tell()
    },
    leave
  }
}

/** A code has no space in it; one that was copied or sent may. */
const plain = (text: string): string => text.replace(/\s+/g, '')

export interface FailureView {
  title: Key
  /** None where the screen asks its three questions instead. */
  sub?: Key
  then: 'scan' | 'again' | 'settings' | null
}

const FAILURES: Readonly<Record<Exclude<PairFailure, 'cancelled'>, FailureView>> = {
  'not-a-code': { title: 'failed.not-a-code', sub: 'failed.not-a-code.sub', then: 'scan' },
  'phone-older': { title: 'failed.phone-older', sub: 'failed.phone-older.sub', then: null },
  'computer-older': { title: 'failed.computer-older', sub: 'failed.computer-older.sub', then: null },
  unreachable: { title: 'failed.unreachable', then: 'again' },
  'other-computer': { title: 'failed.other-computer', sub: 'failed.other-computer.sub', then: 'scan' },
  off: { title: 'failed.off', sub: 'failed.off.sub', then: 'scan' },
  used: { title: 'failed.used', sub: 'failed.used.sub', then: 'scan' },
  ended: { title: 'failed.ended', sub: 'failed.ended.sub', then: 'scan' },
  refused: { title: 'failed.refused', sub: 'failed.refused.sub', then: 'scan' },
  failed: { title: 'failed.failed', sub: 'failed.failed.sub', then: 'scan' }
}
const DENIED: FailureView = { title: 'failed.denied', sub: 'failed.denied.sub', then: 'settings' }
export const failureView = (why: Exclude<PairFailure, 'cancelled'>, net: Net): FailureView => (why === 'unreachable' && net === 'denied' ? DENIED : FAILURES[why])

const SYSTEMS = new Map([['win32', 'Windows'], ['darwin', 'macOS'], ['linux', 'Linux']])
/** Node's word for a system, as people call it. */
export const systemName = (platform: string): string => SYSTEMS.get(platform) ?? platform
