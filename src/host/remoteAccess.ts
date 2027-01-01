// Whom remote-runtime.json lets in (Mobile M1 design §5): computers, phones, or both, over one Gateway. The Gateway runs while
// either may connect, so turning one off does not end it, and what that one had open is closed here instead.
import { computersOpen, phonesOpen, type RemoteSettings } from '../core/remote/settings'
import type { ControllerRegistry } from './controllers'
import type { PhoneRegistry } from './phones'

export interface RemoteAccess {
  /** Takes in the file as it was just read. */
  apply(s: RemoteSettings): void
  computers(): boolean
  phones(): boolean
  /** Where phones connect, here or not at this moment. */
  phonesListen(): string[]
  /** Either: the Host then stays up for them. */
  open(): boolean
}

export function createRemoteAccess(d: {
  controllers: Pick<ControllerRegistry, 'closeAll' | 'dropPairings'>
  phones: Pick<PhoneRegistry, 'closeAll' | 'dropOffers'>
  /** Closes connections; the other side is told `code`. */
  close(conns: Array<{ linkGen: number; conn: string }>, code: string): void
}): RemoteAccess {
  let on = { computers: false, phones: false }
  let phonesListen: string[] = []
  return {
    apply: (s) => {
      const was = on
      on = { computers: computersOpen(s), phones: phonesOpen(s) }
      phonesListen = s.phonesListen ?? []
      if (was.computers && !on.computers) {
        // A code made before must not pair once Remote is on again
        d.controllers.dropPairings()
        // Not that they are no longer paired: a computer told so would never try again
        d.close(d.controllers.closeAll(), 'RUNTIME_OFFLINE')
      }
      if (was.phones && !on.phones) {
        d.phones.dropOffers()
        d.close(d.phones.closeAll(), 'PHONE_OFF')
      }
    },
    computers: () => on.computers,
    phones: () => on.phones,
    phonesListen: () => phonesListen,
    open: () => on.computers || on.phones
  }
}
