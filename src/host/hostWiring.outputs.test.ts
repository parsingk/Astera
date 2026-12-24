// Remote render and outputs design §7.4, §7.5: the Host says its two new capabilities in its hello, and a finished run is
// scanned for outputs beside its test result. A text pin: host/index.ts starts a Host and cannot be loaded in a test.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const src = readFileSync(path.join(__dirname, 'index.ts'), 'utf8')

describe('the Host and a run\'s outputs', () => {
  it('says the two capabilities in its hello', () => {
    const hello = src.match(/capabilities: \[[^\n]*\]/g)?.find((l) => l.includes("'remote.files'")) ?? ''
    expect(hello).toContain('SERVER_MEDIA_CAPABILITY')
    expect(hello).toContain('SERVER_LINK_CAPABILITY')
  })
  it('finds ffprobe on the login shell\'s PATH and reads a file by the project\'s read rules', () => {
    expect(src).toMatch(/createMediaProbe\(\{\s*find: \(\) => findFfprobe\(\{ loginPath, env: process\.env, platform: process\.platform \}\)/)
    expect(src).toMatch(/createRunOutputs\(\{[\s\S]{0,400}readablePath\(root, rel, \{ credentials: false \}\)/)
  })
  it('scans a finished run for outputs beside its test result', () => {
    expect(src).toMatch(/onExited: \(s, cwd\) => \{[\s\S]{0,700}serverTests\.recordExit\(s, cwd\)[\s\S]{0,700}runOutputs\.recordExit\(s, cwd\)/)
    expect(src).toMatch(/set: \(runId, o\) => serverRuns\.setOutputs\(runId, o\)/)
  })
  it('hands the probe to the commands with the runs', () => {
    expect(src).toMatch(/serverRuns: \{ runs: serverRuns, tests: serverTests, loginPath, probe: mediaProbe \}/)
  })
})
