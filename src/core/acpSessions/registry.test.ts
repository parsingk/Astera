import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readAcpRegistry, writeAcpRegistry, localRuntimeId, newAcpSessionId, type AcpSessionRecord } from './registry'
import { isAcpSessionId } from './ids'
import { profilePaths } from '../profile/paths'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-reg-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const rec = (id: string): AcpSessionRecord => ({
  schemaVersion: 1,
  id,
  title: null,
  cwd: '/w',
  agent: { id: 'a', instanceId: 'i', name: 'A', adapter: 'acp' },
  binding: { instanceId: 'i', command: 'x', args: ['--acp'], agentName: null, agentVersion: null, runtimeId: 'loc_0123456789abcdef', cwd: '/w', providerSessionId: null },
  lifecycle: 'created',
  generation: 0,
  capabilities: null,
  configOptions: [],
  createdAt: 't',
  updatedAt: 't'
})
const file = () => path.join(profilePaths(dir).acpSessions, 'registry.json')

describe('acp registry', () => {
  it('reads empty when there is no file', async () => {
    expect(await readAcpRegistry(dir)).toEqual([])
  })
  it('writes the registry through a temp file and reads it back', async () => {
    await writeAcpRegistry(dir, [rec('acp_aaaaaaaaaaaa'), rec('acp_bbbbbbbbbbbb')])
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).schemaVersion).toBe(1)
    expect((await readAcpRegistry(dir)).map((r) => r.id)).toEqual(['acp_aaaaaaaaaaaa', 'acp_bbbbbbbbbbbb'])
    expect((await fs.readdir(profilePaths(dir).acpSessions)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
  it('a damaged registry is kept as .bak and reads as empty', async () => {
    await fs.mkdir(profilePaths(dir).acpSessions, { recursive: true })
    await fs.writeFile(file(), '{ not json')
    expect(await readAcpRegistry(dir)).toEqual([])
    expect(await fs.readFile(file() + '.bak', 'utf8')).toBe('{ not json')
  })
  it('an unknown extra field on a record survives a read and write', async () => {
    const r = { ...rec('acp_aaaaaaaaaaaa'), future: { x: 1 } }
    await writeAcpRegistry(dir, [r])
    const back = await readAcpRegistry(dir)
    await writeAcpRegistry(dir, back)
    expect((await readAcpRegistry(dir))[0]).toMatchObject({ future: { x: 1 } })
  })
  it('localRuntimeId is made once and read back the same', async () => {
    const a = await localRuntimeId(dir)
    expect(a).toMatch(/^loc_[0-9a-f]{16}$/)
    expect(await localRuntimeId(dir)).toBe(a)
    expect(await fs.readFile(path.join(profilePaths(dir).acpSessions, 'runtime-id'), 'utf8')).toBe(a)
  })
  it('newAcpSessionId matches the id shape', () => {
    expect(isAcpSessionId(newAcpSessionId())).toBe(true)
  })
})
