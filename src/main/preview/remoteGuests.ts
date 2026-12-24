// The guests of remote preview tabs (remote preview design §7.5, §7.9): which Runtime a guest belongs to, and that
// Runtime's forwards, out of which the guard picks the ports a page may move its tab to. Built in index.ts beside agentGuests, because the attach and
// navigation guard installed there asks it on every move; ipc.ts fills it: a partition when it is prepared, and the
// ports from the forwards' registry once that exists.
export interface RemoteGuests {
  /** A Runtime's remote preview partition was prepared: its guests are known by the session they live in. */
  note(session: object, runtimeId: string): void
  /** The Runtime a guest's pages come from, or null for a guest of any other partition. */
  runtimeOf(guest: { session: object }): string | null
  /** This Runtime's forwards now, each as its local port and the remote port it is (PreviewForwards.ports); none
   *  until `portsFrom` was called. */
  ports(runtimeId: string): Array<{ local: number; port: number }>
  portsFrom(ports: (runtimeId: string) => Array<{ local: number; port: number }>): void
}

export function createRemoteGuests(): RemoteGuests {
  const runtimes = new WeakMap<object, string>()
  let ports: (runtimeId: string) => Array<{ local: number; port: number }> = () => []
  return {
    note: (session, runtimeId) => void runtimes.set(session, runtimeId),
    runtimeOf: (guest) => runtimes.get(guest.session) ?? null,
    ports: (runtimeId) => ports(runtimeId),
    portsFrom: (fn) => void (ports = fn)
  }
}
