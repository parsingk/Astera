// The temporary folders an ACP agent's probe runs in (Settings' Test, `agents doctor --probe`): the agent records each one
// as a session in its own store, and the History reads those stores, so it would list a gone folder for every probe
// (mac check of 1.5.9+: astera-reviewer-test-b41WIs and astera-agent-doctor-OXOneE under History).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { PROBE_FOLDER_PREFIX, isProbeFolder } from './probeFolders'

const TMP = path.join(os.tmpdir(), 'astera-probe-folders-tmp')
const REAL = path.join(path.parse(TMP).root, 'private', 'astera-probe-folders-tmp')

describe('isProbeFolder', () => {
  it("is a probe's folder: its prefix and mkdtemp's six characters, right in the temporary folder", () => {
    expect(isProbeFolder(path.join(TMP, 'astera-reviewer-test-b41WIs'), [TMP])).toBe(true)
    expect(isProbeFolder(path.join(TMP, 'astera-agent-doctor-OXOneE'), [TMP])).toBe(true)
    expect(isProbeFolder(path.join(TMP, PROBE_FOLDER_PREFIX.test + 'abc123'), [TMP])).toBe(true)
    expect(isProbeFolder(path.join(TMP, PROBE_FOLDER_PREFIX.doctor + 'abc123'), [TMP])).toBe(true)
  })

  it('takes the temporary folder under any of the spellings given (macOS: /var and /private/var)', () => {
    expect(isProbeFolder(path.join(REAL, 'astera-reviewer-test-b41WIs'), [TMP, REAL])).toBe(true)
    expect(isProbeFolder(path.join(REAL, 'astera-reviewer-test-b41WIs'), [TMP])).toBe(false)
  })

  it('is not a folder of the same name anywhere else, or one below a probe folder', () => {
    expect(isProbeFolder(path.join(os.homedir(), 'astera-reviewer-test-b41WIs'), [TMP])).toBe(false)
    expect(isProbeFolder(path.join(TMP, 'astera-reviewer-test-b41WIs', 'sub'), [TMP])).toBe(false)
  })

  it('is not another folder in the temporary folder', () => {
    for (const name of ['astera-reviewer-test-', 'astera-reviewer-test-abc12', 'astera-reviewer-test-abc1234', 'astera-reviewer-test-abc-12', 'astera-src-abc123', 'my-project']) {
      expect(isProbeFolder(path.join(TMP, name), [TMP])).toBe(false)
    }
    expect(isProbeFolder('', [TMP])).toBe(false)
  })
})

// The probes make their folders with these prefixes, so what the History drops is what they make
describe('the probes', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  it('make their temporary folders with PROBE_FOLDER_PREFIX', () => {
    const ipc = readFileSync(path.join(here, '..', '..', 'main', 'ipc.ts'), 'utf8')
    const agents = readFileSync(path.join(here, '..', '..', 'host', 'agents.ts'), 'utf8')
    expect(ipc).toContain('fs.mkdtemp(path.join(os.tmpdir(), PROBE_FOLDER_PREFIX.test))')
    expect(agents).toContain('fs.mkdtemp(path.join(os.tmpdir(), PROBE_FOLDER_PREFIX.doctor))')
    expect(ipc).not.toContain("'astera-reviewer-test-'")
    expect(agents).not.toContain("'astera-agent-doctor-'")
  })
})
