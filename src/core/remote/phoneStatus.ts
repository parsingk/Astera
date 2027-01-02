// A paired phone and a QR code as they are shown to a person (Mobile M1 design §6, §11): what the Host answers, and what
// Settings and the command line draw.
import type { GatewayState } from './gatewayState'
import type { PhoneGrant } from './phoneGrant'

export type PhonePlatform = 'ios' | 'android'

/** One phone as the person sees it. */
export interface PhoneRow {
  /** `ph_` and a hash of the phone's key. */
  id: string
  name: string
  platform?: PhonePlatform
  /** The app's version, as it said at its last sign-in. */
  version?: string
  addedAt: string
  lastSeenAt: string | null
  grant: PhoneGrant
  connected: boolean
  /** When it has to be paired again, unless it connects before. */
  endsAt: string
}

/** What a QR code has come to. `gone`: replaced, cancelled, or of a Host that ended. */
export type PhoneOfferState =
  | { state: 'waiting'; expiresAt: string }
  | { state: 'asked'; name: string; platform?: PhonePlatform; digits: string; until: string }
  | { state: 'paired'; phone: string }
  | { state: 'refused' | 'left' | 'expired' | 'failed' | 'gone' }

/** A project a phone can be let see. `gone`: its folder is not there, so nothing can be started in it. */
export interface PhoneProject {
  id: string
  name: string
  gone?: true
}

/** The Host's answer to `phones-status`. */
export interface PhonesStatus {
  on: boolean
  gateway: GatewayState
  /** The addresses a phone can connect at now: of the chosen ones, those this computer has and could listen at. */
  at: string[]
  /** This computer's name, as a phone will show it; null before it has a key. */
  name: string | null
  offer: ({ id: string } & PhoneOfferState) | null
  phones: PhoneRow[]
  projects: PhoneProject[]
  /** The phones changed or removed whose change is not on disk yet. */
  unsaved: string[]
}
