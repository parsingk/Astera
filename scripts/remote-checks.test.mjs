// docs/remote-checks.md says what holds each of the 48 promises of remote work. A test that was renamed, a scenario that
// is gone or a row that says "held" and names nothing must not stay there as if it held one.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { problemsWith, readChecks, thisRepository } from './remote-checks.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const page = readFileSync(join(root, 'docs', 'remote-checks.md'), 'utf8')

describe('readChecks', () => {
  const row = (cells) => `| ID | Promise | State | Held by |\n|---|---|---|---|\n| ${cells} |\n`
  it('reads what holds a row: a test by a part of its name, a file, scenarios, a job, a look by hand, and what is missing', () => {
    expect(readChecks(row('RW-07 | Refused | held in part | W7, L2<br>`src/a.test.ts` "a name; with `ticks`"<br>`scripts/b.sh`<br>job `not-x64`<br>By hand, 2026-12-27: seen there<br>Not seen: on ARM'))).toEqual([
      {
        id: 'RW-07',
        want: 'Refused',
        state: 'held in part',
        heldBy: [{ scenario: 'W7' }, { scenario: 'L2' }, { test: 'src/a.test.ts', name: 'a name; with `ticks`' }, { test: 'scripts/b.sh' }, { job: 'not-x64' }, { byHand: '2026-12-27', what: 'seen there' }],
        missing: 'on ARM'
      }
    ])
  })
  it('a cell it cannot read is an error and not a row with nothing in it', () => {
    expect(() => readChecks(row('RW-07 | Refused | held | somewhere in the tests'))).toThrow('RW-07: "somewhere in the tests"')
  })
})

describe('problemsWith', () => {
  const held = (heldBy, more = {}) => ({ id: 'RW-01', want: 'x', state: 'held', heldBy, ...more })
  const repository = { read: (f) => (f === 'src/a.test.ts' ? "it('does the thing')" : null), scenarios: new Set(['A1']), jobs: new Set(['verify']) }
  const said = (rows) => problemsWith(rows, repository).filter((p) => p.startsWith('RW-01'))
  it('names a file, a test, a scenario and a job that are not there', () => {
    expect(said([held([{ test: 'src/a.test.ts', name: 'does the thing' }, { scenario: 'A1' }, { job: 'verify' }])])).toEqual([])
    expect(said([held([{ test: 'src/b.test.ts' }])])).toEqual(['RW-01: there is no src/b.test.ts'])
    expect(said([held([{ test: 'src/a.test.ts', name: 'does another thing' }])])).toEqual(['RW-01: src/a.test.ts has no test "does another thing"'])
    expect(said([held([{ scenario: 'A11' }])])).toEqual(['RW-01: no check declares a scenario A11'])
    expect(said([held([{ job: 'gone' }])])).toEqual(['RW-01: linux-package.yml has no job gone'])
  })
  it('a row held says by what, and one that is not says what is missing', () => {
    expect(said([held([])])).toEqual(['RW-01: it is said to be held, and by nothing'])
    expect(said([{ ...held([{ scenario: 'A1' }]), state: 'held in part' }])).toEqual(['RW-01: "held in part" does not say what is missing'])
    expect(said([{ ...held([]), state: 'nearly' }])).toEqual(['RW-01: "nearly" is no state'])
  })
  it('the 48 are there once each and in order', () => {
    expect(problemsWith([held([{ scenario: 'A1' }])], repository)).toContain('the rows are not RW-01 to RW-48, once each and in order')
  })
})

describe('docs/remote-checks.md', () => {
  it('names what is there', async () => {
    expect(problemsWith(readChecks(page), await thisRepository(root))).toEqual([])
  })
})
