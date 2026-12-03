// One change per plugin at a time (PE-D part 1, spec §5.1 "plugin instance별 lock 및 idempotent operation ID"). A change
// (an install, an update, a rollback) of an id waits behind other work on that id, but is refused while another change
// of it runs or waits, naming that change's operation; other work (an enable, a configure, a removal) waits its turn.
// Different ids never wait on each other. The manager takes a plugin's lock before its global registry queue, never the
// reverse, so the two cannot deadlock.

/** A change refused because another change to the same plugin is running or waiting. */
export class PluginBusy extends Error {
  constructor(
    readonly id: string,
    readonly operationId: string
  ) {
    super(`a change to ${id} is already running (operation ${operationId})`)
  }
}

export interface PluginLocks {
  /** Runs `fn` holding `id`'s lock: after the work queued on `id` before it. A `change` while another change of `id` is
   *  running or waiting rejects with PluginBusy at once. */
  run<T>(id: string, kind: 'change' | 'other', operationId: string, fn: () => Promise<T>): Promise<T>
}

export function createPluginLocks(): PluginLocks {
  const tails = new Map<string, Promise<void>>()
  /** The operation of the change queued or running for each id. */
  const changes = new Map<string, string>()
  return {
    run<T>(id: string, kind: 'change' | 'other', operationId: string, fn: () => Promise<T>): Promise<T> {
      if (kind === 'change') {
        const running = changes.get(id)
        if (running !== undefined) return Promise.reject(new PluginBusy(id, running))
        changes.set(id, operationId)
      }
      const before = tails.get(id) ?? Promise.resolve()
      // The change's mark goes as it ends, before its caller hears: a change asked for right after is not refused
      const result = before.then(async () => {
        try {
          return await fn()
        } finally {
          if (kind === 'change' && changes.get(id) === operationId) changes.delete(id)
        }
      })
      const settled = result.then(
        () => {},
        () => {}
      )
      tails.set(id, settled)
      void settled.then(() => {
        if (tails.get(id) === settled) tails.delete(id)
      })
      return result
    }
  }
}
