import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { approvalMessage, approvalOf, configureArgs, configureStdinError, doctorEnd, installPlugin } from './plugins'
import { USAGE } from '../core/orchestration/cliUsage'
import { PLUGIN_DECLARATIVE_NOTICE, PLUGIN_RESTRICTED_UI_NOTICE, PLUGIN_TRUST_WARNING } from '../core/plugins/manifest'

const INSPECTION = {
  id: '@acme/astera-jira',
  name: '@acme/astera-jira',
  displayName: 'Jira',
  version: '1.0.0',
  apiVersion: '1',
  entry: './dist/plugin.js',
  capabilities: [],
  permissions: ['jobs.read', 'jobs.create'],
  compatible: true
}

/** A Host that answers inspect with `inspection` and records every call. */
const host = (inspection: { status: number; body: unknown } = { status: 200, body: INSPECTION }) => {
  const calls: { cmd: string; args: Record<string, unknown>; request: string | undefined }[] = []
  const call = async (cmd: string, args: Record<string, unknown>, request: string | undefined) => {
    calls.push({ cmd, args, request })
    return cmd === 'plugins-inspect' ? inspection : { status: 200, body: { id: '@acme/astera-jira', installed: true } }
  }
  return { calls, call }
}

const CWD = path.resolve('/work/plugins')

describe('installPlugin', () => {
  it('resolves --path against the shell’s folder and asks for approval without --yes or --grant, installing nothing', async () => {
    const h = host()
    const r = await installPlugin({ args: { path: 'jira' }, cwd: CWD, request: 'req-1', call: h.call })
    expect(r).toEqual({ approve: INSPECTION })
    expect(h.calls).toEqual([{ cmd: 'plugins-inspect', args: { path: path.join(CWD, 'jira') }, request: undefined }])
  })

  it('grants what the plugin asks for with --yes, pinning what it showed, under the request id', async () => {
    const h = host()
    const r = await installPlugin({ args: { path: 'jira', yes: true }, cwd: CWD, request: 'req-1', call: h.call })
    expect(r).toEqual({ status: 200, body: { id: '@acme/astera-jira', installed: true } })
    expect(h.calls[1]).toEqual({
      cmd: 'plugins-install',
      args: { path: path.join(CWD, 'jira'), grant: ['jobs.read', 'jobs.create'], expect: { name: '@acme/astera-jira', version: '1.0.0' } },
      request: 'req-1'
    })
  })

  // Provider plugin SDK §8: an update of a plugin whose agents are in use ends their sessions first only when asked
  it('asks the Host to end the sessions of its agents first with --end-sessions, and only then', async () => {
    const h = host()
    await installPlugin({ args: { path: 'jira', yes: true, endSessions: true }, cwd: CWD, request: 'req-1', call: h.call })
    expect(h.calls[1].args.endSessions).toBe(true)
    const plain = host()
    await installPlugin({ args: { path: 'jira', yes: true }, cwd: CWD, request: 'req-1', call: plain.call })
    expect(plain.calls[1].args).not.toHaveProperty('endSessions')
    // Each change that waits for them takes the flag
    for (const cmd of ['plugins-install', 'plugins-catalog-install', 'plugins-rollback', 'plugins-disable', 'plugins-remove'] as const)
      expect(USAGE[cmd].flags?.map((f) => f.name), cmd).toContain('end-sessions')
  })

  it('grants exactly the --grant list, trimmed, and it wins over --yes', async () => {
    const h = host()
    await installPlugin({ args: { path: '/abs/jira', grant: 'jobs.read, jobs.create,', yes: true }, cwd: CWD, request: undefined, call: h.call })
    expect(h.calls[1].args.grant).toEqual(['jobs.read', 'jobs.create'])
    expect(h.calls[1].args.path).toBe(path.resolve('/abs/jira'))
  })

  it('takes an empty --grant as granting nothing', async () => {
    const h = host()
    await installPlugin({ args: { path: 'jira', grant: '' }, cwd: CWD, request: undefined, call: h.call })
    expect(h.calls[1].args.grant).toEqual([])
  })

  it('hands back an inspection the Host refused, and an answer that never came', async () => {
    const refused = host({ status: 400, body: { error: 'no package.json in /work/plugins/jira' } })
    expect(await installPlugin({ args: { path: 'jira', yes: true }, cwd: CWD, request: undefined, call: refused.call })).toEqual({
      status: 400,
      body: { error: 'no package.json in /work/plugins/jira' }
    })
    expect(refused.calls).toHaveLength(1)
    const gone = { calls: 0, call: async () => ({ unreachable: 'no Host' }) }
    expect(await installPlugin({ args: { path: 'jira', yes: true }, cwd: CWD, request: undefined, call: gone.call })).toEqual({ unreachable: 'no Host' })
  })

  // Final review m4: the parser reads a bare --grant as true, which must not fall through to --yes's grant-everything.
  it('refuses a --grant with no list, pointing to the empty one', async () => {
    const h = host()
    expect(await installPlugin({ args: { path: 'jira', grant: true, yes: true }, cwd: CWD, request: undefined, call: h.call })).toEqual({
      status: 400,
      body: { error: '--grant needs a list of permissions; --grant "" grants none' }
    })
    expect(h.calls).toEqual([])
  })

  it('refuses a missing source, or both, before asking the Host', async () => {
    const h = host()
    expect(await installPlugin({ args: { yes: true }, cwd: CWD, request: undefined, call: h.call })).toEqual({
      status: 400,
      body: { error: 'plugins install needs --path <folder>, --npm <package> or --file <package.tgz>' }
    })
    expect(await installPlugin({ args: { path: 'jira', npm: '@acme/astera-jira', yes: true }, cwd: CWD, request: undefined, call: h.call })).toEqual({
      status: 400,
      body: { error: 'plugins install takes one of --path, --npm and --file' }
    })
    expect(await installPlugin({ args: { path: 'jira', file: 'jira.tgz', yes: true }, cwd: CWD, request: undefined, call: h.call })).toEqual({
      status: 400,
      body: { error: 'plugins install takes one of --path, --npm and --file' }
    })
    expect(h.calls).toEqual([])
  })

  // Phase 2 step 4a: a package `plugins pack` made, by its file, resolved against the shell's folder; the sha256 shown is
  // the one installed
  it('inspects and installs a package file, pinning the sha256 it showed', async () => {
    const h = host({ status: 200, body: { ...INSPECTION, trust: 'trusted', source: { file: path.join(CWD, 'jira.tgz'), sha256: 'ab12' } } })
    const r = await installPlugin({ args: { file: 'jira.tgz', yes: true }, cwd: CWD, request: 'req-1', call: h.call })
    expect(r).toEqual({ status: 200, body: { id: '@acme/astera-jira', installed: true } })
    expect(h.calls).toEqual([
      { cmd: 'plugins-inspect', args: { file: path.join(CWD, 'jira.tgz') }, request: undefined },
      {
        cmd: 'plugins-install',
        args: { file: path.join(CWD, 'jira.tgz'), grant: ['jobs.read', 'jobs.create'], expect: { name: '@acme/astera-jira', version: '1.0.0', trust: 'trusted', sha256: 'ab12' } },
        request: 'req-1'
      }
    ])
  })

  // Plugins 2e (spec §12): a plugin published on npm, inspected and approved as a folder is.
  it('inspects and installs an npm package by the spec as given, pinning the version it showed', async () => {
    const h = host()
    const r = await installPlugin({ args: { npm: '@acme/astera-jira@^1.0.0', yes: true }, cwd: CWD, request: 'req-1', call: h.call })
    expect(r).toEqual({ status: 200, body: { id: '@acme/astera-jira', installed: true } })
    expect(h.calls).toEqual([
      { cmd: 'plugins-inspect', args: { npm: '@acme/astera-jira@^1.0.0' }, request: undefined },
      {
        cmd: 'plugins-install',
        args: { npm: '@acme/astera-jira@^1.0.0', grant: ['jobs.read', 'jobs.create'], expect: { name: '@acme/astera-jira', version: '1.0.0' } },
        request: 'req-1'
      }
    ])
    expect(await installPlugin({ args: { npm: '@acme/astera-jira' }, cwd: CWD, request: undefined, call: host().call })).toEqual({ approve: INSPECTION })
  })
})

// PE-D part 1 (source pinning): an install from another source says where the installed copy came from, and --yes carries
// back the key the inspect gave, as it carries the version
describe('a source change', () => {
  const CHANGED = { ...INSPECTION, installed: { version: '0.9.0', enabled: true, source: { kind: 'folder', path: '/a' }, sourceChange: true, replaces: 'folder:/a' } }

  it('the approval names the source it replaces when it changes', () => {
    expect(approvalMessage(CHANGED)).toContain('It replaces 0.9.0 installed from the folder /a.')
    // Plugin agent tools design §1: the tools an agent may call, the ones that change things named
    const tools = { ...INSPECTION, agentTools: [{ name: 'query', title: 'Run a read', effect: 'read' }, { name: 'write', title: 'Run a write', effect: 'change' }] }
    expect(approvalMessage(tools)).toContain(' Agents may call its tools: query, write (write changes things, each time with your approval in its panel).')
    expect(approvalMessage({ ...CHANGED, installed: { ...(CHANGED as { installed: object }).installed, change: { newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: [], newTools: ['logs'], toolsNowChange: ['query'] } } })).toContain(
      ' New agent tools: logs. Agent tools that now change things: query.'
    )
    expect(approvalMessage({ ...CHANGED, installed: { version: '0.9.0', enabled: true, source: { kind: 'folder', path: '/a' }, sourceChange: false } })).toContain(
      'It replaces the installed 0.9.0.'
    )
  })

  // PE-D part 3: an install over the kept data of a removed plugin says what becomes of it
  it('approvalMessage says kept data will be used or deleted', () => {
    const at = new Date(2026, 11, 4, 9, 30).getTime()
    const kept = (used: boolean) => ({ ...INSPECTION, kept: { from: { kind: 'npm' }, keptAt: at, used } })
    expect(approvalMessage(kept(true))).toContain(' It uses the settings and panel data kept from the earlier install (2026-12-04).')
    expect(approvalMessage(kept(false))).toContain(' It deletes the settings and panel data kept from an earlier install from another place (2026-12-04).')
    expect(approvalMessage(INSPECTION)).not.toContain('kept')
  })

  it('--yes passes expect.replaces from the inspect it printed', async () => {
    const h = host({ status: 200, body: CHANGED })
    await installPlugin({ args: { path: 'jira', yes: true }, cwd: CWD, request: undefined, call: h.call })
    expect(h.calls[1].args.expect).toEqual({ name: '@acme/astera-jira', version: '1.0.0', replaces: 'folder:/a' })
  })
})

// Provider plugin SDK §6, the approved consent mockup: an install says what each declared agent runs on this computer,
// whatever is granted, and an update what it changes of that, before and after
describe('approving a plugin that adds agents', () => {
  const MOCK = {
    id: 'mock',
    name: 'Mock Agent',
    publisher: 'Acme',
    command: 'mock-agent',
    roles: ['interactive'],
    acp: { args: ['acp'] },
    terminal: { args: [], prompt: { mode: 'stdin' } },
    account: { homeEnv: 'MOCK_HOME', secretFiles: [], secretDirs: [], signIn: { in: 'session' } }
  }
  const ECHO = { id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
  const AGENTS = { ...INSPECTION, apiVersion: '2', trust: 'trusted', permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [MOCK, ECHO] } }

  it('names each agent with the line each side runs, a script on Astera’s Node, and the folder of each account', () => {
    expect(approvalMessage(AGENTS)).toContain(
      ' It adds 2 agents, which run on this computer as you when a session opens (an update that changes what they run asks again): ' +
        'Mock Agent by Acme, chat: mock-agent acp, terminal: mock-agent, each account in its own folder (MOCK_HOME); ' +
        'Echo Adapter by Acme, chat: dist/echo.mjs (run on Astera’s Node).'
    )
    expect(approvalMessage({ ...AGENTS, contributes: { commands: [], panels: [], agents: [ECHO] } })).toContain(' It adds 1 agent, which runs on this computer as you')
    // What an update asks again about, an install says first: each permission mode's arguments and a terminal sign in
    const term = { ...MOCK, acp: undefined, terminal: { args: [], prompt: { args: ['{prompt}'] }, ask: { args: ['--ask'] }, skip: { args: ['--yolo'] } }, account: { ...MOCK.account, signIn: { in: 'terminal', args: ['login'] } } }
    expect(approvalMessage({ ...AGENTS, contributes: { commands: [], panels: [], agents: [term] } })).toContain(
      'Mock Agent by Acme, terminal: mock-agent, asking: --ask, without permission checks: --yolo, each account in its own folder (MOCK_HOME), sign in: mock-agent login.'
    )
    expect(approvalMessage(INSPECTION)).not.toContain('agent')
  })

  it('says what an update changes of what an agent runs, the line before and after', () => {
    const change = { newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: ['agents.register'] }
    const agentChanges = { added: ['echo'], removed: ['old'], changed: [{ id: 'mock', before: ['acp: mock-agent acp'], after: ['acp: npx @acme/mock-agent@2 acp'] }] }
    const update = { ...AGENTS, version: '1.1.0', installed: { version: '1.0.0', enabled: true, source: { kind: 'folder', path: '/a' }, sourceChange: false, change: { ...change, agentChanges } } }
    expect(approvalMessage(update)).toContain(
      ' Its agents change what they run: Mock Agent, chat: mock-agent acp becomes chat: npx @acme/mock-agent@2 acp. New agents: Echo Adapter. No longer adds the agents: old.'
    )
  })
})

// PE-D part 2b: an update says what it changes, --yes grants only what was granted before, going back asks about the data
describe('approving an update', () => {
  const change = (over: Record<string, unknown> = {}) => ({ newPermissions: [], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: ['jobs.read'], ...over })
  const update = (over: Record<string, unknown> = {}, version = '1.1.0') => ({ ...INSPECTION, version, installed: { version: '1.0.0', enabled: true, source: { kind: 'folder', path: '/a' }, sourceChange: false, change: change(over) } })
  const BACK = update({ downgrade: true, backup: { version: '0.9.0', at: new Date(2026, 11, 3, 1, 0).getTime() } }, '0.9.0')

  it('asks without --yes or --grant, and --yes grants only what was granted before', () => {
    expect(approvalOf(update(), {})).toEqual({ ask: true })
    expect(approvalOf(update(), { yes: true })).toEqual({ grant: ['jobs.read'] })
    expect(approvalOf(update(), { grant: 'jobs.read,jobs.create' })).toEqual({ grant: ['jobs.read', 'jobs.create'] })
    // A first install keeps today's --yes
    expect(approvalOf(INSPECTION, { yes: true })).toEqual({ grant: ['jobs.read', 'jobs.create'] })
  })

  it('refuses --yes on an update that asks for something new or changes trust or publisher, naming it', () => {
    const r = approvalOf(update({ newPermissions: ['jobs.create'], trust: { from: 'restricted-ui', to: 'trusted', raised: true } }), { yes: true })
    expect(r).toEqual({
      status: 400,
      body: {
        error:
          '--yes grants only what was granted before, and this update changes that: new permission jobs.create; trust level restricted-ui to trusted; approve with --grant <list>, naming what to grant'
      }
    })
    // Review Focus 3: a widened origin alone
    const wider = approvalOf(update({ newOrigins: [{ origin: 'https://a.example', access: 'send', widened: true }] }), { yes: true }) as { body: { error: string } }
    expect(wider.body.error).toContain('send access to https://a.example')
    expect(approvalOf(update({ newPermissions: ['jobs.create'] }), { grant: 'jobs.read' })).toEqual({ grant: ['jobs.read'] })
  })

  it('refuses --yes on an update that changes what a declared agent runs, naming the line before and after', () => {
    const agentChanges = { added: [], removed: [], changed: [{ id: 'mock', before: ['acp: mock-agent acp'], after: ['acp: npx @acme/mock-agent@2 acp'] }] }
    expect(approvalOf(update({ agentChanges }), { yes: true })).toEqual({
      status: 400,
      body: {
        error:
          '--yes grants only what was granted before, and this update changes that: agent mock runs acp: npx @acme/mock-agent@2 acp (was acp: mock-agent acp); approve with --grant <list>, naming what to grant'
      }
    })
  })

  it('a withheld permission is not in the grant --yes sends', () => {
    // Review Focus 4: asked before and withheld, so not carried
    expect(approvalOf(update({ carried: [] }), { yes: true })).toEqual({ grant: [] })
  })

  it('going back needs --restore-data or --keep-data, one of them, and a backup to restore', () => {
    expect(approvalOf(BACK, { yes: true })).toEqual({ ask: true })
    expect(approvalOf(BACK, { grant: 'jobs.read' })).toEqual({ ask: true })
    expect(approvalOf(BACK, { yes: true, restoreData: true })).toEqual({ grant: ['jobs.read'], data: 'restore' })
    expect(approvalOf(BACK, { yes: true, keepData: true })).toEqual({ grant: ['jobs.read'] })
    expect(approvalOf(BACK, { yes: true, restoreData: true, keepData: true })).toEqual({ status: 400, body: { error: '--restore-data and --keep-data are two answers; give one' } })
    expect(approvalOf(update(), { yes: true, keepData: true })).toEqual({ status: 400, body: { error: '--restore-data and --keep-data are for going back to an older version' } })
    expect(approvalOf(update({ downgrade: true }, '0.9.0'), { yes: true, restoreData: true })).toEqual({
      status: 409,
      body: { error: 'there is no backup from 0.9.0 to restore; use --keep-data' }
    })
    // A dev install takes no backup and restores none: going back there needs no data choice
    expect(approvalOf(BACK, { yes: true }, { dev: true })).toEqual({ grant: ['jobs.read'] })
  })

  it('installPlugin sends data: restore with --restore-data', async () => {
    const h = host({ status: 200, body: BACK })
    await installPlugin({ args: { path: 'jira', yes: true, restoreData: true }, cwd: CWD, request: undefined, call: h.call })
    expect(h.calls[1].args).toMatchObject({ grant: ['jobs.read'], data: 'restore' })
    const refused = host({ status: 200, body: update({ newPermissions: ['jobs.create'] }) })
    expect(await installPlugin({ args: { path: 'jira', yes: true }, cwd: CWD, request: undefined, call: refused.call })).toMatchObject({ status: 400 })
    expect(refused.calls).toHaveLength(1)
  })

  it('the approval says what an update changes', () => {
    const m = approvalMessage(
      update({ newPermissions: ['jobs.create'], newOrigins: [{ origin: 'https://b.example', access: 'read' }], removedPermissions: ['tasks.read'], trust: { from: 'restricted-ui', to: 'trusted', raised: true }, publisher: { from: 'a', to: 'b' } })
    )
    expect(m).toContain(' New: jobs.create, origin https://b.example (read).')
    expect(m).toContain(' No longer asks for: tasks.read.')
    expect(m).toContain(' Trust level changes from restricted-ui to trusted.')
    expect(m).toContain(' Publisher changes from a to b.')
    expect(m).toContain(' Approve with --grant <list>, naming what to grant; --yes is refused, as it grants only what was granted before.')
    expect(approvalMessage(update())).toContain(' Approve with --yes, which grants what was granted before, or name what to grant with --grant <list>.')
  })

  it('the approval of going back says what happens to the data, with and without a backup', () => {
    const m = approvalMessage(BACK)
    expect(m).toContain(' This goes back from 1.0.0 to 0.9.0.')
    expect(m).toContain(
      " --restore-data puts back the data backed up from 0.9.0 on 2026-12-03 (recommended): settings and panel data changed since are replaced, secrets stay as they are, and today's data is backed up first. --keep-data keeps today's data, which the older version may not read."
    )
    expect(m).toContain(' Going back also needs --restore-data or --keep-data.')
    expect(approvalMessage(update({ downgrade: true }, '0.9.0'))).toContain(" No data was backed up from 0.9.0: --keep-data keeps today's data, which the older version may not read.")
  })
})

describe('approvalMessage', () => {
  // Final review m8: a package file is approved by what it is: the file and the sha256 of the bytes that will install
  it('names the package file and its sha256', () => {
    const m = approvalMessage({ ...INSPECTION, source: { file: '/w/jira-1.0.0.tgz', sha256: 'ab12' } })
    expect(m).toContain('From /w/jira-1.0.0.tgz, sha256 ab12.')
  })

  it('says what the plugin is and asks for, that it is trusted code, and how to approve', () => {
    expect(approvalMessage(INSPECTION)).toBe(
      `Jira 1.0.0 (@acme/astera-jira) asks for: jobs.read, jobs.create. ${PLUGIN_TRUST_WARNING} Approve with --yes, or name what to grant with --grant <list>.`
    )
  })
  // Final review m7: an update says what it replaces.
  it('says what an install replaces', () => {
    expect(approvalMessage({ ...INSPECTION, installed: { version: '0.9.0', enabled: false } })).toBe(
      `Jira 1.0.0 (@acme/astera-jira) asks for: jobs.read, jobs.create. It replaces the installed 0.9.0. ${PLUGIN_TRUST_WARNING} Approve with --yes, or name what to grant with --grant <list>.`
    )
  })

  // Final review m6: inside an agent session the approval is refused, so the message says who can give it.
  it('tells an agent session that a person installs it', () => {
    expect(approvalMessage(INSPECTION, { agent: true })).toBe(
      `Jira 1.0.0 (@acme/astera-jira) asks for: jobs.read, jobs.create. ${PLUGIN_TRUST_WARNING} Installing it is for a person at their own shell or in the Astera app, not an agent session (an Astera agent session or agent shell): ask them to run astera plugins install with --yes.`
    )
  })

  it('says when it asks for nothing, and when it will not run here', () => {
    expect(approvalMessage({ ...INSPECTION, permissions: [], compatible: false, reason: 'this Astera does not run event plugins yet' })).toBe(
      `Jira 1.0.0 (@acme/astera-jira) asks for: no permissions. ${PLUGIN_TRUST_WARNING} It will not run here: this Astera does not run event plugins yet. Approve with --yes, or name what to grant with --grant <list>.`
    )
  })
})

// Final review m7: what the install exits with before approval is a contract scripts read, so the guide and the usage
// table say it.
describe('the docs say what an unapproved install exits with', () => {
  it('in docs/cli.md and in the usage table', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const { USAGE } = await import('../core/orchestration/cliUsage')
    const docs = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/cli.md'), 'utf8')
    const section = docs.slice(docs.indexOf('### Plugins'), docs.indexOf('## Command reference')).replace(/\s+/g, ' ')
    expect(section).toContain('Without --yes or --grant, `install` installs nothing and exits 2')
    expect(section).toContain('inside an agent session (`ASTERA_SESSION` is set) the changes are refused with exit 5')
    expect(USAGE['plugins-install'].detail).toContain('Exits 2 until you approve')
    // Final review M9: over an existing install, plugins dev --yes grants only what was granted, as an update's does
    expect(USAGE['plugins-dev'].flags?.find((f) => f.name === 'yes')?.about).toContain('only what it was granted')
  })
})

describe('doctorEnd', () => {
  it('ends a doctor that found a problem with FAILED, naming each failing check', () => {
    const body = {
      id: 'astera-hello',
      ok: false,
      checks: [
        { name: 'manifest', ok: true, detail: 'fine' },
        { name: 'native-addons', ok: false, detail: '1 native addon (a.node)' },
        { name: 'runtime', ok: false, detail: 'failed: activate threw: x' }
      ]
    }
    expect(doctorEnd(body)).toEqual({
      code: 'FAILED',
      message: 'astera-hello has problems: native-addons: 1 native addon (a.node); runtime: failed: activate threw: x',
      details: body
    })
    expect(doctorEnd({ id: 'astera-hello', ok: true, checks: [] })).toBeNull()
  })
})

// 2b final review M3: the guide said 1, 2 and 5 seconds, and the third wait never came. The waits it states are the
// runtime's own, and the runtime has no wait the crash count never reaches.
describe('the docs say how a crashing plugin is restarted', () => {
  it('with the waits and the count the runtime uses', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const { PLUGIN_TIMINGS } = await import('../host/plugins/runtime')
    expect(PLUGIN_TIMINGS.backoffMs).toHaveLength(PLUGIN_TIMINGS.failAfter - 1)
    const docs = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/cli.md'), 'utf8')
    const section = docs.slice(docs.indexOf('### Plugins'), docs.indexOf('## Command reference')).replace(/\s+/g, ' ')
    const waits = PLUGIN_TIMINGS.backoffMs.map((ms) => String(ms / 1000))
    expect(section).toContain(`A plugin that crashes is started again after ${waits.slice(0, -1).join(', ')}, then ${waits.at(-1)} seconds`)
    expect(section).toContain(`the ${['first', 'second', 'third', 'fourth'][PLUGIN_TIMINGS.failAfter - 1]} crash without ${PLUGIN_TIMINGS.stableMs / 1000} seconds of steady running`)
  })

  // 2c final review M14: what configure does not do for a failed plugin, and which values the log does not hide.
  it('with what configure leaves to plugins enable, and the shortest value the log hides', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const { REDACT_MIN } = await import('../host/plugins/runtime')
    const docs = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/cli.md'), 'utf8')
    const section = docs.slice(docs.indexOf('### Plugins'), docs.indexOf('## Command reference')).replace(/\s+/g, ' ')
    expect(section).toContain('a plugin that `failed` stays stopped after `plugins configure` until `plugins enable` starts it again')
    expect(section).toContain(`a value shorter than ${REDACT_MIN} characters is not hidden`)
  })
})

// Plugins 2c: `--set key=value`, `--unset key` and `--stdin key` as the Host's { set, unset }.
describe('configureArgs', () => {
  it('turns the flags into what the Host takes, splitting at the first =', () => {
    expect(configureArgs({ id: 'x', set: ['baseUrl=https://a.example.com/?q=1', 'pageSize=25'], unset: ['project'] }, undefined)).toEqual({
      args: { id: 'x', set: { baseUrl: 'https://a.example.com/?q=1', pageSize: '25' }, unset: ['project'] }
    })
  })

  it('sets the --stdin key from standard input, one trailing newline dropped, so a secret stays off the command line', () => {
    const lf = String.fromCharCode(10)
    expect(configureArgs({ id: 'x', stdin: 'token' }, `tok-1${lf}`)).toEqual({ args: { id: 'x', set: { token: 'tok-1' } } })
    expect(configureArgs({ id: 'x', stdin: 'token', set: ['a=b'] }, `tok-1${lf}${lf}`)).toEqual({ args: { id: 'x', set: { a: 'b', token: `tok-1${lf}` } } })
  })

  it('refuses a --set without =, an empty key, a --stdin with nothing on standard input, and a key given twice', () => {
    // Never the text itself (2c final review I5): a --set without = may be a secret typed without its key.
    expect(configureArgs({ id: 'x', set: ['tok-secret-1'] }, undefined)).toEqual({ error: '--set needs key=value, and one has no =' })
    expect(configureArgs({ id: 'x', set: ['=tok-secret-1'] }, undefined)).toEqual({ error: '--set needs key=value, and one has no key before its =' })
    expect(configureArgs({ id: 'x', stdin: 'token' }, '')).toEqual({ error: '--stdin token read nothing from standard input' })
    expect(configureArgs({ id: 'x', stdin: true }, 'v')).toEqual({ error: '--stdin needs the key to set' })
    expect(configureArgs({ id: 'x', set: ['a=1', 'a=2'] }, undefined)).toEqual({ error: 'a is set twice' })
    expect(configureArgs({ id: 'x', set: ['a=1'], stdin: 'a' }, 'v')).toEqual({ error: 'a is set twice' })
  })

  // 2c final review I5: `--stdin -` read standard input twice and set nothing at exit 0, and `--set -` echoed it.
  it('refuses a - for any of its flags, before standard input is read, pointing to --stdin <key>', () => {
    expect(configureStdinError([])).toBeNull()
    expect(configureStdinError(['stdin'])).toBe(
      'plugins configure reads standard input only as --stdin <key>, as in --stdin token; a - after --stdin is not one'
    )
    expect(configureStdinError(['set', 'unset'])).toBe(
      'plugins configure reads standard input only as --stdin <key>, as in --stdin token; a - after --set or --unset is not one'
    )
  })
})

// Plugin API 2 (ADR-008): a UI-only plugin is restricted UI, and is never introduced as trusted code
describe('approvalMessage by trust level', () => {
  it('gives a UI-only plugin the restricted UI notice instead of the trusted code warning', () => {
    const m = approvalMessage({ ...INSPECTION, trust: 'restricted-ui', permissions: ['panels.register'] })
    expect(m).toBe(
      `Jira 1.0.0 (@acme/astera-jira) asks for: panels.register. ${PLUGIN_RESTRICTED_UI_NOTICE} Approve with --yes, or name what to grant with --grant <list>.`
    )
    expect(m).not.toContain(PLUGIN_TRUST_WARNING)
  })

  // Phase 2 remaining: a themes-only plugin runs no code and shows no page
  it('gives a declarative plugin its own notice, neither the restricted UI notice nor the trusted code warning', () => {
    const m = approvalMessage({ ...INSPECTION, trust: 'declarative', permissions: ['themes.register'] })
    expect(m).toContain(PLUGIN_DECLARATIVE_NOTICE)
    expect(m).not.toContain(PLUGIN_RESTRICTED_UI_NOTICE)
    expect(m).not.toContain(PLUGIN_TRUST_WARNING)
  })

  it('keeps the trusted code warning for a plugin with a host entry, and for one that does not say', () => {
    expect(approvalMessage({ ...INSPECTION, trust: 'trusted' })).toContain(PLUGIN_TRUST_WARNING)
    expect(approvalMessage(INSPECTION)).toContain(PLUGIN_TRUST_WARNING)
  })
})

// Final review M7: the trust level shown travels with the install
describe('installPlugin sends the trust level it showed', () => {
  it('names it in expect when the inspection had one', async () => {
    const calls: { cmd: string; args: unknown }[] = []
    const call = async (cmd: string, args: unknown): Promise<{ status: number; body: unknown }> => {
      calls.push({ cmd, args })
      return cmd === 'plugins-inspect'
        ? { status: 200, body: { ...INSPECTION, trust: 'restricted-ui', permissions: ['panels.register'] } }
        : { status: 200, body: {} }
    }
    await installPlugin({ args: { path: 'hello', yes: true }, cwd: CWD, request: undefined, call })
    const install = calls.find((c) => c.cmd === 'plugins-install')
    expect((install?.args as { expect: unknown }).expect).toEqual({ name: '@acme/astera-jira', version: '1.0.0', trust: 'restricted-ui' })
  })
})

// Final review of plugins dev, I5: a reinstall carries the approval dev holds, never what a later inspection showed
describe('installPlugin with an approval held', () => {
  it('refuses, installing nothing, a folder that now asks for something other than what was approved', async () => {
    const h = host({ status: 200, body: { ...INSPECTION, trust: 'trusted' } })
    const r = await installPlugin({ args: { path: 'jira', grant: 'jobs.read' }, cwd: CWD, request: undefined, call: h.call, approved: { trust: 'restricted-ui', permissions: ['jobs.read', 'jobs.create'], capabilities: [] } })
    expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/to ask for something other than what was approved; dev asks about it in the next round/) } })
    expect(h.calls.map((c) => c.cmd)).toEqual(['plugins-inspect'])
  })

  it('refuses a folder whose declared agent now runs something other than what was approved', async () => {
    const agent = { id: 'mock', name: 'Mock', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp', '--x'] } }
    const h = host({ status: 200, body: { ...INSPECTION, trust: 'trusted', permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [agent] } } })
    const held = { trust: 'trusted', permissions: ['agents.register'], capabilities: [], agents: ['mock acp: mock-agent acp'] }
    const r = await installPlugin({ args: { path: 'jira', grant: 'agents.register' }, cwd: CWD, request: undefined, call: h.call, approved: held })
    expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/to ask for something other than what was approved/) } })
    expect(h.calls.map((c) => c.cmd)).toEqual(['plugins-inspect'])
    const same = host({ status: 200, body: { ...INSPECTION, trust: 'trusted', permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [agent] } } })
    await installPlugin({ args: { path: 'jira', grant: 'agents.register' }, cwd: CWD, request: undefined, call: same.call, approved: { ...held, agents: ['mock acp: mock-agent acp --x'] } })
    expect(same.calls.map((c) => c.cmd)).toEqual(['plugins-inspect', 'plugins-install'])
  })

  it('sends the approved trust as what the Host must find', async () => {
    const h = host({ status: 200, body: { ...INSPECTION, trust: 'trusted' } })
    await installPlugin({ args: { path: 'jira', grant: 'jobs.read' }, cwd: CWD, request: undefined, call: h.call, approved: { trust: 'trusted', permissions: ['jobs.read', 'jobs.create'], capabilities: [] } })
    expect(h.calls[1]).toMatchObject({ cmd: 'plugins-install', args: { expect: { trust: 'trusted' } } })
  })
})
