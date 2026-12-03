// The one desktop notification of a revocation (PE-D part 2a): main reads the Host's plugin list on a timer, and a plugin
// it saw turned on and now sees turned off with a revocation was turned off by the catalog. Told once per id and
// version. The first read is a baseline: what was already off when the app opened was not seen happening.

export interface RevokedWatch {
  /** The Host's `plugins-list` answer, as main read it. */
  seen(body: unknown): void
}

export function createRevokedWatch(d: { notify: (p: { id: string; name: string; version: string }) => void }): RevokedWatch {
  let on: Set<string> | null = null
  const told = new Set<string>()
  return {
    seen(body) {
      const list = typeof body === 'object' && body !== null ? (body as { plugins?: unknown }).plugins : undefined
      if (!Array.isArray(list)) return
      const rows = list.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null && typeof (r as { id?: unknown }).id === 'string')
      const before = on
      on = new Set(rows.filter((r) => r.enabled === true).map((r) => r.id as string))
      if (before === null) return
      for (const r of rows) {
        const id = r.id as string
        const version = typeof r.version === 'string' ? r.version : ''
        if (r.enabled === true || typeof r.revoked !== 'string' || !before.has(id) || told.has(`${id}@${version}`)) continue
        told.add(`${id}@${version}`)
        d.notify({ id, name: typeof r.displayName === 'string' && r.displayName !== '' ? r.displayName : id, version })
      }
    }
  }
}
