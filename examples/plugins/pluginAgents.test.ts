// The two samples of a plugin that adds an agent (provider plugin SDK design §9): Mock Agent declares one on a program of
// its own, in a chat and in a terminal, with accounts; Echo is a whole agent in a script, which Astera's Node runs. Each
// manifest is one Astera installs, and Echo answers Astera's own ACP client as a chat would ask it.
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../src/core/plugins/manifest'
import { AGENTS_MIN_ASTERA } from '../../src/core/plugins/agentDeclarations'
import { PLUGIN_SERVED_CAPABILITIES } from '../../src/core/plugins/manifest'
import { checkPluginFolder } from '../../src/host/plugins/folderCheck'
import { openAcpSession, type AcpSession } from '../../src/core/acp/client'
import { JSONRPC_LINE_MAX_CHARS } from '../../src/core/acp/jsonRpc'
import { nodeProcFactory } from '../../src/core/sessions/nodeProcFactory'

const here = path.dirname(fileURLToPath(import.meta.url))
const MOCK = path.join(here, 'mock-agent')
const ECHO = path.join(here, 'echo-adapter')
const read = (dir: string, file: string): string => readFileSync(path.join(dir, file), 'utf8')
const manifestOf = (dir: string) => {
  const parsed = parseManifest(JSON.parse(read(dir, 'package.json')))
  if (!parsed.ok) throw new Error(parsed.problems.join('; '))
  return parsed.manifest
}

describe('the Mock Agent sample', () => {
  it('declares one agent on a program, in a chat and a terminal, each account in its own folder', () => {
    const m = manifestOf(MOCK)
    expect(m).toMatchObject({ apiVersion: '2', trust: 'trusted', permissions: ['agents.register'] })
    expect(m.entry).toBeUndefined()
    expect(JSON.parse(read(MOCK, 'package.json')).engines).toEqual({ astera: `>=${AGENTS_MIN_ASTERA}` })
    const [agent, ...rest] = m.contributes.agents ?? []
    expect(rest).toEqual([])
    expect(agent).toMatchObject({ id: 'mock', command: 'mock-agent', acp: { args: ['acp'] }, account: { homeEnv: 'MOCK_AGENT_HOME' } })
    expect(agent.terminal?.prompt).toEqual({ args: ['{prompt}'] })
  })

  it('installs as written', async () => {
    const r = await checkPluginFolder(MOCK, { version: AGENTS_MIN_ASTERA, capabilities: PLUGIN_SERVED_CAPABILITIES })
    expect(r.problems).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('says how to install it and links the guide', () => {
    expect(read(MOCK, 'README.md')).toContain('astera plugins install --path examples/plugins/mock-agent')
    expect(read(MOCK, 'README.md')).toContain('docs/plugins.md#agents)')
  })
})

describe('the Echo sample', () => {
  let session: AcpSession | undefined
  afterEach(() => {
    session?.close()
    session = undefined
  })

  it('declares one agent whose program is a script in the plugin, needing nothing installed', async () => {
    const m = manifestOf(ECHO)
    expect(m).toMatchObject({ apiVersion: '2', trust: 'trusted', permissions: ['agents.register'] })
    expect(m.contributes.agents).toEqual([expect.objectContaining({ id: 'echo', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } })])
    expect(JSON.parse(read(ECHO, 'package.json')).dependencies).toBeUndefined()
    const r = await checkPluginFolder(ECHO, { version: AGENTS_MIN_ASTERA, capabilities: PLUGIN_SERVED_CAPABILITIES })
    expect(r.problems).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('says how to install it and links the guide', () => {
    expect(read(ECHO, 'README.md')).toContain('astera plugins install --path examples/plugins/echo-adapter')
    expect(read(ECHO, 'README.md')).toContain('docs/plugins.md#agents)')
  })

  // What a chat with it does, through the client Astera's workers and Test use, on this Node as Astera's would run it
  it('says back what it is told, and ends a turn cancelled when asked', async () => {
    const proc = nodeProcFactory(process.execPath, [path.join(ECHO, 'dist', 'echo.mjs')], {
      cwd: os.tmpdir(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      group: true,
      maxLineChars: JSONRPC_LINE_MAX_CHARS
    })
    session = await openAcpSession({ proc, cwd: os.tmpdir(), clientVersion: AGENTS_MIN_ASTERA, log: () => {} })
    expect(session.agent).toMatchObject({ name: 'echo', title: 'Echo' })
    const turn = await session.prompt('hello there')
    expect(turn).toMatchObject({ stopReason: 'end_turn', text: 'hello there' })
    const long = session.prompt('word '.repeat(400))
    await new Promise((r) => setTimeout(r, 200))
    await session.cancel()
    expect((await long).stopReason).toBe('cancelled')
  }, 30_000)
})
