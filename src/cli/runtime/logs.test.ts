import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendFileSync, promises as fs, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLogs, type LogsDeps } from './logs'
import { createHider } from '../../core/log/hider'
import { listLogs, logFileOf } from '../../core/log/logFiles'
import { readLogPage } from '../../core/log/logPages'

let dir: string
let file: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-clilogs-'))
  await fs.mkdir(path.join(dir, 'host'))
  file = path.join(dir, 'host', 'host.log')
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))
const lines = (a: number, b: number): string => Array.from({ length: b - a }, (_, i) => `line ${a + i}\n`).join('')
const rig = (over: Partial<LogsDeps> = {}) => {
  let out = ''
  const deps: LogsDeps = {
    agentSession: false,
    logs: () => listLogs(dir),
    log: async (ask) => {
      const at = logFileOf(dir, ask.name)
      const page = at && (await readLogPage(at, ask, createHider([])))
      return page ? { name: ask.name, ...page } : null
    },
    write: (text) => void (out += text),
    sleep: async () => {},
    going: () => false,
    ...over
  }
  return { run: (args: Parameters<typeof runLogs>[0]) => runLogs(args, deps), out: () => out }
}
const body = (r: Awaited<ReturnType<typeof runLogs>>): Record<string, unknown> => {
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.body as Record<string, unknown>
}

describe('astera runtime logs (remote logs and diagnosis design §5.8)', () => {
  it('gives the last 200 lines of the Host log, or as many as asked, over any number of pages', async () => {
    writeFileSync(`${file}.1`, lines(0, 30_000))
    writeFileSync(file, lines(30_000, 60_000))
    const { run } = rig()
    expect(body(await run({}))).toEqual({ name: 'host', text: lines(59_800, 60_000), lines: 200 })
    expect(body(await run({ name: 'host', lines: 50_000 }))).toEqual({ name: 'host', text: lines(10_000, 60_000), lines: 50_000 })
    expect(body(await run({ lines: 100_000 }))).toMatchObject({ lines: 60_000 })
  })
  it('lists them', async () => {
    writeFileSync(file, 'x\n')
    expect(body(await rig().run({ list: true }))).toMatchObject({ logs: [{ name: 'host', size: 2 }], total: 2 })
  })
  it('gives one page with its cursors, as the app reads it', async () => {
    writeFileSync(file, lines(0, 50_000))
    const { run } = rig()
    const last = body(await run({ page: true, name: 'host' })) as { text: string; start: string; end: string; atStart: boolean }
    expect(last).toMatchObject({ name: 'host', atStart: false, atEnd: true })
    const before = body(await run({ name: 'host', before: last.start })) as { text: string }
    expect(lines(0, 50_000).endsWith(before.text + last.text)).toBe(true)
    appendFileSync(file, 'new\n')
    expect(body(await run({ name: 'host', after: last.end }))).toMatchObject({ text: 'new\n' })
  })
  // Final review, minor 25: over SSH each page is a connection and a login, and an answer past 4 MiB is cut off
  it('a page ahead of a cursor is as large as an answer over SSH can be', async () => {
    writeFileSync(file, lines(0, 400_000))
    const { run } = rig()
    const last = body(await run({ page: true })) as { start: string; text: string }
    expect(last.text.length).toBeLessThanOrEqual(256 * 1024)
    const before = body(await run({ before: last.start })) as { text: string; start: string }
    expect(before.text.length).toBeGreaterThan(1000 * 1024)
    writeFileSync(file, `${'"\\'.repeat(50)}\n`.repeat(40_000) + 'end\n')
    const quoted = body(await run({ page: true })) as { start: string }
    const wide = body(await run({ before: quoted.start })) as { text: string }
    expect(JSON.stringify(wide).length).toBeLessThan(3 * 1024 * 1024)
    writeFileSync(file, `${'\u0001'.repeat(99)}\n`.repeat(40_000) + 'end\n')
    const worst = body(await run({ before: (body(await run({ page: true })) as { start: string }).start })) as { text: string }
    expect(JSON.stringify(worst).length).toBeLessThan(3 * 1024 * 1024)
    expect(worst.text.length).toBeGreaterThan(100_000)
  })
  it('follows: prints the last lines, then what comes, over a rotation, until it is stopped', async () => {
    writeFileSync(file, lines(0, 3))
    let turn = 0
    const r = rig({
      sleep: async () => {
        turn++
        if (turn === 1) appendFileSync(file, 'four\nhalf')
        if (turn === 2) {
          appendFileSync(file, ' done\n')
          renameSync(file, `${file}.1`)
          writeFileSync(file, 'next\n')
        }
      },
      going: () => turn < 3
    })
    expect(await r.run({ follow: true, lines: 2 })).toMatchObject({ ok: true })
    expect(r.out()).toBe('line 1\nline 2\nfour\nhalf done\nnext\n')
  })
  // Final review, minor 8: another program's colours and titles are no commands for the terminal that shows them
  it('follows without the control characters of a terminal', async () => {
    writeFileSync(file, 'one \u001b]0;title\u0007 \u001b[31mred\u001b[0m\n\u009b2J\n')
    let turn = 0
    const r = rig({ sleep: async () => void (turn++ === 0 && appendFileSync(file, 'two\u001b[2J\n')), going: () => turn < 2 })
    await r.run({ follow: true })
    expect(r.out()).toBe('one ]0;title [31mred[0m\n2J\ntwo[2J\n')
  })
  it('says a log it follows started again, and waits for one that is not there yet', async () => {
    let turn = 0
    const r = rig({
      sleep: async () => {
        turn++
        if (turn === 1) writeFileSync(file, lines(0, 3))
        if (turn === 2) writeFileSync(file, 'cut\n')
      },
      going: () => turn < 3
    })
    await r.run({ follow: true })
    expect(r.out()).toBe('line 0\nline 1\nline 2\n(the log started again)\ncut\n')
  })
  it('refuses what does not go together, a number that is none, and a name that is no log with the names there are', async () => {
    writeFileSync(file, 'x\n')
    const { run } = rig()
    for (const args of [{ lines: 0 }, { lines: 100_001 }, { lines: 1.5 }, { list: true, follow: true }, { follow: true, page: true }, { lines: 3, before: 'x' }, { before: 'x', after: 'y' }, { follow: true, json: true }])
      expect(await run(args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    // Final review, minor 9: a flag with nothing after it
    for (const flag of ['name', 'before', 'after'] as const)
      expect(await run({ [flag]: true } as never), flag).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: `--${flag} needs a value` } })
    expect(await run({ name: 'nope' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND', message: expect.stringContaining('host') } })
    expect(await run({ name: 'gateway' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
  })
  it('an agent session is refused', async () => {
    writeFileSync(file, 'x\n')
    const { run } = rig({ agentSession: true })
    for (const args of [{}, { list: true }, { follow: true }]) expect(await run(args)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
  })
})
