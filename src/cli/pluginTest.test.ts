import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { promises as fs, mkdtempSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleLauncher } from '../pluginHost/testkit'
import { removeFixture } from '../core/testFixtures'
import { PLUGIN_TEMPLATES, pluginTemplate } from './pluginTemplates'
import { endFromOutside, fixturesOf, testPlugin, type TestCheck } from './pluginTest'

// Phase 2 step 4b (spec E4 test): a plugin checked against Astera's contract in the real plugin runtime, the Host a fake
// whose answer to an ungranted call is the real gate's. The launcher is the one the app ships, bundled as the samples'
// tests bundle it.
const examples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../examples/plugins')
let work: string
let launcher: string
beforeAll(async () => {
  work = mkdtempSync(path.join(os.tmpdir(), 'astera-plugin-test-'))
  launcher = await bundleLauncher(work)
}, 60_000)
afterAll(async () => {
  for (const s of servers) s.close()
  await removeFixture(work)
})

const servers: http.Server[] = []
/** A server on this machine answering every request with `answer` (its body read first), and the bodies it was sent. */
async function loopback(answer: (body: string) => { status: number; json?: unknown }): Promise<{ url: string; bodies: string[] }> {
  const bodies: string[] = []
  const server = http.createServer((req, res) => {
    let text = ''
    req.setEncoding('utf8').on('data', (c: string) => (text += c))
    req.on('end', () => {
      bodies.push(text)
      const a = answer(text)
      res.writeHead(a.status, { 'content-type': 'application/json' })
      res.end(a.json === undefined ? '' : JSON.stringify(a.json))
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, bodies }
}

/** Short waits, so a stuck plugin is found in a moment: the checks are the same. */
const fast = { startMs: 15_000, stopGraceMs: 800, observeMs: 300 }
const APACHE = { id: 'Apache-2.0', year: 2026 } as const
const write = async (at: string, files: Record<string, string>): Promise<string> => {
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(at, rel)), { recursive: true })
    await fs.writeFile(path.join(at, rel), body)
  }
  return at
}
const byName = (checks: TestCheck[]): Record<string, boolean> => Object.fromEntries(checks.map((c) => [c.name, c.ok]))
const trusted = (name: string, entry: string, o: { permissions?: string[]; capabilities?: string[] } = {}): Record<string, string> => ({
  'package.json': JSON.stringify({ name, version: '0.1.0', type: 'module', astera: { apiVersion: '1', entry: 'index.mjs', permissions: o.permissions ?? [], ...(o.capabilities ? { capabilities: o.capabilities } : {}) } }),
  'index.mjs': entry
})

describe('testPlugin', () => {
  // The agent template names a program of yours, which is not on this computer's PATH: see below
  for (const kind of PLUGIN_TEMPLATES.filter((k) => k !== 'agent')) {
    it(`passes the ${kind} template`, async () => {
      const folder = await write(path.join(work, `tpl-${kind}`), pluginTemplate(kind, `tpl-${kind}`, APACHE))
      const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
      if (!('checks' in r)) throw new Error(JSON.stringify(r))
      expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
      expect(r.ok).toBe(true)
      const names = r.checks.map((c) => c.name)
      // PE-B part 3: crash after the contract and before denied; stale within a completion check's contract
      expect(names).toEqual(
        kind === 'ui'
          ? ['page']
          : kind === 'host'
            ? ['starts', 'crash', 'denied', 'stops']
            : kind === 'check'
              ? ['starts', 'completion-check', 'stale', 'crash', 'denied', 'stops']
              : kind === 'tools'
                ? ['starts', 'agent-tool', 'crash', 'denied', 'stops']
                : kind === 'adapter'
                  ? ['main initialize', 'main session/new', 'main prompt', 'main cancel', 'main close']
                  : ['starts', 'job-source', 'crash', 'denied', 'stops']
      )
      // The check template names no revision: stale passes, saying so
      if (kind === 'check') expect(r.checks.find((c) => c.name === 'stale')?.detail).toMatch(/without a revision/)
    }, 60_000)
  }

  // Provider plugin SDK §9: a declared agent's chat is asked what a chat asks, through Astera's own ACP connection, each
  // step its own check; its program is looked for, and its terminal line said, as a session would start them
  it('asks the Echo sample each step of a chat, on Astera’s Node', async () => {
    const r = await testPlugin({ folder: path.join(examples, 'echo-adapter'), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks).toEqual([
      { name: 'echo initialize', ok: true, detail: 'answered protocol version 1 as echo 0.1.0' },
      { name: 'echo session/new', ok: true, detail: 'opened the session echo-1' },
      { name: 'echo prompt', ok: true, detail: expect.stringMatching(/^ended the turn end_turn, saying \d+ characters$/) },
      { name: 'echo cancel', ok: true, detail: 'ended the turn cancelled after session/cancel' },
      { name: 'echo close', ok: true, detail: 'offers no session/close; Astera ends its process, as closing a chat does' }
    ])
    expect(r.ok).toBe(true)
  }, 60_000)

  it('fails the first step an agent gets wrong, saying why, and asks nothing after it', async () => {
    const files = pluginTemplate('adapter', 'broken-agent', APACHE)
    const folder = await write(path.join(work, 'broken-agent'), { ...files, 'agent.mjs': 'process.exit(3)\n' })
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks).toEqual([{ name: 'main initialize', ok: false, detail: expect.stringMatching(/exited/) }])
    expect(r.ok).toBe(false)
  }, 60_000)

  it('names the step an agent dies in: one that exits when cancelled fails cancel, not initialize', async () => {
    const files = pluginTemplate('adapter', 'dies-on-cancel', APACHE)
    const agent = [
      "import { createInterface } from 'node:readline'",
      "const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')",
      "const chunk = (sessionId) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } } })",
      'let prompts = 0',
      "createInterface({ input: process.stdin }).on('line', (line) => {",
      '  const m = JSON.parse(line)',
      "  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })",
      "  else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 's1' } })",
      "  else if (m.method === 'session/prompt') { chunk('s1'); if (++prompts === 1) send({ id: m.id, result: { stopReason: 'end_turn' } }) }",
      "  else if (m.method === 'session/cancel') process.exit(4)",
      '})'
    ].join('\n')
    const folder = await write(path.join(work, 'dies-on-cancel'), { ...files, 'agent.mjs': agent })
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.map((c) => [c.name, c.ok])).toEqual([
      ['main initialize', true],
      ['main session/new', true],
      ['main prompt', true],
      ['main cancel', false]
    ])
    expect(r.checks.at(-1)?.detail).toMatch(/exited with code 4/)
  }, 60_000)

  it('fails the agent template until its program is on PATH, and says the line a terminal would run', async () => {
    const folder = await write(path.join(work, 'tpl-agent'), pluginTemplate('agent', 'not-an-installed-program-x7', APACHE))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks).toEqual([{ name: 'main program', ok: false, detail: 'not-an-installed-program-x7 is not on PATH, so nothing of it was started' }])
    const mock = await testPlugin({ folder: path.join(examples, 'mock-agent'), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in mock)) throw new Error(JSON.stringify(mock))
    expect(mock.checks).toEqual([{ name: 'mock program', ok: false, detail: 'mock-agent is not on PATH, so nothing of it was started' }])
  }, 60_000)

  it('reads a declared version and says the terminal line of an agent whose program is there', async () => {
    // A program on PATH that prints a version and speaks no ACP: what Astera reads of it before a chat starts
    const bin = path.join(work, 'agent-bin')
    await fs.mkdir(bin, { recursive: true })
    const prog = path.join(bin, 'fake-cli.mjs')
    await fs.writeFile(prog, "if (process.argv.includes('--version')) console.log('fake-cli 2.3.4')\n")
    const pkg = {
      name: 'fake-cli-agent', version: '0.1.0', license: 'Apache-2.0', engines: { astera: '>=1.5.12' },
      astera: { apiVersion: '2', permissions: ['agents.register'], contributes: { agents: [
        { id: 'fake', name: 'Fake', publisher: 'Acme', command: process.execPath, version: { args: [prog, '--version'], min: '2.0.0' }, roles: ['interactive'], terminal: { args: [prog], prompt: { args: ['{prompt}'] }, status: 'none' } }
      ] } }
    }
    const folder = await write(path.join(work, 'fake-cli-agent'), { 'package.json': JSON.stringify(pkg), LICENSE: 'x' })
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.map((c) => [c.name, c.ok])).toEqual([['fake program', true], ['fake version', true], ['fake terminal', true]])
    expect(r.checks[1].detail).toBe('2.3.4, at least 2.0.0 as the plugin asks')
    expect(r.checks[2].detail).toMatch(/^a terminal session runs .+fake-cli\.mjs"? \{prompt\}$/)
  }, 60_000)

  // Phase 2 remaining, final review M4: a themes-only plugin runs nothing, and says what was checked
  it('checks a themes-only sample’s themes, starting nothing', async () => {
    const r = await testPlugin({ folder: path.join(examples, 'dusk-theme'), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks).toEqual([{ name: 'themes', ok: true, detail: '1 theme keeps the theme rules: it runs no code and shows no page' }])
    expect(r.ok).toBe(true)
  })

  it('passes the debug-leftovers sample', async () => {
    const r = await testPlugin({ folder: path.join(examples, 'debug-leftovers'), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
  }, 60_000)

  // Phase 2 gate: the API 1 plugins run as before, each sample through the real runtime against an endpoint on this
  // machine in place of the service it posts to or reads
  it('passes the webhook-notifier sample against a loopback webhook', async () => {
    const hook = await loopback(() => ({ status: 200 }))
    const r = await testPlugin({ folder: path.join(examples, 'webhook-notifier'), version: '1.6.0', launcher, timings: fast, settings: { webhookUrl: hook.url } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
    expect(r.checks.map((c) => c.name)).toEqual(['starts', 'event', 'crash', 'denied', 'stops'])
    expect(hook.bodies.length).toBeGreaterThan(0)
  }, 60_000)

  it('passes the discord-notifier sample against a loopback webhook', async () => {
    const hook = await loopback(() => ({ status: 204 }))
    const r = await testPlugin({ folder: path.join(examples, 'discord-notifier'), version: '1.6.0', launcher, timings: fast, settings: { webhookUrl: hook.url } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
    expect(r.checks.map((c) => c.name)).toEqual(['starts', 'notification', 'crash', 'denied', 'stops'])
    expect(hook.bodies.length).toBeGreaterThan(0)
  }, 60_000)

  it('passes the linear-source sample against a loopback GraphQL answer', async () => {
    const issue = {
      identifier: 'ENG-1',
      title: 'Fix login',
      url: 'https://linear.app/acme/issue/ENG-1/fix-login',
      description: 'It fails on Safari.',
      priorityLabel: 'High',
      state: { name: 'Todo' },
      team: { key: 'ENG', name: 'Engineering' },
      assignee: { name: 'Ann' },
      labels: { nodes: [{ name: 'bug' }] }
    }
    const api = await loopback((body) =>
      (JSON.parse(body) as { query: string }).query.includes('issues(')
        ? { status: 200, json: { data: { issues: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } } } } }
        : { status: 200, json: { data: { issue } } }
    )
    const r = await testPlugin({
      folder: path.join(examples, 'linear-source'),
      version: '1.6.0',
      launcher,
      timings: fast,
      settings: { apiKey: 'lin_api_test', apiUrl: `${api.url}graphql` }
    })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
    expect(r.checks.find((c) => c.name === 'job-source')?.detail).toBe("listed 1, read ENG-1 and built its Job's objective")
  }, 60_000)

  it('fails starts for a plugin that throws as it starts, saying why', async () => {
    const folder = await write(path.join(work, 'throws'), trusted('throws', "export default { async activate() { throw new Error('no config here') } }"))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.ok).toBe(false)
    expect(r.checks[0]).toMatchObject({ name: 'starts', ok: false, detail: expect.stringMatching(/no config here/) })
  }, 60_000)

  it('fails stops for a plugin that does not end when asked', async () => {
    const folder = await write(path.join(work, 'stuck'), trusted('stuck', 'export default { async activate() {}, async deactivate() { await new Promise(() => {}) } }'))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(byName(r.checks)).toMatchObject({ starts: true, stops: false })
    expect(r.checks.find((c) => c.name === 'stops')?.detail).toMatch(/did not stop within/)
  }, 60_000)

  it('fails denied for a plugin that crashes when a call it was not granted is refused', async () => {
    const entry = 'export default { async activate(ctx) { const { items } = await ctx.astera.projects.list(); ctx.log.info(String(items.length)) } }'
    const folder = await write(path.join(work, 'fragile'), trusted('fragile', entry, { permissions: ['projects.read'] }))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(byName(r.checks)).toMatchObject({ starts: true, denied: false, stops: true })
    expect(r.checks.find((c) => c.name === 'denied')?.detail).toMatch(/projects\.read withheld/)
  }, 60_000)

  it('fails page for a UI page with an inline script or a remote address', async () => {
    const files = pluginTemplate('ui', 'inline', APACHE)
    files['ui/index.html'] = files['ui/index.html'].replace('</body>', '<script>window.x = 1</script><img src="https://example.com/a.png"></body>')
    const folder = await write(path.join(work, 'inline'), files)
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks).toEqual([{ name: 'page', ok: false, detail: expect.stringMatching(/an inline script.*https:\/\/example\.com\/a\.png/) }])
  })

  it('answers the folder’s problems for a folder that would not install, starting nothing', async () => {
    const folder = await write(path.join(work, 'broken'), { 'package.json': JSON.stringify({ name: 'broken', version: '0.1.0', astera: { apiVersion: '1', entry: 'gone.mjs', permissions: [] } }) })
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    expect(r).toMatchObject({ problems: [{ code: 'ENTRY_MISSING' }] })
  })
})

// Final review of plugins dev and test
describe('testPlugin, final review', () => {
  const source = (name: string, body: string): Record<string, string> => ({
    'package.json': JSON.stringify({ name, version: '0.1.0', type: 'module', astera: { apiVersion: '1', entry: 'index.mjs', capabilities: ['job-source'], permissions: [] } }),
    'index.mjs': body
  })

  // I1: the plugin's log is read once it is written, so a forced end is never missed
  it('fails stops for a plugin that ends just after its grace', async () => {
    const folder = await write(path.join(work, 'slow'), trusted('slow', 'export default { async activate() {}, async deactivate() { await new Promise((r) => setTimeout(r, 1100)) } }'))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(byName(r.checks)).toMatchObject({ stops: false })
  }, 60_000)

  // I2: an answer Astera would refuse fails its check, with the Host's own sentence
  // Final review M8: a tools plugin's read tools are called, and an answer of the wrong shape fails
  it('fails an agent tool plugin whose read tool answers the wrong shape', async () => {
    const tool = { name: 'greet', title: 'Greet', description: 'd', effect: 'read', input: { type: 'object', properties: {} } }
    const folder = await write(path.join(work, 'bad-tools'), {
      'package.json': JSON.stringify({ name: 'bad-tools', version: '0.1.0', type: 'module', astera: { apiVersion: '1', entry: 'index.mjs', permissions: [], capabilities: ['agent-tool'], agentTools: [tool] } }),
      'index.mjs': 'export default { callTool() { return { nothing: true } } }'
    })
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'agent-tool')).toMatchObject({ ok: false, detail: expect.stringContaining('greet') })
  }, 60_000)

  // A tool that throws (its environment lacks what it reads, say Docker on a runner without it) is answered as a failure
  // with its words, as a check's throw is: within the contract (branch 2's CI, macOS)
  it('passes an agent tool plugin whose read tool throws, which Astera reports as a failure', async () => {
    const tool = { name: 'greet', title: 'Greet', description: 'd', effect: 'read', input: { type: 'object', properties: {} } }
    const folder = await write(path.join(work, 'throwing-tools'), {
      'package.json': JSON.stringify({ name: 'throwing-tools', version: '0.1.0', type: 'module', astera: { apiVersion: '1', entry: 'index.mjs', permissions: [], capabilities: ['agent-tool'], agentTools: [tool] } }),
      'index.mjs': "export default { callTool() { throw new Error('the docker command was not found on PATH') } }"
    })
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'agent-tool')).toMatchObject({ ok: true, detail: expect.stringContaining('docker command was not found') })
  }, 60_000)

  it('fails a job source whose context Astera would refuse', async () => {
    const body = "const i = { id: 'A-1', title: 'A' }; export default { listItems() { return { items: [i] } }, getItem() { return i }, buildJobContext() { return { objective: 'Do A' } } }"
    const r = await testPlugin({ folder: await write(path.join(work, 'nolabel'), source('nolabel', body)), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'job-source')).toMatchObject({ ok: false, detail: expect.stringMatching(/sourceLabel/) })
  }, 60_000)

  it('fails a completion check whose answer Astera would refuse', async () => {
    const files = {
      'package.json': JSON.stringify({ name: 'nomsg', version: '0.1.0', type: 'module', astera: { apiVersion: '1', entry: 'index.mjs', capabilities: ['completion-check'], permissions: [] } }),
      'index.mjs': "export default { async runCheck() { return { status: 'failed', diagnostics: [{ file: 'a.ts' }] } } }"
    }
    const r = await testPlugin({ folder: await write(path.join(work, 'nomsg'), files), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'completion-check')).toMatchObject({ ok: false, detail: expect.stringMatching(/each diagnostic needs a message/) })
  }, 60_000)

  it('fails an event plugin whose onEvent throws', async () => {
    const files = {
      'package.json': JSON.stringify({ name: 'throwy', version: '0.1.0', type: 'module', astera: { apiVersion: '1', entry: 'index.mjs', capabilities: ['event'], permissions: ['events.subscribe'] } }),
      'index.mjs': "export default { async activate() {}, async onEvent() { throw new Error('cannot take it') } }"
    }
    const r = await testPlugin({ folder: await write(path.join(work, 'throwy'), files), version: '1.6.0', launcher, timings: { ...fast, observeMs: 1500 } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'event')).toMatchObject({ ok: false, detail: expect.stringMatching(/cannot take it|failed/) })
  }, 60_000)

  // M1: stops is checked on a running plugin, started again when an earlier check left it stopped
  it('starts a plugin that a check left stopped again before checking stops', async () => {
    const body = "let n = 0; export default { listItems() { if (++n === 1) process.exit(1); return { items: [] } }, getItem() { return null }, buildJobContext() { return null } }"
    const r = await testPlugin({ folder: await write(path.join(work, 'dies'), source('dies', body)), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(byName(r.checks)).toMatchObject({ 'job-source': false })
    expect(r.checks.find((c) => c.name === 'stops')?.detail).toMatch(/started again for this check/)
  }, 60_000)

  // M3: a secret setting given with --set never shows in a check, and no check points to a log that is gone
  it('hides a secret setting, and does not point to a log it removed', async () => {
    const files = {
      'package.json': JSON.stringify({
        name: 'secretive',
        version: '0.1.0',
        type: 'module',
        astera: { apiVersion: '1', entry: 'index.mjs', permissions: [], settingsSchema: { type: 'object', properties: { token: { type: 'string', secret: true } }, required: ['token'] } }
      }),
      'index.mjs': 'export default { async activate(ctx) { throw new Error(`bad token ${ctx.settings.token}`) } }'
    }
    const r = await testPlugin({ folder: await write(path.join(work, 'secretive'), files), version: '1.6.0', launcher, settings: { token: 'hunter2-SECRET' }, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(JSON.stringify(r)).not.toContain('hunter2-SECRET')
    expect(JSON.stringify(r)).not.toContain('astera plugins logs')
  }, 60_000)

  // M10: a plugin this Astera would not run says so beside its checks
  it('answers the warnings of a plugin this Astera would not run', async () => {
    const files = pluginTemplate('ui', 'later', APACHE)
    files['package.json'] = JSON.stringify({ ...JSON.parse(files['package.json']), engines: { astera: '>=9.0.0' } })
    const r = await testPlugin({ folder: await write(path.join(work, 'later'), files), version: '1.6.0', launcher, timings: fast })
    expect(r).toMatchObject({ warnings: [{ code: 'INCOMPATIBLE' }] })
  })
})

// I3: the page check follows what a panel loads, and nothing that loads nothing
describe('the page check, final review', () => {
  const page = async (name: string, files: Record<string, string>, ui = 'ui/index.html') => {
    const pkg = { name, version: '0.1.0', astera: { apiVersion: '2', ui, permissions: [] } }
    const r = await testPlugin({ folder: await write(path.join(work, name), { 'package.json': JSON.stringify(pkg), ...files }), version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    return r.checks[0]
  }

  it('passes an inline SVG, an SVG file and a script that names addresses in its text', async () => {
    const c = await page('svgs', {
      'ui/index.html': `<!doctype html><svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg><img src='icon.svg'><script src = "app.js"></script>`,
      'ui/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      'ui/app.js': "const help = 'https://react.dev/errors/'"
    })
    expect(c).toMatchObject({ ok: true })
  })

  it('reads a root-relative address from the plugin root, as the panel serves it', async () => {
    const missing = await page('rootrel', { 'dist/index.html': '<!doctype html><script src="/assets/app.js"></script>', 'dist/assets/app.js': '' }, 'dist/index.html')
    expect(missing).toMatchObject({ ok: false, detail: expect.stringMatching(/\/assets\/app\.js, which is not a file in the plugin/) })
    const there = await page('rootrel2', { 'dist/index.html': '<!doctype html><script src="/assets/app.js"></script>', 'assets/app.js': '' }, 'dist/index.html')
    expect(there).toMatchObject({ ok: true })
  })

  it('fails a page that loads from the network, in an attribute or a stylesheet', async () => {
    const c = await page('remote', { 'ui/index.html': '<!doctype html><link rel="stylesheet" href="s.css">', 'ui/s.css': 'body { background: url("https://cdn.example.com/bg.png") }' })
    expect(c).toMatchObject({ ok: false, detail: expect.stringMatching(/https:\/\/cdn\.example\.com\/bg\.png/) })
  })
})

// PE-B part 3 (spec test): Host answers from a fixture file, still behind the real gate; a check's input from it too
describe('fixtures', () => {
  /** A plugin that writes what each start got from `tasks.list` to `trace`: ok:<count>:<first id>, or refused. */
  const tracing = (trace: string): string =>
    [
      "import { appendFileSync } from 'node:fs'",
      'export default {',
      '  async activate(ctx) {',
      '    let line',
      '    try {',
      '      const { items } = await ctx.astera.tasks.list()',
      "      line = `ok:${items.length}:${items[0]?.id ?? ''}`",
      '    } catch {',
      "      line = 'refused'",
      '    }',
      `    appendFileSync(${JSON.stringify(trace)}, line + String.fromCharCode(10))`,
      '  }',
      '}'
    ].join('\n')
  const traced = async (trace: string): Promise<string[]> => (await fs.readFile(trace, 'utf8')).split('\n').filter((l) => l !== '')

  it('answers a granted call from the fixture', async () => {
    const trace = path.join(work, 'fixture-granted.trace')
    const folder = await write(path.join(work, 'fixture-granted'), trusted('fixture-granted', tracing(trace), { permissions: ['tasks.read'] }))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast, fixtures: { host: { 'tasks-list': [{ id: 't1', title: 'one' }] } } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.filter((c) => !c.ok), JSON.stringify(r.checks)).toEqual([])
    expect((await traced(trace))[0]).toBe('ok:1:t1')
  }, 60_000)

  it('answers a fixture written as status and body with that status', async () => {
    const trace = path.join(work, 'fixture-status.trace')
    const folder = await write(path.join(work, 'fixture-status'), trusted('fixture-status', tracing(trace), { permissions: ['tasks.read'] }))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast, fixtures: { host: { 'tasks-list': { status: 200, body: [{ id: 't2' }] } } } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect((await traced(trace))[0]).toBe('ok:1:t2')
    // Any other status is a refusal the plugin sees as one
    const failing = path.join(work, 'fixture-status-500.trace')
    const again = await write(path.join(work, 'fixture-status-500'), trusted('fixture-status-500', tracing(failing), { permissions: ['tasks.read'] }))
    await testPlugin({ folder: again, version: '1.6.0', launcher, timings: fast, fixtures: { host: { 'tasks-list': { status: 500, body: { error: 'down' } } } } })
    expect((await traced(failing))[0]).toBe('refused')
  }, 60_000)

  it('still refuses an ungranted call that has a fixture: the gate is asked first', async () => {
    const trace = path.join(work, 'fixture-denied.trace')
    const folder = await write(path.join(work, 'fixture-denied'), trusted('fixture-denied', tracing(trace), { permissions: ['tasks.read'] }))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast, fixtures: { host: { 'tasks-list': [{ id: 't1' }] } } })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(byName(r.checks)).toMatchObject({ starts: true, denied: true })
    // Its whole grant first (and again after crash ends it), then tasks.read withheld for denied
    expect(await traced(trace)).toEqual(['ok:1:t1', 'ok:1:t1', 'refused'])
  }, 60_000)

  it('merges check.input over the harness input, keeping its workspace', async () => {
    const seen = path.join(work, 'fixture-check.json')
    const entry = [
      "import { writeFileSync } from 'node:fs'",
      'export default {',
      '  async runCheck(input) {',
      `    writeFileSync(${JSON.stringify(seen)}, JSON.stringify(input))`,
      "    return { status: 'passed', summary: 's' }",
      '  }',
      '}'
    ].join('\n')
    const folder = await write(path.join(work, 'fixture-check'), trusted('fixture-check', entry, { capabilities: ['completion-check'] }))
    const fixtures = { check: { input: { task: { title: 'Fix the login' }, base: 'main', workspace: { root: '/elsewhere' } } } }
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast, fixtures })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    const input = JSON.parse(await fs.readFile(seen, 'utf8')) as { task: { title: string }; base: string; jobId: string; workspace: { root: string } }
    expect(input).toMatchObject({ task: { title: 'Fix the login' }, base: 'main', jobId: 'job_test' })
    expect(input.workspace.root).not.toBe('/elsewhere')
    expect(path.basename(input.workspace.root)).toBe('workspace')
  }, 60_000)

  it('fixturesOf refuses a file that is not the fixture shape, naming the field', () => {
    expect(fixturesOf({ host: { 'tasks-list': [] }, check: { input: { base: 'main' } } })).toEqual({ ok: true, fixtures: { host: { 'tasks-list': [] }, check: { input: { base: 'main' } } } })
    expect(fixturesOf([])).toEqual({ ok: false, problem: expect.stringMatching(/an object/) })
    expect(fixturesOf({ host: 1 })).toEqual({ ok: false, problem: expect.stringMatching(/^host /) })
    expect(fixturesOf({ check: { input: 2 } })).toEqual({ ok: false, problem: expect.stringMatching(/^check\.input /) })
    expect(fixturesOf({ check: 3 })).toEqual({ ok: false, problem: expect.stringMatching(/^check /) })
    expect(fixturesOf({ hosts: {} })).toEqual({ ok: false, problem: expect.stringMatching(/hosts/) })
  })
})

// PE-B part 3 (spec test): a plugin ended from outside must start again; a completion check asked about two commits must
// answer about the one it was asked about
describe('crash and stale', () => {
  /** A completion check that writes each input it is asked with to `trace` (one JSON line each), then answers `body`. */
  const check = (trace: string, body: string): string =>
    [
      "import { appendFileSync } from 'node:fs'",
      'export default {',
      '  async runCheck(input) {',
      `    appendFileSync(${JSON.stringify(trace)}, JSON.stringify(input) + String.fromCharCode(10))`,
      `    ${body}`,
      '  }',
      '}'
    ].join('\n')
  const inputs = async (trace: string): Promise<{ workspace: { head?: string }; previous?: { state?: string; pending: number } }[]> =>
    (await fs.readFile(trace, 'utf8')).split('\n').filter((l) => l !== '').map((l) => JSON.parse(l))
  const checkPlugin = async (name: string, body: string): Promise<{ folder: string; trace: string }> => {
    const trace = path.join(work, `${name}.trace`)
    const folder = await write(path.join(work, name), trusted(name, check(trace, body), { capabilities: ['completion-check'] }))
    return { folder, trace }
  }

  it('fails crash for a plugin that cannot start twice, saying it did not run again', async () => {
    const entry = [
      "import { openSync } from 'node:fs'",
      "// A lock it never lets go: a second start finds it and throws",
      "openSync(new URL('./lock', import.meta.url), 'wx')",
      'export default { async activate() {} }'
    ].join('\n')
    const folder = await write(path.join(work, 'once'), trusted('once', entry))
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(byName(r.checks)).toMatchObject({ starts: true, crash: false })
    expect(r.checks.find((c) => c.name === 'crash')?.detail).toMatch(/did not run again/)
  }, 60_000)

  it('passes stale for a check that names the head it was asked about', async () => {
    const { folder, trace } = await checkPlugin('names-head', "return { status: 'passed', summary: 's', ...(input.workspace.head ? { revision: input.workspace.head } : {}) }")
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'stale'), JSON.stringify(r.checks)).toMatchObject({ ok: true, detail: expect.stringMatching(/the commit it was asked about/) })
    const heads = (await inputs(trace)).map((i) => i.workspace.head).filter((h) => h !== undefined)
    expect(new Set(heads).size).toBe(2)
  }, 60_000)

  it('fails stale for a check that keeps answering its first commit, in Astera\'s words', async () => {
    const body = [
      'globalThis.first ??= input.workspace.head',
      "return { status: 'passed', summary: 's', ...(globalThis.first ? { revision: globalThis.first } : {}) }"
    ].join('\n    ')
    const { folder } = await checkPlugin('first-commit', body)
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'stale')).toMatchObject({ ok: false, detail: expect.stringMatching(/could not tell/) })
  }, 60_000)

  it('asks a pending check again with previous, and judges its second answer', async () => {
    const body = [
      "if (input.workspace.head && !input.previous) return { status: 'pending', summary: 'queued', state: 'x' }",
      "return { status: 'passed', summary: 's', ...(input.workspace.head ? { revision: input.workspace.head } : {}) }"
    ].join('\n    ')
    const { folder, trace } = await checkPlugin('pending-once', body)
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'stale'), JSON.stringify(r.checks)).toMatchObject({ ok: true })
    const again = (await inputs(trace)).filter((i) => i.previous !== undefined)
    expect(again.length).toBeGreaterThan(0)
    expect(again[0].previous).toMatchObject({ state: 'x', pending: 1 })
  }, 60_000)

  it('skips stale when git is not there, saying so', async () => {
    const { folder } = await checkPlugin('no-git', "return { status: 'passed', summary: 's' }")
    const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast, gitPath: path.join(work, 'no-such-git') })
    if (!('checks' in r)) throw new Error(JSON.stringify(r))
    expect(r.checks.find((c) => c.name === 'stale')).toMatchObject({ ok: true, detail: expect.stringMatching(/^skipped/) })
  }, 60_000)
})

// PE-B part 3 final review: how crash ends a plugin, and a person's git settings kept out of stale's own commits
describe('crash and stale, final review', () => {
  // I7: taskkill /T ends the tree on Windows; a second kill of the same pid afterwards could hit a process Windows gave
  // that id next
  it('ends a plugin with taskkill alone on Windows, and its process group elsewhere', () => {
    const calls: string[] = []
    endFromOutside(4321, { platform: 'win32', exec: (file, args) => void calls.push([file, ...args].join(' ')), kill: (p) => (calls.push(`kill ${p}`), true) })
    expect(calls).toEqual(['taskkill /pid 4321 /T /F'])
    calls.length = 0
    endFromOutside(4321, { platform: 'linux', exec: () => void calls.push('exec'), kill: (p) => (calls.push(`kill ${p}`), true) })
    expect(calls).toEqual(['kill -4321'])
    calls.length = 0
    endFromOutside(4321, { platform: 'linux', exec: () => {}, kill: (p) => (calls.push(`kill ${p}`), p > 0) })
    expect(calls).toEqual(['kill -4321', 'kill 4321'])
  })

  // Minor: the person's global hooks and excludes do not reach the commits stale makes in its own workspace
  it('makes its two commits whatever the global git settings say', async () => {
    const home = path.join(work, 'git-home')
    const hooks = path.join(home, 'hooks')
    await fs.mkdir(hooks, { recursive: true })
    await fs.writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await fs.writeFile(path.join(home, 'excludes'), 'astera-plugins-test.txt\n')
    const gitPath = (p: string): string => p.split(path.sep).join('/')
    await fs.writeFile(path.join(home, '.gitconfig'), `[core]\n\thooksPath = ${gitPath(hooks)}\n\texcludesFile = ${gitPath(path.join(home, 'excludes'))}\n`)
    const entry = [
      'export default {',
      '  async runCheck(input) {',
      "    return { status: 'passed', summary: 's', ...(input.workspace.head ? { revision: input.workspace.head } : {}) }",
      '  }',
      '}'
    ].join('\n')
    const folder = await write(path.join(work, 'git-global'), trusted('git-global', entry, { capabilities: ['completion-check'] }))
    const saved = { home: process.env.HOME, profile: process.env.USERPROFILE, xdg: process.env.XDG_CONFIG_HOME }
    process.env.HOME = home
    process.env.USERPROFILE = home
    process.env.XDG_CONFIG_HOME = path.join(home, 'xdg')
    try {
      const r = await testPlugin({ folder, version: '1.6.0', launcher, timings: fast })
      if (!('checks' in r)) throw new Error(JSON.stringify(r))
      expect(r.checks.find((c) => c.name === 'stale'), JSON.stringify(r.checks)).toMatchObject({ ok: true, detail: expect.stringMatching(/the commit it was asked about/) })
    } finally {
      for (const [key, value] of [['HOME', saved.home], ['USERPROFILE', saved.profile], ['XDG_CONFIG_HOME', saved.xdg]] as const)
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
  }, 60_000)
})
