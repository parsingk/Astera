// The guests of remote preview tabs (remote preview design §7.5, §7.9): which Runtime a guest belongs to, and the local
// ports a page of that Runtime may move the tab to. Built in index.ts beside agentGuests, because the attach and
// navigation guard installed there asks it on every move; ipc.ts fills it: a partition when it is prepared, and the
// ports from the forwards' registry once that exists.
export interface RemoteGuests {
  /** A Runtime's remote preview partition was prepared: its guests are known by the session they live in. */
  note(session: object, runtimeId: string): void
  /** The Runtime a guest's pages come from, or null for a guest of any other partition. */
  runtimeOf(guest: { session: object }): string | null
  /** The local ports that are this Runtime's own now (PreviewForwards.localPorts); none until `portsFrom` was called. */
  localPorts(runtimeId: string): number[]
  portsFrom(ports: (runtimeId: string) => number[]): void
}

export function createRemoteGuests(): RemoteGuests {
  const runtimes = new WeakMap<object, string>()
  let ports: (runtimeId: string) => number[] = () => []
  return {
    note: (session, runtimeId) => void runtimes.set(session, runtimeId),
    runtimeOf: (guest) => runtimes.get(guest.session) ?? null,
    localPorts: (runtimeId) => ports(runtimeId),
    portsFrom: (fn) => void (ports = fn)
  }
}
