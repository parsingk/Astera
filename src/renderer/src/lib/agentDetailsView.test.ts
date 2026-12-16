// The 자세히 dialog's decisions (custom agents design 4.2): the rows a registration's variables show, and what a save of
// them writes. A secret's value goes only into the secret writes, never into the registration; a change of what a
// confirmation covers (canonicalOf) asks again, a new secret value alone does not.
import { describe, it, expect } from 'vitest'
import { detailsChange, detailsProblemText, envRowsOf, renamedRow, secretToggled, type EnvRow } from './agentDetailsView'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'

const R: ExternalReviewer = {
  id: 'ext_0000beef',
  name: 'My Agent',
  command: 'D:\\tools\\myagent.exe',
  args: ['--acp'],
  env: [
    { name: 'MY_API_KEY', secret: true },
    { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }
  ]
}
const plain = (name: string, value = 'v'): EnvRow => ({ name, secret: false, value, stored: false })

describe('envRowsOf', () => {
  it('shows a plain value as it is and a secret empty, marked stored when the store holds it', () => {
    expect(envRowsOf(R, ['MY_API_KEY'])).toEqual([
      { name: 'MY_API_KEY', secret: true, value: '', stored: true },
      { name: 'MY_REGION', secret: false, value: 'ap-northeast-2', stored: false }
    ])
    expect(envRowsOf(R, [])[0].stored).toBe(false)
    expect(envRowsOf({ ...R, env: undefined }, [])).toEqual([])
  })
})

describe('detailsChange', () => {
  it('asks again only when the command, args or variables change', () => {
    expect(detailsChange(R, envRowsOf(R, ['MY_API_KEY']).map((x) => (x.secret ? { ...x, value: 'new-secret-1' } : x)))).toMatchObject({
      ok: true,
      needsConfirm: false,
      secrets: [{ id: R.id, name: 'MY_API_KEY', value: 'new-secret-1' }]
    })
    expect(detailsChange(R, [...envRowsOf(R, ['MY_API_KEY']), { name: 'NODE_OPTIONS', secret: false, value: '--x', stored: false }])).toMatchObject({ ok: true, needsConfirm: true })
    expect(detailsChange(R, [{ name: 'NEW', secret: true, value: '', stored: false }])).toEqual({ ok: false, index: 0, problem: 'secret-empty' })
  })

  it('does not ask again for rows only reordered, nor for a stored secret left empty', () => {
    const rows = envRowsOf(R, ['MY_API_KEY'])
    expect(detailsChange(R, [rows[1], rows[0]])).toMatchObject({ ok: true, needsConfirm: false, secrets: [] })
    expect(detailsChange(R, rows)).toEqual({ ok: true, next: { ...R, env: R.env }, secrets: [], needsConfirm: false })
  })

  it('asks again for a plain value changed, a row made secret and every row removed', () => {
    const rows = envRowsOf(R, ['MY_API_KEY'])
    expect(detailsChange(R, [rows[0], { ...rows[1], value: 'us-east-1' }])).toMatchObject({ ok: true, needsConfirm: true })
    expect(detailsChange(R, [rows[0], { ...rows[1], secret: true, value: 'k', stored: false }])).toMatchObject({ ok: true, needsConfirm: true })
    const none = detailsChange(R, [])
    expect(none).toMatchObject({ ok: true, needsConfirm: true, secrets: [] })
    // No variables left: the edit says so (env: []), so withReviewerEdited does not keep the old ones
    expect(none.ok && none.next.env).toEqual([])
  })

  it('keeps every other field of the registration, and the next registration never holds a secret value', () => {
    const r: ExternalReviewer = { ...R, preset: 'opencode', source: 'detected', hidden: true }
    const out = detailsChange(r, [{ name: 'MY_API_KEY', secret: true, value: 'hunter2-secret', stored: true }, plain('MODE', 'fast')])
    if (!out.ok) throw new Error('unexpected')
    expect(out.next).toEqual({ ...r, env: [{ name: 'MY_API_KEY', secret: true }, { name: 'MODE', secret: false, value: 'fast' }] })
    expect(JSON.stringify(out.next)).not.toContain('hunter2-secret')
    expect(out.secrets).toEqual([{ id: r.id, name: 'MY_API_KEY', value: 'hunter2-secret' }])
  })

  it('takes the spaces around a name off, and keeps a plain value as typed', () => {
    const out = detailsChange(R, [plain('  MODE ', ' fast ')])
    expect(out.ok && out.next.env).toEqual([{ name: 'MODE', secret: false, value: ' fast ' }])
  })

  it.each([
    ['a name the rules refuse', [plain('1BAD')], 0, 'name'],
    ['a name Astera sets', [plain('OK'), plain('ASTERA_HOST_X')], 1, 'reserved'],
    ['a name twice, ignoring case', [plain('Mode'), plain('MODE')], 1, 'duplicate'],
    ['a two-line plain value', [plain('MODE', 'a\nb')], 0, 'value'],
    ['a 4,097-character plain value', [plain('MODE', 'x'.repeat(4097))], 0, 'value'],
    ['a 21st variable', Array.from({ length: 21 }, (_, i) => plain(`V${i}`)), 20, 'too-many'],
    ['a new secret with no value', [{ name: 'K', secret: true, value: '', stored: false }], 0, 'secret-empty'],
    ['a secret with a NUL', [{ name: 'K', secret: true, value: 'a\u0000b', stored: false }], 0, 'secret-invalid'],
    // Review Focus 4: 2,731 Korean syllables are 8,193 bytes
    ['a secret over 8 KiB', [{ name: 'K', secret: true, value: '가'.repeat(2731), stored: true }], 0, 'secret-too-long']
  ] as const)('refuses %s with the row it is in', (_what, rows, index, problem) => {
    expect(detailsChange(R, rows as readonly EnvRow[])).toEqual({ ok: false, index, problem })
  })

  it('accepts a secret of 2,730 Korean syllables (8,190 bytes)', () => {
    expect(detailsChange(R, [{ name: 'K', secret: true, value: '가'.repeat(2730), stored: false }])).toMatchObject({ ok: true })
  })

  it('names the first row with a problem, whichever kind it is', () => {
    expect(detailsChange(R, [{ name: 'K', secret: true, value: '', stored: false }, plain('1BAD')])).toEqual({ ok: false, index: 0, problem: 'secret-empty' })
    expect(detailsChange(R, [plain('1BAD'), { name: 'K', secret: true, value: '', stored: false }])).toEqual({ ok: false, index: 0, problem: 'name' })
  })
})

describe('the dialog’s row edits', () => {
  it('a renamed secret row is stored only when the store holds its new name', () => {
    const row: EnvRow = { name: 'MY_API_KEY', secret: true, value: '', stored: true }
    expect(renamedRow(row, 'OTHER_KEY', ['MY_API_KEY'])).toEqual({ name: 'OTHER_KEY', secret: true, value: '', stored: false })
    expect(renamedRow({ ...row, stored: false }, ' MY_API_KEY', ['MY_API_KEY'])).toEqual({ name: ' MY_API_KEY', secret: true, value: '', stored: true })
    expect(renamedRow(plain('A'), 'MY_API_KEY', ['MY_API_KEY']).stored).toBe(false)
  })

  it('turning secret off empties the value, so a typed secret never becomes a plain value', () => {
    expect(secretToggled({ name: 'MY_API_KEY', secret: true, value: 'typed-secret', stored: true }, false, ['MY_API_KEY'])).toEqual({
      name: 'MY_API_KEY',
      secret: false,
      value: '',
      stored: false
    })
  })

  // A person types the value, then ticks 비밀: what they typed is the secret, not a field to type again (mac check, 1.5.9+)
  it('turning secret on keeps the value typed, now hidden', () => {
    expect(secretToggled(plain('MY_API_KEY', 'shown'), true, ['MY_API_KEY'])).toEqual({ name: 'MY_API_KEY', secret: true, value: 'shown', stored: true })
    expect(secretToggled(plain('NEW', 'shown'), true, ['MY_API_KEY'])).toEqual({ name: 'NEW', secret: true, value: 'shown', stored: false })
    expect(secretToggled(plain('NEW', ''), true, [])).toEqual({ name: 'NEW', secret: true, value: '', stored: false })
  })

  it('a value typed and then made secret is saved as a secret write, never as a plain value', () => {
    const rows: EnvRow[] = [secretToggled(plain('NEW_KEY', 'typed-first'), true, [])]
    const change = detailsChange({ ...R, env: [] }, rows)
    expect(change.ok).toBe(true)
    if (!change.ok) return
    expect(change.next.env).toEqual([{ name: 'NEW_KEY', secret: true }])
    expect(change.secrets).toEqual([{ id: R.id, name: 'NEW_KEY', value: 'typed-first' }])
  })
})

describe('detailsProblemText', () => {
  const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key} ${JSON.stringify(p)}` : key)
  it.each([
    ['name', 'agents.details.problem.name'],
    ['reserved', 'agents.details.problem.reserved'],
    ['duplicate', 'agents.details.problem.duplicate'],
    ['too-many', 'agents.details.problem.tooMany {"max":20}'],
    ['value', 'agents.details.problem.value {"max":4096}'],
    ['secret-empty', 'agents.details.problem.secretEmpty'],
    ['secret-too-long', 'agents.details.problem.secretTooLong'],
    ['secret-invalid', 'agents.details.problem.secretInvalid']
  ] as const)('words %s', (problem, text) => {
    expect(detailsProblemText(problem, t as never)).toBe(text)
  })
})
