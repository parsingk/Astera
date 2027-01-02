// What is said of a paired computer: which one the tabs are of, how it is reached, and what this phone may do there.
import type { ComputerView, JobRow, PhoneGrant, UsageRow } from '../../../../packages/mobile-client/src'
import type { NetworkKind } from '../../modules/astera-link'
import type { Say } from '../words'
import { jobSections } from './jobs'
import { systemName } from './pairing'

export const isGone = (c: Pick<ComputerView, 'state'>): boolean => c.state.at === 'ended' && c.state.why === 'not-paired'

/** The one the person chose. Where that is not there any more, one this phone is still paired with, else any. */
export const chosenOf = (all: readonly ComputerView[], chosen: string | null): ComputerView | undefined =>
  all.find((c) => c.runtimeId === chosen) ?? all.find((c) => !isGone(c)) ?? all[0]

const ACTIONS = 4
/** What this phone may do there, in one word. */
export function maySaid({ actions, namesOnly }: PhoneGrant, t: Say): string {
  if (actions.length === 0) return t(namesOnly ? 'may.names' : 'may.see')
  return t(actions.length === ACTIONS && !namesOnly ? 'may.all' : 'may.some')
}

const LAN = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:|fe80:)|\.local$/i
/** The range and the names Tailscale gives. */
const TAILSCALE = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\.ts\.net$/i
const NETWORKS = { wifi: 'way.wifi', mobile: 'way.mobile', vpn: 'way.vpn', other: 'way.other', none: 'way.none' } as const

export const networkSaid = (net: NetworkKind, t: Say): string => t(NETWORKS[net])
/** How a computer that is connected is reached. */
export const wayOf = (address: string, net: NetworkKind, t: Say): string =>
  TAILSCALE.test(address) ? 'Tailscale' : net === 'wifi' && LAN.test(address) ? t('way.lan') : networkSaid(net, t)

/** How many Jobs go on, as the lists have them. */
export function goingOn(jobs: readonly JobRow[], now: number): number {
  const { waiting, running } = jobSections(jobs, now)
  return waiting.length + running.length
}

/** Its version, and its system where that has a name. */
export function systemOf({ version, platform }: { version: string; platform: string }): string {
  const name = systemName(platform)
  return name === platform ? version : `${version}, ${name}`
}

export interface Bar {
  label: string
  percent: number
}
/** Those of an account's two windows that are known. */
export const usageBars = ({ session, weekly }: UsageRow, t: Say): Bar[] =>
  ([['usage.session', session], ['usage.weekly', weekly]] as const).flatMap(([label, percent]) => (percent === null ? [] : [{ label: t(label), percent }]))
/** From here on a bar warns. */
export const NEARLY_FULL = 80
