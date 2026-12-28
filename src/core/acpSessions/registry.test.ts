import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readAcpRegistry, writeAcpRegistry, updateAcpRegistry, localRuntimeId, newAcpSessionId, optionsUnredacted, type AcpSessionRecord } from './registry'
import { isAcpSessionId } from './ids'
import { profilePaths } from '../profile/paths'
import { StoreUnread } from '../storeFile'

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
  // An agent may put a secret of its environment into an option's name or value (UA-48)
  it("an agent's options are written redacted, and the record handed in keeps them as they were offered", async () => {
    const said = 'OPENAI_API_KEY: sk-abc123'
    const plain = { value: 'ollama/qwen3:4b', name: 'Qwen 3', description: 'local' }
    const think = { id: 'think', name: 'Think', type: 'boolean' as const, currentValue: true }
    const r: AcpSessionRecord = {
      ...rec('acp_aaaaaaaaaaaa'),
      configOptions: [
        { id: said, name: said, description: said, category: said, type: 'select', currentValue: said, options: [{ value: said, name: said, description: said }, plain] },
        think
      ]
    }
    await writeAcpRegistry(dir, [r])
    expect(await fs.readFile(file(), 'utf8')).not.toContain('sk-abc123')
    expect(r.configOptions[0]).toMatchObject({ id: said, currentValue: said })
    const [back] = await readAcpRegistry(dir)
    expect(back.configOptions[0]).toMatchObject({ name: 'OPENAI_API_KEY: [redacted]', currentValue: 'OPENAI_API_KEY: [redacted]' })
    expect(back.configOptions[0].options![1]).toEqual(plain)
    expect(back.configOptions[1]).toEqual(think)
    expect(optionsUnredacted(r)).toBe(true)
    expect(optionsUnredacted(back)).toBe(false)
  })
  it('options an older version wrote as they were offered are redacted by the next write, whichever record it is for', async () => {
    await fs.mkdir(profilePaths(dir).acpSessions, { recursive: true })
    const old = { ...rec('acp_aaaaaaaaaaaa'), configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: 'OPENAI_API_KEY: sk-abc123', options: [] }] }
    // One record's options are no list at all: it is written on, and stops no other
    const odd = { ...rec('acp_cccccccccccc'), configOptions: 'none' }
    await fs.writeFile(file(), JSON.stringify({ schemaVersion: 1, sessions: [old, odd] }))
    await updateAcpRegistry(dir, (r) => [...r, rec('acp_bbbbbbbbbbbb')])
    expect(await fs.readFile(file(), 'utf8')).not.toContain('sk-abc123')
    expect((await readAcpRegistry(dir)).map((r) => r.id)).toEqual(['acp_aaaaaaaaaaaa', 'acp_cccccccccccc', 'acp_bbbbbbbbbbbb'])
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
  it('two concurrent updates both land', async () => {
    await Promise.all([
      updateAcpRegistry(dir, (r) => [...r, rec('acp_aaaaaaaaaaaa')]),
      updateAcpRegistry(dir, (r) => [...r, rec('acp_bbbbbbbbbbbb')])
    ])
    expect((await readAcpRegistry(dir)).map((r) => r.id).sort()).toEqual(['acp_aaaaaaaaaaaa', 'acp_bbbbbbbbbbbb'])
  })
  it('an entry without an id is dropped, and the original text is kept as .bak', async () => {
    await fs.mkdir(profilePaths(dir).acpSessions, { recursive: true })
    const text = JSON.stringify({ schemaVersion: 1, sessions: [rec('acp_aaaaaaaaaaaa'), { title: 'no id' }] })
    await fs.writeFile(file(), text)
    expect((await readAcpRegistry(dir)).map((r) => r.id)).toEqual(['acp_aaaaaaaaaaaa'])
    expect(await fs.readFile(file() + '.bak', 'utf8')).toBe(text)
  })
  describe('localRuntimeId damage', () => {
    const idFile = () => path.join(profilePaths(dir).acpSessions, 'runtime-id')
    it('a deleted file makes a new id and says so once records exist', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const a = await localRuntimeId(dir)
      await writeAcpRegistry(dir, [rec('acp_aaaaaaaaaaaa')])
      await fs.rm(idFile())
      const b = await localRuntimeId(dir)
      expect(b).toMatch(/^loc_[0-9a-f]{16}$/)
      expect(b).not.toBe(a)
      expect(warn).toHaveBeenCalledTimes(1)
      warn.mockRestore()
    })
    it('a corrupt file is kept as .bak and replaced, with a log', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await fs.mkdir(profilePaths(dir).acpSessions, { recursive: true })
      await fs.writeFile(idFile(), 'garbage')
      const id = await localRuntimeId(dir)
      expect(id).toMatch(/^loc_[0-9a-f]{16}$/)
      expect(await fs.readFile(idFile() + '.bak', 'utf8')).toBe('garbage')
      expect(await fs.readFile(idFile(), 'utf8')).toBe(id)
      expect(warn).toHaveBeenCalledTimes(1)
      warn.mockRestore()
    })
    it('an unreadable file throws StoreUnread and is not replaced', async () => {
      await fs.mkdir(idFile(), { recursive: true }) // a folder: EISDIR on read
      await expect(localRuntimeId(dir)).rejects.toBeInstanceOf(StoreUnread)
    })
    it('concurrent first calls agree', async () => {
      const ids = await Promise.all([localRuntimeId(dir), localRuntimeId(dir), localRuntimeId(dir)])
      expect(new Set(ids).size).toBe(1)
    })
    it.each(['EPERM', 'ENOTSUP'])('still makes a stable id when hard links fail with %s', async (code) => {
      const link = vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('no links'), { code }))
      const id = await localRuntimeId(dir)
      expect(id).toMatch(/^loc_[0-9a-f]{16}$/)
      expect(await localRuntimeId(dir)).toBe(id)
      link.mockRestore()
    })
    it('leaves no .tmp when writing the temp file fails', async () => {
      const w = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (f) => {
        await fs.appendFile(f as string, 'x')
        throw Object.assign(new Error('full'), { code: 'ENOSPC' })
      })
      await expect(localRuntimeId(dir)).rejects.toThrow('full')
      w.mockRestore()
      expect((await fs.readdir(profilePaths(dir).acpSessions)).filter((n) => n.endsWith('.tmp'))).toEqual([])
    })
  })
  it('two reads of a registry that drops an entry leave one .bak', async () => {
    await fs.mkdir(profilePaths(dir).acpSessions, { recursive: true })
    await fs.writeFile(file(), JSON.stringify({ schemaVersion: 1, sessions: [rec('acp_aaaaaaaaaaaa'), { title: 'no id' }] }))
    await readAcpRegistry(dir)
    await readAcpRegistry(dir)
    expect((await fs.readdir(profilePaths(dir).acpSessions)).filter((n) => n.includes('.bak'))).toHaveLength(1)
  })
})
