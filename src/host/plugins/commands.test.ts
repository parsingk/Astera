import { describe, it, expect, vi } from 'vitest'
import { PLUGIN_COMMANDS, pluginsCommand } from './commands'
import type { PluginManager } from './manager'
import type { PluginAudit, PluginAuditRecord } from '../../core/plugins/pluginAudit'

const fake = (): PluginManager & { calls: string[] } => {
  const calls: string[] = []
  const ok = (name: string, body: unknown = { ok: true }) => async () => {
    calls.push(name)
    return { status: 200, body }
  }
  return {
    calls,
    inspect: vi.fn(ok('inspect')),
    install: vi.fn(ok('install')),
    list: vi.fn(ok('list', { plugins: [] })),
    listNow: vi.fn(ok('listNow', { plugins: [] })),
    get: vi.fn(ok('get')),
    setEnabled: vi.fn(async (_id: unknown, enabled: boolean) => {
      calls.push(enabled ? 'enable' : 'disable')
      return { status: 200, body: { changed: enabled } }
    }),
    remove: vi.fn(ok('remove')),
    records: async () => [],
    startAll: async () => {},
    leaving: async () => {},
    progress: vi.fn(ok('progress', { changes: [] })),
    cancel: vi.fn(ok('cancel', { id: 'a', cancelled: true })),
    stopNpm: () => {},
    logs: vi.fn(ok('logs', { lines: [] })),
    doctor: vi.fn(ok('doctor', { ok: true, checks: [] })),
    settings: vi.fn(ok('settings', { fields: [] })),
    configure: vi.fn(ok('configure', { fields: [] })),
    audit: vi.fn(ok('audit', { entries: [] })),
    catalog: vi.fn(ok('catalog', { configured: false })),
    catalogConfigure: vi.fn(ok('catalogConfigure', { configured: true, changed: true })),
    catalogInspect: vi.fn(ok('catalogInspect')),
    catalogInstall: vi.fn(ok('catalogInstall')),
    safeMode: vi.fn(ok('safeMode', { safeMode: true, changed: true })),
    grants: vi.fn(ok('grants', { id: 'x', origins: [], secrets: [], storageBytes: 2 })),
    grantOrigin: vi.fn(ok('grantOrigin', { id: 'x', origins: [] })),
    revoke: vi.fn(ok('revoke', { id: 'x', origins: [], secrets: [], storageBytes: 2, changed: true })),
    holdDev: vi.fn(ok('holdDev', { id: 'x', held: true })),
    autoUpdate: vi.fn(ok('autoUpdate', { id: 'x', autoUpdate: true, changed: true })),
    devClientGone: vi.fn(async () => []),
    runtimeChanged: vi.fn()
  }
}

const run = (o: Partial<Parameters<typeof pluginsCommand>[0]> & { cmd: string }) => {
  const marks = { effects: 0 }
  const answer = pluginsCommand({ manager: fake(), args: {}, role: 'cli', marks, ...o })
  return { answer, marks }
}

describe('pluginsCommand', () => {
  it('names the twenty-five commands', () => {
    expect([...PLUGIN_COMMANDS]).toEqual([
      'plugins-inspect',
      'plugins-install',
      'plugins-list',
      'plugins-get',
      'plugins-enable',
      'plugins-disable',
      'plugins-remove',
      'plugins-logs',
      'plugins-doctor',
      'plugins-settings',
      'plugins-configure',
      'plugins-audit',
      'plugins-catalog',
      'plugins-catalog-configure',
      'plugins-catalog-inspect',
      'plugins-catalog-install',
      'plugins-safe-mode',
      'plugins-grants',
      'plugins-revoke',
      'plugins-grant-origin',
      'plugins-panel',
      'plugins-dev-hold',
      'plugins-auto-update',
      'plugins-progress',
      'plugins-cancel'
    ])
  })

  // PE-B part 3: dev holds its install by the connection it calls on; an agent's shell may not, nor a caller with none
  it("holds a dev install for the caller's connection, for the CLI and the app only", async () => {
    const manager = fake()
    const marks = { effects: 0 }
    expect(await pluginsCommand({ manager, cmd: 'plugins-dev-hold', args: { id: 'x' }, role: 'cli', socket: 12, marks })).toMatchObject({ status: 200 })
    expect(manager.holdDev).toHaveBeenCalledWith('x', 12)
    expect(await pluginsCommand({ manager, cmd: 'plugins-dev-hold', args: { id: 'x' }, role: 'cli', socket: 12, marks, agentRefusal: 'no' })).toMatchObject({ status: 403 })
    expect(await pluginsCommand({ manager, cmd: 'plugins-dev-hold', args: { id: 'x' }, role: 'mcp', socket: 12, marks })).toMatchObject({ status: 403 })
  })

  it('answers only this machine’s app and CLI', async () => {
    for (const role of ['mcp', 'controller', undefined] as const)
      expect(await run({ cmd: 'plugins-list', role }).answer).toEqual({ status: 403, body: { error: "plugins-list is for this machine's app and CLI only" } })
    expect((await run({ cmd: 'plugins-list', role: 'app' }).answer).status).toBe(200)
    expect((await run({ cmd: 'plugins-list', role: 'cli' }).answer).status).toBe(200)
  })

  it('refuses the changes to an agent’s shell and lets it read', async () => {
    for (const cmd of ['plugins-install', 'plugins-enable', 'plugins-disable', 'plugins-remove', 'plugins-configure'])
      expect(await run({ cmd, agentRefusal: 'not for agents' }).answer).toEqual({ status: 403, body: { error: 'not for agents' } })
    for (const cmd of ['plugins-inspect', 'plugins-list', 'plugins-get', 'plugins-logs', 'plugins-doctor', 'plugins-settings', 'plugins-audit'])
      expect((await run({ cmd, agentRefusal: 'not for agents' }).answer).status).toBe(200)
  })

  it('answers 501 on a Host with no plugin manager', async () => {
    expect(await run({ cmd: 'plugins-list', manager: undefined }).answer).toEqual({ status: 501, body: { error: 'this Host does not run plugins' } })
  })

  // Phase 2 step 4a: a package file is a third source
  it('hands a package file to inspect and install', async () => {
    const manager = fake()
    const call = (cmd: string, args: Record<string, unknown>) => pluginsCommand({ manager, cmd, args, role: 'cli', marks: { effects: 0 } })
    await call('plugins-inspect', { file: '/p/x-1.0.0.tgz' })
    await call('plugins-install', { file: '/p/x-1.0.0.tgz', grant: [], expect: { name: 'x', version: '1.0.0', sha256: 'ab' } })
    expect(manager.inspect).toHaveBeenCalledWith({ file: '/p/x-1.0.0.tgz' })
    expect(manager.install).toHaveBeenCalledWith({ file: '/p/x-1.0.0.tgz', grant: [], expect: { name: 'x', version: '1.0.0', sha256: 'ab' } })
  })

  it('hands each command its arguments', async () => {
    const manager = fake()
    const marks = { effects: 0 }
    const call = (cmd: string, args: Record<string, unknown>) => pluginsCommand({ manager, cmd, args, role: 'cli', marks })
    await call('plugins-inspect', { path: '/p' })
    await call('plugins-install', { path: '/p', grant: ['jobs.read'], expect: { name: 'x', version: '1.0.0' } })
    await call('plugins-install', { path: '/q', grant: [] })
    await call('plugins-install', { npm: '@acme/x', grant: [], expect: { name: '@acme/x', version: '1.0.0' } })
    await call('plugins-inspect', { npm: '@acme/x@^1' })
    await call('plugins-get', { id: 'x' })
    await call('plugins-enable', { id: 'x' })
    await call('plugins-disable', { id: 'y' })
    await call('plugins-remove', { id: 'z' })
    await call('plugins-logs', { id: 'x', lines: 20 })
    await call('plugins-doctor', { id: 'y' })
    await call('plugins-settings', { id: 'x' })
    await call('plugins-configure', { id: 'x', set: { a: '1' }, unset: ['b'] })
    expect(manager.inspect).toHaveBeenCalledWith({ path: '/p', npm: undefined })
    expect(manager.install).toHaveBeenNthCalledWith(1, { path: '/p', grant: ['jobs.read'], expect: { name: 'x', version: '1.0.0' } })
    expect(manager.install).toHaveBeenNthCalledWith(2, { path: '/q', grant: [] })
    // Plugins 2e: an npm package is a source beside a folder.
    expect(manager.install).toHaveBeenNthCalledWith(3, { npm: '@acme/x', grant: [], expect: { name: '@acme/x', version: '1.0.0' } })
    expect(manager.inspect).toHaveBeenLastCalledWith({ path: undefined, npm: '@acme/x@^1' })
    expect(manager.get).toHaveBeenCalledWith('x')
    expect(manager.setEnabled).toHaveBeenNthCalledWith(1, 'x', true)
    expect(manager.setEnabled).toHaveBeenNthCalledWith(2, 'y', false)
    expect(manager.remove).toHaveBeenCalledWith('z', {})
    expect(manager.logs).toHaveBeenCalledWith('x', 20)
    expect(manager.doctor).toHaveBeenCalledWith('y')
    expect(manager.settings).toHaveBeenCalledWith('x')
    expect(manager.configure).toHaveBeenCalledWith('x', { a: '1' }, ['b'])
  })

  it('marks one effect for a change that acted, and none for a read, a refusal or a change that changed nothing', async () => {
    expect((await (async () => { const r = run({ cmd: 'plugins-install' }); await r.answer; return r.marks })()).effects).toBe(1)
    expect((await (async () => { const r = run({ cmd: 'plugins-remove' }); await r.answer; return r.marks })()).effects).toBe(1)
    expect((await (async () => { const r = run({ cmd: 'plugins-enable' }); await r.answer; return r.marks })()).effects).toBe(1)
    // The fake's disable answers changed: false.
    expect((await (async () => { const r = run({ cmd: 'plugins-disable' }); await r.answer; return r.marks })()).effects).toBe(0)
    expect((await (async () => { const r = run({ cmd: 'plugins-list' }); await r.answer; return r.marks })()).effects).toBe(0)
    expect((await (async () => { const r = run({ cmd: 'plugins-install', role: 'mcp' }); await r.answer; return r.marks })()).effects).toBe(0)
    const refusing = fake()
    refusing.install = async () => ({ status: 400, body: { error: 'no' } })
    expect((await (async () => { const r = run({ cmd: 'plugins-install', manager: refusing }); await r.answer; return r.marks })()).effects).toBe(0)
  })
})

// Phase 2 gate, spec E3 "audit": every change a person makes, and every change refused, reaches the audit log
describe('pluginsCommand records changes in the audit log', () => {
  const recorder = (): PluginAudit & { recs: PluginAuditRecord[] } => {
    const recs: PluginAuditRecord[] = []
    // The time a change was asked for is the clock's: these tests are about what a record says
    return { recs, record: ({ at: _at, ...e }) => void recs.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
  }
  const answering = (body: unknown, status = 200) => async () => ({ status, body })

  it('records an install, an update with the version it replaced, and the grant', async () => {
    const audit = recorder()
    const manager = fake()
    const call = (args: Record<string, unknown>) => pluginsCommand({ manager, cmd: 'plugins-install', args, role: 'cli', marks: { effects: 0 }, audit })
    manager.install = vi.fn(
      answering({ id: 'acme.hello', version: '1.0.0', trust: 'trusted', permissions: ['events.subscribe', 'jobs.read'], source: { kind: 'folder', path: '/p/hello' } })
    )
    await call({ path: '/p/hello', grant: ['events.subscribe', 'jobs.read'] })
    manager.install = vi.fn(
      answering({
        id: 'acme.hello',
        version: '1.1.0',
        trust: 'restricted-ui',
        permissions: [],
        source: { kind: 'file', path: '/p/hello-1.1.0.tgz', sha256: 'abcdef0123456789abcdef' },
        replaced: '1.0.0'
      })
    )
    await call({ file: '/p/hello-1.1.0.tgz', grant: [] })
    manager.install = vi.fn(
      answering({ id: '@acme/x', version: '1.2.0', trust: 'trusted', permissions: [], source: { kind: 'npm', spec: '@acme/x@^1', version: '1.2.0' } })
    )
    await pluginsCommand({ manager, cmd: 'plugins-install', args: { npm: '@acme/x@^1', grant: [] }, role: 'app', marks: { effects: 0 }, audit })
    expect(audit.recs).toEqual([
      { plugin: 'acme.hello', event: 'installed', by: 'cli', version: '1.0.0', detail: 'trusted; granted events.subscribe, jobs.read; from /p/hello' },
      { plugin: 'acme.hello', event: 'updated', by: 'cli', version: '1.1.0', detail: 'was 1.0.0; restricted-ui; granted nothing; from /p/hello-1.1.0.tgz sha256 abcdef012345' },
      { plugin: '@acme/x', event: 'installed', by: 'app', version: '1.2.0', detail: 'trusted; granted nothing; from npm @acme/x@^1 (1.2.0)' }
    ])
  })

  // PE-D part 1 final review minor 8: the request id is the change's operation id, and its audit line names it
  it('hands an install its request id as the operation id, and the audit line carries the operation', async () => {
    const audit = recorder()
    const manager = fake()
    manager.install = vi.fn(answering({ id: 'acme.hello', version: '1.0.0', trust: 'trusted', permissions: [], source: { kind: 'folder', path: '/p/hello' }, operationId: 'req-1' }))
    await pluginsCommand({ manager, cmd: 'plugins-install', args: { path: '/p/hello', grant: [] }, role: 'cli', marks: { effects: 0 }, audit, requestId: 'req-1' })
    expect(manager.install).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'req-1' }))
    manager.catalogInstall = vi.fn(answering({ id: 'acme.hello', version: '1.1.0', trust: 'trusted', permissions: [], source: { kind: 'folder', path: '/p/hello' }, operationId: 'req-2', replaced: '1.0.0' }))
    await pluginsCommand({ manager, cmd: 'plugins-catalog-install', args: { id: 'acme.hello', grant: [] }, role: 'app', marks: { effects: 0 }, audit, requestId: 'req-2' })
    expect(manager.catalogInstall).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'req-2' }))
    expect(audit.recs.map((r) => r.detail)).toEqual(['trusted; granted nothing; from /p/hello; operation req-1', 'was 1.0.0; trusted; granted nothing; from /p/hello; operation req-2'])
  })

  // PE-D part 3 final review m8: what an install did with a removed plugin's kept data
  it('an install audit line says it used or deleted kept data', async () => {
    const audit = recorder()
    const manager = fake()
    const base = { id: 'acme.hello', version: '1.0.0', trust: 'trusted', permissions: [], source: { kind: 'folder', path: '/p/hello' } }
    manager.install = vi.fn(answering({ ...base, keptDataUsed: true }))
    await pluginsCommand({ manager, cmd: 'plugins-install', args: { path: '/p/hello', grant: [] }, role: 'cli', marks: { effects: 0 }, audit })
    manager.install = vi.fn(answering({ ...base, keptDataDeleted: true }))
    await pluginsCommand({ manager, cmd: 'plugins-install', args: { path: '/p/hello', grant: [] }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs.map((r) => r.detail)).toEqual([
      'trusted; granted nothing; from /p/hello; used the data kept from an earlier install',
      'trusted; granted nothing; from /p/hello; deleted the data kept from an install from another place'
    ])
  })

  it('records enable and disable only when they changed something', async () => {
    const audit = recorder()
    const manager = fake()
    manager.setEnabled = vi.fn(async (_id: unknown, enabled: boolean) => ({ status: 200, body: { id: 'p', version: '2.0.0', changed: enabled } }))
    await pluginsCommand({ manager, cmd: 'plugins-enable', args: { id: 'p' }, role: 'app', marks: { effects: 0 }, audit })
    await pluginsCommand({ manager, cmd: 'plugins-disable', args: { id: 'p' }, role: 'app', marks: { effects: 0 }, audit })
    expect(audit.recs).toEqual([{ plugin: 'p', event: 'enabled', by: 'app', version: '2.0.0' }])
  })

  // Final review M4: enabling a plugin that failed starts it again, which the record says
  it('records a re-enable that started a failed plugin again', async () => {
    const audit = recorder()
    const manager = fake()
    manager.setEnabled = vi.fn(async () => ({ status: 200, body: { id: 'p', version: '2.0.0', changed: true, restarted: true } }))
    await pluginsCommand({ manager, cmd: 'plugins-enable', args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs).toEqual([{ plugin: 'p', event: 'enabled', by: 'cli', version: '2.0.0', detail: 'started again' }])
  })

  // Final review M11: an agent's shell retrying in a loop is one line and a count
  it('groups a change refused again and again under one key', async () => {
    const keys: (string | undefined)[] = []
    const audit: PluginAudit = { record: (_e, k) => void keys.push(k), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    for (let i = 0; i < 2; i++)
      await pluginsCommand({ manager: fake(), cmd: 'plugins-install', args: { path: '/p/evil', grant: [] }, role: 'cli', agentRefusal: 'no', marks: { effects: 0 }, audit })
    expect(keys).toEqual(['/p/evil change-refused plugins-install', '/p/evil change-refused plugins-install'])
  })

  // PE-D part 3: what a removal kept, and deleteData passed through
  it('plugins-remove passes deleteData, and the audit line says what was kept', async () => {
    const audit = recorder()
    const manager = fake()
    manager.remove = vi.fn(answering({ id: 'p', version: '2.0.0', removed: true, kept: { settings: 2, storageBytes: 9, backups: 1, dir: '/x' }, deletedSecrets: ['a', 'b'] }))
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p', deleteData: true }, role: 'cli', marks: { effects: 0 }, audit })
    expect(manager.remove).toHaveBeenCalledWith('p', { deleteData: true })
    // Final review m9: kept data only, as Settings' Delete asks
    const only = fake()
    await pluginsCommand({ manager: only, cmd: 'plugins-remove', args: { id: 'p', keptOnly: true }, role: 'app', marks: { effects: 0 }, audit: recorder() })
    expect(only.remove).toHaveBeenCalledWith('p', { keptOnly: true })
    expect(audit.recs).toEqual([{ plugin: 'p', event: 'removed', by: 'cli', version: '2.0.0', detail: 'kept its settings and panel data; deleted 2 secrets' }])
    manager.remove = vi.fn(answering({ id: 'p', version: '2.0.0', removed: true, deletedSecrets: [] }))
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p', deleteData: true }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs.at(-1)).toEqual({ plugin: 'p', event: 'removed', by: 'cli', version: '2.0.0', detail: 'deleted its settings and data' })
    // Found by the real run: secrets deleted with nothing kept were not said, and one secret read "1 secrets"
    manager.remove = vi.fn(answering({ id: 'p', version: '2.0.0', removed: true, deletedSecrets: ['a'] }))
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs.at(-1)).toMatchObject({ event: 'removed', detail: 'deleted 1 secret' })
    manager.remove = vi.fn(answering({ id: 'p', version: '2.0.0', removed: true, kept: { settings: 1, storageBytes: 2, backups: 0, dir: '/x' }, deletedSecrets: [] }))
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs.at(-1)).toMatchObject({ event: 'removed', detail: 'kept its settings and panel data' })
    // Kept data is no longer only a dev removal's
    manager.remove = vi.fn(answering({ id: 'p', removed: false, keptDataDeleted: true }))
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs.at(-1)).toMatchObject({ event: 'removed', detail: 'deleted the kept data of a removed plugin' })
  })

  // Provider plugin SDK §8: a person's ask to end the sessions of the plugin's agents first reaches each change that waits for them
  it('passes endSessions to a removal, a turn off, an install and a catalog install', async () => {
    const manager = fake()
    manager.remove = vi.fn(answering({ id: 'p', version: '2.0.0', removed: true, deletedSecrets: [] }))
    manager.setEnabled = vi.fn(answering({ id: 'p', enabled: false, changed: true }))
    manager.install = vi.fn(answering({ id: 'p', version: '2.0.0' }))
    manager.catalogInstall = vi.fn(answering({ id: 'p', version: '2.0.0' }))
    const run = (cmd: string, args: Record<string, unknown>) => pluginsCommand({ manager, cmd, args, role: 'cli', marks: { effects: 0 }, audit: recorder() })
    await run('plugins-remove', { id: 'p', endSessions: true })
    expect(manager.remove).toHaveBeenCalledWith('p', { endSessions: true })
    await run('plugins-disable', { id: 'p', endSessions: true })
    expect(manager.setEnabled).toHaveBeenCalledWith('p', false, { endSessions: true })
    await run('plugins-disable', { id: 'p' })
    expect(manager.setEnabled).toHaveBeenLastCalledWith('p', false)
    await run('plugins-install', { path: '/p', grant: [], endSessions: true })
    expect(manager.install).toHaveBeenCalledWith(expect.objectContaining({ endSessions: true }))
    await run('plugins-catalog-install', { id: 'p', version: '2.0.0', grant: [], expect: {}, endSessions: true })
    expect(manager.catalogInstall).toHaveBeenCalledWith(expect.objectContaining({ endSessions: true }))
  })

  it('records a removal, with what could not be deleted', async () => {
    const audit = recorder()
    const manager = fake()
    manager.remove = vi.fn(answering({ id: 'p', version: '2.0.0', removed: true, warning: 'its settings or secrets could not be deleted (busy)' }))
    await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs).toEqual([{ plugin: 'p', event: 'removed', by: 'cli', version: '2.0.0', detail: 'its settings or secrets could not be deleted (busy)' }])
  })

  it('records configure by its keys, never a value', async () => {
    const audit = recorder()
    await pluginsCommand({
      manager: fake(),
      cmd: 'plugins-configure',
      args: { id: 'p', set: { channel: 'ops', token: 'tok-secret-1' }, unset: ['old'] },
      role: 'cli',
      marks: { effects: 0 },
      audit
    })
    expect(audit.recs).toEqual([{ plugin: 'p', event: 'configured', by: 'cli', detail: 'set channel, token; unset old' }])
    expect(JSON.stringify(audit.recs)).not.toContain('tok-secret-1')
    expect(JSON.stringify(audit.recs)).not.toContain('ops')
  })

  it('records a change refused to an agent’s shell, naming the plugin or where it was to come from', async () => {
    const audit = recorder()
    const call = (cmd: string, args: Record<string, unknown>) =>
      pluginsCommand({ manager: fake(), cmd, args, role: 'cli', agentRefusal: 'not for agents', marks: { effects: 0 }, audit })
    await call('plugins-remove', { id: 'p' })
    await call('plugins-install', { path: '/p/evil', grant: [] })
    await call('plugins-install', { npm: 'evil@1', grant: [] })
    expect(audit.recs).toEqual([
      { plugin: 'p', event: 'change-refused', by: 'cli', detail: 'plugins-remove: not for agents' },
      { plugin: '/p/evil', event: 'change-refused', by: 'cli', detail: 'plugins-install: not for agents' },
      { plugin: 'evil@1', event: 'change-refused', by: 'cli', detail: 'plugins-install: not for agents' }
    ])
  })

  // Screen check of the Phase 2 gate: a plugin starts inside its install and stops inside its removal, so a change
  // recorded once it was answered came after what it caused. Recorded at the moment it was asked for, it comes first.
  it('records a change at the moment it was asked for, so the start or stop it caused reads after it', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createPluginAudit, readPluginAudit } = await import('../../core/plugins/pluginAudit')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-audit-order-'))
    try {
      let clock = 0
      const now = () => ++clock
      const file = path.join(dir, 'audit.jsonl')
      const audit = createPluginAudit({ file, now })
      const manager = fake()
      manager.install = vi.fn(async () => {
        audit.record({ plugin: 'p', event: 'started' })
        return { status: 200, body: { id: 'p', version: '1.0.0', trust: 'trusted', permissions: [], source: { kind: 'folder', path: '/p' } } }
      })
      manager.remove = vi.fn(async () => {
        audit.record({ plugin: 'p', event: 'stopped' })
        return { status: 200, body: { id: 'p', version: '1.0.0', removed: true } }
      })
      await pluginsCommand({ manager, cmd: 'plugins-install', args: { path: '/p', grant: [] }, role: 'cli', marks: { effects: 0 }, audit, now })
      await pluginsCommand({ manager, cmd: 'plugins-remove', args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit, now })
      await audit.flushed()
      expect((await readPluginAudit([file], { lines: 10 })).map((e) => e.event)).toEqual(['installed', 'started', 'removed', 'stopped'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('records nothing for a read, a change that failed its checks, or a change that changed nothing', async () => {
    const audit = recorder()
    const manager = fake()
    manager.install = vi.fn(answering({ error: 'no' }, 400))
    for (const cmd of ['plugins-list', 'plugins-get', 'plugins-logs', 'plugins-doctor', 'plugins-settings', 'plugins-inspect', 'plugins-audit', 'plugins-install', 'plugins-disable'])
      await pluginsCommand({ manager, cmd, args: { id: 'p' }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs).toEqual([])
  })

  it('answers plugins-audit to the app and the CLI with what the manager reads, and marks no effect', async () => {
    const manager = fake()
    const marks = { effects: 0 }
    expect(await pluginsCommand({ manager, cmd: 'plugins-audit', args: { id: 'gone', lines: 5 }, role: 'app', marks })).toEqual({
      status: 200,
      body: { entries: [] }
    })
    expect(manager.audit).toHaveBeenCalledWith('gone', 5)
    expect(marks.effects).toBe(0)
  })
})

// The orch rigs never run index.ts, so its wiring is guarded by its text (as remoteSessions.test.ts does).
describe('index.ts gives the Host a plugin manager', () => {
  it('creates one for the profile and hands it to the orch', async () => {
    const { readFileSync } = await import('node:fs')
    const path = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.ts'), 'utf8')
    // PE-D part 2a: the Host checks the catalog by itself
    expect(src).toMatch(
      /const plugins = createPluginManager\(\{\s*profileDir,\s*hostVersion,\s*runtime: pluginRuntime,\s*log: \(m\) => log\.write\(m\),\s*calls: pluginCalls,\s*audit: pluginAudit,\s*watchCatalog: \{\},[^}]*onTurnedOff: \(id\) => panelBroker\.cancelAll\(id\),/
    )
    // Provider plugin SDK: the declared agents read again after each change, and what uses them asked before a change takes
    // them away (agentsInUse.test), Safe Mode and a revocation ending their sessions at once
    expect(src).toContain('onListChanged: () => readDeclaredAgents(),')
    expect(src).toContain('agentsInUse: async (pluginId) =>\n      agentsInUseOf(pluginId, {')
    expect(src).toContain('inFlight: wiring?.checks.externalInFlight() ?? new Set(),')
    expect(src).toContain('endAgentSessions: (ids) => endAgentSessions(ids)')
    expect(src).toContain('const declaredReader = createDeclaredReader({\n    list: () => plugins.listNow(),\n    sessions: () => [...(acpSessions?.rows() ?? []), ...agentTerminals.list()],')
    // PE-D part 1: the runtime's word feeds the manager's health check
    expect(src).toMatch(/onState: \(id, state, reason\) => plugins\.runtimeChanged\(id, state, reason\)/)
    expect(src).toMatch(/createHostOrch\(\{[\s\S]*?\n    plugins,\n/)
    // Phase 2 remaining (Plugin Inspector): the one counter the orch counts on and the manager answers from
    expect(src).toMatch(/const pluginCalls = createPluginCalls\(\)/)
    expect(src).toMatch(/createHostOrch\(\{[\s\S]*?\n    pluginCalls,\n/)
  })
  // Phase 2 gate, spec E3 "audit": one log in the plugins folder, for the runtime and the orch, written out on the way out
  it('gives the plugin runtime and the orch one audit log in the plugins folder, flushed when the Host leaves', async () => {
    const { readFileSync } = await import('node:fs')
    const path = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.ts'), 'utf8')
    expect(src).toMatch(/const pluginAudit = createPluginAudit\(\{ file: path\.join\(pluginsRoot\(profileDir\), AUDIT_FILE\)/)
    expect(src).toMatch(/const pluginRuntime = createPluginRuntime\(\{[\s\S]*?\n    audit: pluginAudit,\n/)
    expect(src).toMatch(/createHostOrch\(\{[\s\S]*?\n    plugins,\n    pluginAudit,\n/)
    const leave = src.slice(src.indexOf('const leave = '), src.indexOf('const hostVersion'))
    // Final review I1: drained, so a burst's count still open in its window reaches the file
    expect(leave).toContain('await disposeWithin(pluginAudit.drain(), LEAVE_LOG_FLUSH_CAP_MS')
  })
  // Plugin runtime design P2, P11: the Host's own executable on the launcher beside its bundle, enabled plugins started
  // once the Host listens, and stopped when it leaves.
  it('runs the enabled plugins from the Host start to its end', async () => {
    const { readFileSync } = await import('node:fs')
    const path = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.ts'), 'utf8')
    expect(src).toMatch(/const pluginRuntime = createPluginRuntime\(\{[\s\S]*?exec: process\.execPath,[\s\S]*?launcher: path\.join\(__dirname, 'plugin-host\.js'\)/)
    const listen = src.indexOf('server = await startHostServer(')
    expect(listen).toBeGreaterThan(0)
    expect(src.indexOf('void plugins.startAll()')).toBeGreaterThan(listen)
    // 2b final review I3: the leaving Host waits for its plugins, capped, while the orch still answers their last calls.
    const leave = src.slice(src.indexOf('const leave = '), src.indexOf('const hostVersion'))
    expect(leave).not.toContain('void pluginRuntime.stopAll()')
    // Started beside the workspaces and the spawns, so the three caps overlap and the way out stays within the wait
    // `host stop` gives it (HOST_STOP_WAIT_MS); awaited before the server closes.
    const started = leave.indexOf('const pluginsStopped = disposeWithin(pluginRuntime.stopAll(), PLUGIN_STOP_CAP_MS')
    expect(started).toBeGreaterThan(0)
    expect(started).toBeLessThan(leave.indexOf('workspaces.dispose()'))
    // PE-D part 3: a Host that leaves on its own settles its start, so it never counts toward a crash loop
    expect(leave.indexOf('const startSettled = plugins.leaving()')).toBeGreaterThan(started)
    expect(leave).toContain('await startSettled')
    const awaited = leave.indexOf('await pluginsStopped')
    expect(awaited).toBeGreaterThan(leave.indexOf('spawner.closeAndSettle'))
    expect(awaited).toBeLessThan(leave.indexOf('await server\n        .close()'))
  })
})

// Phase 4: the catalog's commands
describe('pluginsCommand and the catalog', () => {
  const recorder = (): PluginAudit & { recs: PluginAuditRecord[] } => {
    const recs: PluginAuditRecord[] = []
    return { recs, record: ({ at: _at, ...e }) => void recs.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
  }

  it('hands each catalog command its arguments', async () => {
    const manager = fake()
    const call = (cmd: string, args: Record<string, unknown>) => pluginsCommand({ manager, cmd, args, role: 'cli', marks: { effects: 0 } })
    await call('plugins-catalog', { refresh: true })
    await call('plugins-catalog-configure', { url: 'https://x.invalid/index.json', keys: [{ id: 'k', publicKey: 'p' }] })
    await call('plugins-catalog-inspect', { id: 'a', version: '1.0.0' })
    await call('plugins-catalog-install', { id: 'a', version: '1.0.0', grant: ['jobs.read'], expect: { name: 'a' } })
    expect(manager.catalog).toHaveBeenCalledWith({ refresh: true })
    expect(manager.catalogConfigure).toHaveBeenCalledWith({ url: 'https://x.invalid/index.json', keys: [{ id: 'k', publicKey: 'p' }] })
    expect(manager.catalogInspect).toHaveBeenCalledWith({ id: 'a', version: '1.0.0' })
    expect(manager.catalogInstall).toHaveBeenCalledWith({ id: 'a', version: '1.0.0', grant: ['jobs.read'], expect: { name: 'a' } })
  })

  // PE-D part 2b
  it('plugins-auto-update is a change refused to an agent’s shell, and audited', async () => {
    const audit = recorder()
    const manager = fake()
    expect((await pluginsCommand({ manager, cmd: 'plugins-auto-update', args: { id: 'a', on: true }, role: 'cli', agentRefusal: 'no', marks: { effects: 0 } })).status).toBe(403)
    const marks = { effects: 0 }
    expect((await pluginsCommand({ manager, cmd: 'plugins-auto-update', args: { id: 'a', on: true }, role: 'cli', marks, audit })).status).toBe(200)
    expect(manager.autoUpdate).toHaveBeenCalledWith({ id: 'a', on: true })
    expect(marks.effects).toBe(1)
    expect(audit.recs).toEqual([{ plugin: 'a', event: 'configured', by: 'cli', detail: 'auto-update on' }])
  })

  // PE-E part 1: what is being installed is a read; a cancel is a change, refused to an agent and audited
  it('plugins-cancel is a change refused to an agent, and is audited', async () => {
    const audit = recorder()
    const manager = fake()
    expect((await pluginsCommand({ manager, cmd: 'plugins-cancel', args: { id: 'a' }, role: 'cli', agentRefusal: 'no', marks: { effects: 0 } })).status).toBe(403)
    expect(await pluginsCommand({ manager, cmd: 'plugins-progress', args: {}, role: 'cli', agentRefusal: 'no', marks: { effects: 0 } })).toMatchObject({ status: 200, body: { changes: [] } })
    const marks = { effects: 0 }
    expect((await pluginsCommand({ manager, cmd: 'plugins-cancel', args: { id: 'a' }, role: 'cli', marks, audit })).status).toBe(200)
    expect(manager.cancel).toHaveBeenCalledWith('a')
    expect(marks.effects).toBe(1)
    expect(audit.recs).toEqual([{ plugin: 'a', event: 'cancelled', by: 'cli', detail: 'by a person' }])
  })

  it('refuses the catalog’s changes to an agent’s shell and lets it read the catalog', async () => {
    for (const cmd of ['plugins-catalog-configure', 'plugins-catalog-install'])
      expect((await run({ cmd, agentRefusal: 'not from an agent' }).answer).status, cmd).toBe(403)
    expect((await run({ cmd: 'plugins-catalog', agentRefusal: 'not from an agent' }).answer).status).toBe(200)
  })

  // PE-D part 2a: the manager records a version the catalog turned off itself, since its own check does it too
  it('records a catalog install with where it came from, and leaves a version the catalog turned off to the manager', async () => {
    const audit = recorder()
    const manager = fake()
    manager.catalogInstall = vi.fn(async () => ({
      status: 200,
      body: { id: 'acme.hello', version: '1.0.0', trust: 'restricted-ui', permissions: ['panels.register'], source: { kind: 'catalog', id: 'acme.hello', version: '1.0.0', sha256: 'abcdef0123456789', url: 'artifacts/hello.tgz' } }
    }))
    await pluginsCommand({ manager, cmd: 'plugins-catalog-install', args: { id: 'acme.hello', version: '1.0.0', grant: [] }, role: 'app', marks: { effects: 0 }, audit })
    manager.catalog = vi.fn(async () => ({ status: 200, body: { configured: true, plugins: [], disabled: ['acme.hello'] } }))
    await pluginsCommand({ manager, cmd: 'plugins-catalog', args: { refresh: true }, role: 'cli', marks: { effects: 0 }, audit })
    expect(audit.recs).toEqual([
      { plugin: 'acme.hello', event: 'installed', by: 'app', version: '1.0.0', detail: 'restricted-ui; granted panels.register; from the catalog artifacts/hello.tgz sha256 abcdef012345' }
    ])
  })
})

describe('pluginsCommand and Safe Mode', () => {
  it('hands plugins-safe-mode its switch, refuses it to an agent’s shell, and records it', async () => {
    const manager = fake()
    const recs: PluginAuditRecord[] = []
    const audit: PluginAudit = { record: ({ at: _at, ...e }) => void recs.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    await pluginsCommand({ manager, cmd: 'plugins-safe-mode', args: { on: true }, role: 'cli', marks: { effects: 0 }, audit })
    expect(manager.safeMode).toHaveBeenCalledWith({ on: true })
    expect(recs).toEqual([{ plugin: '*', event: 'disabled', by: 'cli', detail: 'Safe Mode on' }])
    expect((await run({ cmd: 'plugins-safe-mode', args: { on: true }, agentRefusal: 'no' }).answer).status).toBe(403)
  })
})

// Phase 4 final review I7: setting or forgetting the catalog and its keys is recorded, names only
describe('pluginsCommand records the catalog source', () => {
  it('records the address and key ids it was set with, and going back to the official catalog', async () => {
    const manager = fake()
    const recs: PluginAuditRecord[] = []
    const audit: PluginAudit = { record: ({ at: _at, ...e }) => void recs.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    manager.catalogConfigure = vi.fn(async () => ({ status: 200, body: { configured: true, url: '/r/index.json', keys: ['main', 'next'], changed: true } }))
    await pluginsCommand({ manager, cmd: 'plugins-catalog-configure', args: { url: '/r/index.json', keys: [{ id: 'main', publicKey: 'SECRETISH' }] }, role: 'app', marks: { effects: 0 }, audit })
    manager.catalogConfigure = vi.fn(async () => ({ status: 200, body: { configured: true, official: true, url: 'https://o.invalid/index.json', changed: true } }))
    await pluginsCommand({ manager, cmd: 'plugins-catalog-configure', args: { clear: true }, role: 'cli', marks: { effects: 0 }, audit })
    expect(recs).toEqual([
      { plugin: '*', event: 'configured', by: 'app', detail: 'catalog set: /r/index.json, keys main, next' },
      { plugin: '*', event: 'configured', by: 'cli', detail: 'catalog set back to the official one' }
    ])
    expect(JSON.stringify(recs)).not.toContain('SECRETISH')
  })
})

// PE-B part 1: what a plugin was allowed, seen and taken back; a grant from a prompt and the panel's calls come from the app
describe('the broker commands', () => {
  const withBroker = (): PluginManager & { calls: string[] } => {
    const m = fake()
    const ok = (name: string, body: unknown) => async () => {
      m.calls.push(name)
      return { status: 200, body }
    }
    return Object.assign(m, {
      grants: vi.fn(ok('grants', { id: 'x', origins: [], secrets: [], storageBytes: 2 })),
      grantOrigin: vi.fn(ok('grantOrigin', { id: 'x', origins: [{ origin: 'https://a.com', access: 'read', private: false, at: 1, by: 'prompt' }] })),
      revoke: vi.fn(ok('revoke', { id: 'x', origins: [], secrets: [], storageBytes: 2, changed: true }))
    })
  }
  it('plugins-grant-origin and plugins-panel are refused to the CLI', async () => {
    for (const cmd of ['plugins-grant-origin', 'plugins-panel']) {
      const a = await pluginsCommand({ manager: withBroker(), cmd, args: { id: 'x' }, role: 'cli', marks: { effects: 0 } })
      expect(a.status, cmd).toBe(403)
      expect((a.body as { error: string }).error).toBe(`${cmd} is for the app's panels only`)
    }
  })
  it('plugins-revoke is refused to an agent shell', async () => {
    const m = withBroker()
    const a = await pluginsCommand({ manager: m, cmd: 'plugins-revoke', args: { id: 'x', origin: 'https://a.com' }, role: 'cli', agentRefusal: 'not from an agent', marks: { effects: 0 } })
    expect(a.status).toBe(403)
    expect(m.calls).not.toContain('revoke')
  })
  it('lists grants for the CLI and the app', async () => {
    const m = withBroker()
    const a = await pluginsCommand({ manager: m, cmd: 'plugins-grants', args: { id: 'x' }, role: 'cli', marks: { effects: 0 } })
    expect(a.status).toBe(200)
    expect(m.grants).toHaveBeenCalledWith('x')
  })
  it('a grant and a revoke are audited by name', async () => {
    const records: PluginAuditRecord[] = []
    const audit: PluginAudit = { record: (e) => void records.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    const m = withBroker()
    await pluginsCommand({ manager: m, cmd: 'plugins-grant-origin', args: { id: 'x', origin: 'https://a.com', access: 'read', private: true }, role: 'app', marks: { effects: 0 }, audit })
    await pluginsCommand({ manager: m, cmd: 'plugins-revoke', args: { id: 'x', origin: 'https://a.com' }, role: 'cli', marks: { effects: 0 }, audit })
    await pluginsCommand({ manager: m, cmd: 'plugins-revoke', args: { id: 'x', secret: 'token' }, role: 'app', marks: { effects: 0 }, audit })
    await pluginsCommand({ manager: m, cmd: 'plugins-revoke', args: { id: 'x', storage: true }, role: 'app', marks: { effects: 0 }, audit })
    expect(records.map((r) => `${r.plugin} ${r.event} ${r.by} ${r.detail}`)).toEqual([
      'x access-granted app https://a.com read private',
      'x access-removed cli origin https://a.com',
      'x access-removed app secret token',
      'x access-removed app stored state'
    ])
  })
  it('answers plugins-panel with 501 when no broker serves it', async () => {
    const a = await pluginsCommand({ manager: withBroker(), cmd: 'plugins-panel', args: { op: 'storage' }, role: 'app', marks: { effects: 0 } })
    expect(a.status).toBe(501)
  })
})

// PE-B part 1: astera plugins grants --revoke-origin and --delete-secret take one back, as plugins-revoke does
describe('plugins grants with a flag that takes one back', () => {
  const m = (): PluginManager & { calls: string[] } => fake()
  it('takes an origin back as plugins-revoke, and a secret', async () => {
    const mm = m()
    expect((await pluginsCommand({ manager: mm, cmd: 'plugins-grants', args: { id: 'x', revokeOrigin: 'https://a.com' }, role: 'cli', marks: { effects: 0 } })).status).toBe(200)
    expect(mm.revoke).toHaveBeenCalledWith({ id: 'x', origin: 'https://a.com', secret: undefined, storage: undefined })
    await pluginsCommand({ manager: mm, cmd: 'plugins-grants', args: { id: 'x', deleteSecret: 'token' }, role: 'cli', marks: { effects: 0 } })
    expect(mm.revoke).toHaveBeenLastCalledWith({ id: 'x', origin: undefined, secret: 'token', storage: undefined })
    expect(mm.grants).not.toHaveBeenCalled()
  })
  it('is refused to an agent shell, and with both flags', async () => {
    const mm = m()
    expect((await pluginsCommand({ manager: mm, cmd: 'plugins-grants', args: { id: 'x', revokeOrigin: 'https://a.com' }, role: 'cli', agentRefusal: 'no', marks: { effects: 0 } })).status).toBe(403)
    expect((await pluginsCommand({ manager: mm, cmd: 'plugins-grants', args: { id: 'x', revokeOrigin: 'https://a.com', deleteSecret: 't' }, role: 'cli', marks: { effects: 0 } })).status).toBe(400)
    expect(mm.revoke).not.toHaveBeenCalled()
    // Reading the grants stays open to an agent's shell
    expect((await pluginsCommand({ manager: mm, cmd: 'plugins-grants', args: { id: 'x' }, role: 'cli', agentRefusal: 'no', marks: { effects: 0 } })).status).toBe(200)
  })
})
