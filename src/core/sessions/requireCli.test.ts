// A Claude or Codex that is not on the computer refuses the start, as an agent terminal's does (host/agentTerminals.ts)
import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requireCli } from './requireCli'

let dir = ''
afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('requireCli', () => {
  it('names what is missing, and where it was looked for', () => {
    expect(() => requireCli('claude', { platform: 'linux', env: { PATH: '/usr/bin:/bin' }, isExecutable: () => false })).toThrow(
      /^CLI_MISSING: claude is not on the PATH the Astera Host runs with, so nothing was started\. Install it on this computer, .*astera runtime status/
    )
  })
  it('lets through one that is there, found as execvp finds it', () => {
    const asked: string[] = []
    requireCli('codex', { platform: 'darwin', env: { PATH: '/a::/b' }, isExecutable: (f) => (asked.push(f), f === '/b/codex') })
    expect(asked).toEqual(['/a/codex', '/b/codex'])
  })
  it('leaves Windows to the open of the terminal, which refuses a file that is not there', () => {
    expect(() => requireCli('claude', { platform: 'win32', env: {}, isExecutable: () => false })).not.toThrow()
  })
  it.skipIf(process.platform === 'win32')('a file that cannot be run is none', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-cli-'))
    await fs.writeFile(path.join(dir, 'claude'), '#!/bin/sh\n')
    expect(() => requireCli('claude', { env: { PATH: dir } })).toThrow(/^CLI_MISSING/)
    await fs.chmod(path.join(dir, 'claude'), 0o755)
    expect(() => requireCli('claude', { env: { PATH: dir } })).not.toThrow()
  })
})
