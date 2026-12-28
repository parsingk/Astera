// The release checks' own tools (release checks design §5.2, §5.3): a check that reads an answer wrongly, or that did not
// run, must not pass. The machines and the scenarios themselves run in CI (.github/workflows/linux-package.yml).
import { describe, it, expect } from 'vitest'
import { dataOf, differences, errorOf, until } from './answers.mjs'
import { runScenarios } from './runner.mjs'
import { chooseLast, nextPatch, versionsProblem } from './last.mjs'
import { planOf } from './agent.mjs'
import { quoted } from './machine.mjs'
import { declared as service } from './service.mjs'
import { declared as windows } from './windows.mjs'
import { buildSpecFile } from '../../src/core/orchestration/exec/coordinator'

const ran = (over) => ({ code: 0, stdout: '', stderr: '', ...over })

describe('dataOf and errorOf', () => {
  it('read the envelope of an answer', () => {
    expect(dataOf(ran({ stdout: '{"ok":true,"data":{"id":"x"}}\n' }), 'jobs create')).toEqual({ id: 'x' })
    expect(errorOf(ran({ code: 6, stdout: '{"ok":false,"error":{"code":"CONFLICT","message":"no"}}' }), 'the write')).toEqual({ code: 'CONFLICT', message: 'no', exit: 6 })
  })
  it('a refusal read as data, and an answer read as a refusal, say what happened', () => {
    expect(() => dataOf(ran({ code: 6, stdout: '{"ok":false,"error":{"code":"CONFLICT","message":"no"}}' }), 'jobs create')).toThrow('jobs create: CONFLICT: no')
    expect(() => errorOf(ran({ stdout: '{"ok":true,"data":{}}' }), 'a write by a read-only computer')).toThrow('a write by a read-only computer was let through')
  })
  it('no JSON is an error that shows what came', () => {
    expect(() => dataOf(ran({ code: 127, stderr: 'astera: not found' }), 'version')).toThrow(/version: no answer \(exit 127\).*astera: not found/s)
  })
})

describe('until', () => {
  const clock = () => {
    let t = 0
    return { now: () => t, sleep: async (ms) => void (t += ms) }
  }
  it('gives the value of the first look that has one', async () => {
    let n = 0
    expect(await until(async () => (++n < 3 ? { seen: `look ${n}` } : { value: 'up' }), { what: 'the Host', ms: 10_000, ...clock() })).toBe('up')
  })
  it('at its deadline says for what, for how long, and what was seen last', async () => {
    await expect(until(async () => ({ seen: 'host: not running' }), { what: 'the Host', ms: 10_000, ...clock() })).rejects.toThrow('the Host did not come within 10 s; last seen: host: not running')
  })
  it('a look that throws is a look with nothing seen but its error', async () => {
    await expect(until(async () => Promise.reject(new Error('ssh: refused')), { what: 'a login', ms: 1_000, ...clock() })).rejects.toThrow('a login did not come within 1 s; last seen: ssh: refused')
  })
})

describe('differences', () => {
  const skip = /At$|[vV]ersion/
  it('names what changed and what is gone by its place, and lets what is new through', () => {
    const before = { items: [{ id: 'a', title: 'one', createdAt: 1 }, { id: 'b' }], count: 2, hostVersion: '1' }
    expect(differences(before, structuredClone(before), { ignore: skip })).toEqual([])
    expect(differences(before, { items: [{ id: 'a', title: 'two', createdAt: 9, extra: true }, { id: 'b' }], hostVersion: '2' }, { ignore: skip })).toEqual(['items.0.title: "one" became "two"', 'count: 2 is gone'])
    expect(differences({ l: [1, 2] }, { l: [1] }, { ignore: skip })).toEqual(['l.1: 2 is gone'])
  })
  it('one more in a list is a difference: a record nobody made', () => {
    expect(differences({ l: [1] }, { l: [1, 2] }, { ignore: skip })).toEqual(['l: 1 became 2 long'])
  })
})

describe('runScenarios', () => {
  const play = async (declared, groups, limitMs) => {
    const lines = []
    const events = []
    const code = await runScenarios({
      title: 't',
      declared,
      ...(limitMs ? { limits: { scenario: limitMs, open: limitMs, after: limitMs } } : {}),
      log: (l) => lines.push(l),
      groups: groups.map((g) => ({ open: async () => 'ctx', dump: async () => events.push(`dump ${g.name}`), close: async () => events.push(`close ${g.name}`), ...g }))
    })
    return { code, text: lines.join('\n'), events }
  }
  const ok = (id) => ({ id, name: `${id} name`, run: async () => {} })
  const bad = (id) => ({ id, name: `${id} name`, run: async () => Promise.reject(new Error('the service is down')) })

  it('passes when every declared scenario passed', async () => {
    const r = await play(['L1', 'L2'], [{ name: 'a', scenarios: [ok('L1')] }, { name: 'b', scenarios: [ok('L2')] }])
    expect(r.code).toBe(0)
    expect(r.events).toEqual(['close a', 'close b'])
  })
  it('one that fails fails the run, and the rest of its machine did not run; other machines go on', async () => {
    const r = await play(['L1', 'L2', 'L3'], [{ name: 'a', scenarios: [bad('L1'), ok('L2')] }, { name: 'b', scenarios: [ok('L3')] }])
    expect(r.code).toBe(1)
    expect(r.text).toContain('L1 L1 name: FAILED: the service is down')
    expect(r.text).toContain('L2 L2 name: NOT RUN: L1 failed')
    expect(r.text).toMatch(/L3 L3 name: ok/)
    expect(r.events).toEqual(['dump a', 'close a', 'close b'])
  })
  it('one that is declared and in no group, and one that is in a group and not declared, fail the run', async () => {
    expect((await play(['L1', 'L9'], [{ name: 'a', scenarios: [ok('L1')] }])).text).toContain('L9: NOT RUN: no machine has it')
    expect((await play(['L1', 'L9'], [{ name: 'a', scenarios: [ok('L1')] }])).code).toBe(1)
    const extra = await play(['L1'], [{ name: 'a', scenarios: [ok('L1'), ok('L2')] }])
    expect([extra.code, extra.text.includes('L2 L2 name: not declared')]).toEqual([1, true])
  })
  it('a machine that does not come up fails all its scenarios, and is still closed', async () => {
    const r = await play(['L1'], [{ name: 'a', scenarios: [ok('L1')], open: async () => Promise.reject(new Error('no sshd')) }])
    expect(r.code).toBe(1)
    expect(r.text).toContain('L1 L1 name: NOT RUN: the machine did not come up: no sshd')
  })
  // A broken W6 held a Windows runner until GitHub ended the job, and left no word of why (final review I4)
  it('one that never ends is ended and named, and so are a dump and a close', async () => {
    const forever = () => new Promise(() => {})
    const r = await play(['L1', 'L2', 'L3'], [
      { name: 'a', scenarios: [{ id: 'L1', name: 'L1 name', run: forever }, ok('L2')], dump: forever, close: forever },
      { name: 'b', scenarios: [ok('L3')] }
    ], 20)
    expect(r.code).toBe(1)
    expect(r.text).toContain('L1 L1 name: FAILED: it did not end within 0.02 s')
    expect(r.text).toContain('the logs could not be read: it did not end within 0.02 s')
    expect(r.text).toContain('a was not cleaned up: it did not end within 0.02 s')
    expect(r.text).toMatch(/L3 L3 name: ok/)
  })
  it('a close that throws does not hide what the scenarios said', async () => {
    const r = await play(['L1'], [{ name: 'a', scenarios: [ok('L1')], close: async () => Promise.reject(new Error('busy')) }])
    expect([r.code, r.text.includes('busy')]).toEqual([0, true])
  })
})

describe('chooseLast and nextPatch', () => {
  const release = (tag, ...names) => ({ tag_name: tag, assets: names.map((name) => ({ name, digest: 'sha256:ab', browser_download_url: `https://x/${name}` })) })
  it('takes the Host package of a release that has one, and the app’s deb of one from before it', () => {
    expect(chooseLast(release('v1.5.12', 'astera-1.5.12-amd64.deb', 'astera-host_1.5.12_amd64.deb'))).toMatchObject({ version: '1.5.12', kind: 'host-package', asset: { name: 'astera-host_1.5.12_amd64.deb' } })
    expect(chooseLast(release('v1.5.11', 'astera-1.5.11-amd64.deb', 'latest-linux.yml'))).toMatchObject({ version: '1.5.11', kind: 'app', asset: { name: 'astera-1.5.11-amd64.deb' } })
  })
  it('a plugin’s release marked latest is said, not tested', () => {
    expect(() => chooseLast(release('plugin-sonarqube-check-v0.1.0', 'a.tgz'))).toThrow('the latest release is plugin-sonarqube-check-v0.1.0, not one of the app')
    expect(() => chooseLast(release('v1.5.11', 'latest.yml'))).toThrow('v1.5.11 has no Linux deb')
  })
  it('the build that follows a version is one patch higher', () => {
    expect(nextPatch('1.5.11')).toBe('1.5.12')
    expect(() => nextPatch('1.5.11-rc.1')).toThrow()
  })
  // The next version must be newer than both: than this one by the build, than the last release by the branch
  it('says when the next version is not one above this, or not above the last release', () => {
    expect(versionsProblem({ now: '1.5.11', next: '1.5.12', last: '1.5.11' })).toBeNull()
    expect(versionsProblem({ now: '1.5.12', next: '1.5.13', last: '1.5.11' })).toBeNull()
    expect(versionsProblem({ now: '1.5.11', next: '1.5.11', last: '1.5.11' })).toBe('the next version is 1.5.11, not 1.5.12')
    expect(versionsProblem({ now: '1.5.9', next: '1.5.10', last: '1.5.12' })).toBe('this branch builds 1.5.9 and v1.5.12 is out: bring it up to date with develop, then run this again')
  })
})

describe('the stand-in agent', () => {
  const task = 'release-check: {"write":"one.txt","text":"one","waitFor":"/home/box/go/one"}'
  const spec = (over = {}) => buildSpecFile({ title: 'one', spec: task, taskId: 'tsk_1', dispatchId: 'dsp_1', ...over })
  const plan = (text) => planOf(['--settings', '/p/s.json', '--', 'Read /p/orch/specs/a.md and follow the instructions in it'], (p) => (p === '/p/orch/specs/a.md' ? text : null))
  // The instructions are the Host's own (buildSpecFile), so a change of them breaks this and not a job in CI
  it('reads what to do, whom to report to and whether to commit from the instructions a worker is given', () => {
    expect(plan(spec())).toEqual({ taskId: 'tsk_1', dispatchId: 'dsp_1', commit: false, todo: { write: 'one.txt', text: 'one', waitFor: '/home/box/go/one' } })
    expect(plan(spec({ committing: true }))).toMatchObject({ commit: true })
    expect(plan(spec({ committing: true, inProjectFolder: true }))).toMatchObject({ commit: true })
  })
  it('answers for its version', () => {
    expect(planOf(['--version'], () => null)).toEqual({ version: true })
  })
  it('does nothing it was not told: another prompt, no line for it, a file that is not there', () => {
    expect(() => planOf(['--', 'hello'], () => null)).toThrow(/does not know/)
    expect(() => plan(buildSpecFile({ title: 'x', spec: 'write a poem', taskId: 't', dispatchId: 'd' }))).toThrow(/release-check/)
    expect(() => planOf(['--', 'Read /gone.md and follow the instructions in it'], () => null)).toThrow(/gone\.md/)
  })
})

// Release checks design §5.4 to §5.6: the tables' rows. Leaving one out of the scripts means leaving it out here too
describe('the scenarios a run must have played', () => {
  it('are the design’s, once each', () => {
    expect([...service].sort()).toEqual(['L1', 'L10', 'L11', 'L2', 'L2b', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'M1', 'M2', 'M3', 'N1', 'N2', 'N3'])
    expect(windows).toEqual(['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9'])
  })
})

describe('quoted', () => {
  it('is one word for the shell at the other end', () => {
    expect(quoted("a 'b' $c")).toBe(`'a '\\''b'\\'' $c'`)
  })
})
