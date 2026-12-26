import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DIAGNOSE_HOST_WAIT_MS, runDiagnose, type DiagnoseDeps } from './diagnose'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-clidiag-'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const NAME = 'astera-diagnostics-20261226-1403.zip'
const answer = (text: string) => ({ name: NAME, size: Buffer.byteLength(text), sha256: 'a'.repeat(64), base64: Buffer.from(text).toString('base64'), leftOut: ['host: only its last 1 KB of 2 KB'] })
const rig = (host: Awaited<ReturnType<DiagnoseDeps['hostCall']>>, over: Partial<DiagnoseDeps> = {}) => {
  const asked: unknown[] = []
  const whys: string[] = []
  const deps: DiagnoseDeps = {
    agentSession: false,
    cwd: dir,
    hostCall: async (cmd, args, o) => (asked.push([cmd, args, o]), host),
    local: async (why, o) => (whys.push(why), { ...answer(`local ${String(o.allLogs)}`) }),
    ...over
  }
  return { run: (args: Parameters<typeof runDiagnose>[0]) => runDiagnose(args, deps), asked, whys }
}

describe('astera runtime diagnose (remote logs and diagnosis design §5.8)', () => {
  it('the Host makes it when it answers, and it is written here, for this user alone', async () => {
    const r = rig({ status: 200, body: answer('from the Host') })
    expect(await r.run({ allLogs: true })).toEqual({ ok: true, body: { file: path.join(dir, NAME), size: 13, leftOut: ['host: only its last 1 KB of 2 KB'], madeBy: 'host' } })
    expect(await fs.readFile(path.join(dir, NAME), 'utf8')).toBe('from the Host')
    if (process.platform !== 'win32') expect((await fs.stat(path.join(dir, NAME))).mode & 0o777).toBe(0o600)
    expect(r.asked).toEqual([['runtime-diagnose', { allLogs: true }, { timeoutMs: DIAGNOSE_HOST_WAIT_MS }]])
    expect(DIAGNOSE_HOST_WAIT_MS).toBe(40_000)
    expect(r.whys).toEqual([])
  })
  it('no Host, an older one, one that hangs and one that answers nonsense: made here, and it says why', async () => {
    const cases: Array<[Parameters<typeof rig>[0], RegExp]> = [
      [{ down: true }, /no Host is running/],
      [{ status: 501, body: { error: 'this Host does not answer runtime-diagnose' } }, /does not make one \(501/],
      [{ status: 400, body: { error: 'unknown command' } }, /does not make one \(400/],
      [{ error: { code: 'TIMEOUT', message: 'x' } }, /did not answer in 40 s/],
      [{ error: { code: 'FAILED', message: 'another build' } }, /could not be asked \(another build\)/],
      [{ status: 200, body: { name: '../x' } }, /cannot be read/]
    ]
    for (const [i, [host, why]] of cases.entries()) {
      const r = rig(host)
      const out = path.join(dir, `${i}.zip`)
      expect(await r.run({ out })).toMatchObject({ ok: true, body: { file: out, madeBy: 'command line', why: expect.stringMatching(why) } })
      expect(r.whys[0]).toMatch(why)
      expect(await fs.readFile(out, 'utf8')).toBe('local false')
    }
  })
  it('--stdout writes nothing and gives the bytes', async () => {
    const r = rig({ status: 200, body: answer('x') })
    expect(await r.run({ stdout: true })).toEqual({ ok: true, body: answer('x') })
    expect(await fs.readdir(dir)).toEqual([])
    expect(await r.run({ stdout: true, out: 'a.zip' })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
  })
  it('--out names a file or a folder, and an existing file is never replaced', async () => {
    const r = rig({ status: 200, body: answer('x') })
    await fs.mkdir(path.join(dir, 'sub'))
    expect(await r.run({ out: 'sub' })).toMatchObject({ body: { file: path.join(dir, 'sub', NAME) } })
    await fs.writeFile(path.join(dir, 'mine.zip'), 'mine')
    expect(await r.run({ out: 'mine.zip' })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(await fs.readFile(path.join(dir, 'mine.zip'), 'utf8')).toBe('mine')
    expect(await r.run({ out: path.join('no', 'such', 'x.zip') })).toMatchObject({ ok: false, error: { code: 'FAILED' } })
  })
  it('an agent session is refused, and one that cannot be made says why', async () => {
    const r = rig({ down: true }, { agentSession: true })
    expect(await r.run({})).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(r.asked).toEqual([])
    expect(await rig({ down: true }, { local: () => Promise.reject(new Error('boom')) }).run({})).toMatchObject({ ok: false, error: { code: 'FAILED', message: expect.stringContaining('boom') } })
  })
  // Final review, minor 9
  it('--out with nothing after it is refused before anything is made', async () => {
    const r = rig({ down: true })
    expect(await r.run({ out: true } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: '--out needs a value' } })
  })
})
