// How the Host process ends, as a number a supervisor can act on (remote runtime design §2.9, Phase 0).
//
// The app and the CLI start the Host detached, with its output ignored, and read none of these. They are for
// `astera runtime serve`, which restarts a Host that failed and must not restart one that only
// lost the bind race to a Host already serving the profile. Until now both ended with 0.
import { ADDRESS_TAKEN } from './server'

export const HOST_EXIT = {
  /** Another Host already serves this profile: not a failure, it serves everyone. */
  lostBindRace: 0,
  /** The Host key could not be made, so no client would believe this Host (kept from before). */
  keyFailure: 2,
  /** Listening failed for any other reason. */
  listenFailed: 3,
  /** No profile folder was given. */
  noProfile: 4,
  /** A newer version wrote this profile's records, and this one would read them wrong (remote update design §5.6): a
   *  person installs that version again or puts a copy back. */
  newerRecords: 5,
  /** It left so that the version installed over it can start (remote update design §5.5). The number `serve` ends with
   *  for the same reason. */
  updated: 75,
  /** An exception nobody caught: logged by name and frames, then the Host leaves (log.ts logUncaughtExceptions). */
  uncaught: 70
} as const

export function listenExitCode(err: unknown): number {
  return err instanceof Error && err.message === ADDRESS_TAKEN ? HOST_EXIT.lostBindRace : HOST_EXIT.listenFailed
}
