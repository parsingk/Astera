// Exporting a structure (schema export and import design, "Export"): a job its view holds, on a connection of its own
// discarded after, the file kept for the view and handed over in pieces that fit an answer; refused over 10 MiB, stopped
// at 120 seconds.
import { describe, it, expect } from 'vitest'
import { serverRig, VIEW, PROFILE } from './serverRig'

const { createExports, EXPORT_MAX_BYTES, EXPORT_MAX_MS } = await import('../lib/exports.mjs')

const ALL = { views: true, routines: true, triggers: true }
/** A MySQL that has one table, `create` its statement. */
const oneTable = (create: string | 'hang') => (sql: string) => {
  if (sql.includes('information_schema.TABLES')) return { columns: ['TABLE_NAME'], rows: [['t']] }
  if (sql.startsWith('SHOW CREATE TABLE')) return create === 'hang' ? ('hang' as const) : { columns: ['Table', 'Create Table'], rows: [['t', create]] }
  return { columns: [], rows: [] }
}
const start = (rig: ReturnType<typeof serverRig>, scope: Record<string, unknown> = { database: 'shop' }) => rig.ask({ v: 1, type: 'export.start', view: VIEW, profile: PROFILE, scope, include: ALL })
const endOf = (rig: ReturnType<typeof serverRig>, jobId: string) => rig.posted.find((m) => m.type === 'job.end' && m.jobId === jobId)
/** Lets the job's reads (each a few turns) run until its end is posted. */
async function ended(rig: ReturnType<typeof serverRig>, jobId: string) {
  for (let i = 0; i < 20 && endOf(rig, jobId) === undefined; i++) await rig.settle()
}

describe('the export job', () => {
  it('exports as a job and hands the file over in pieces that fit an answer', async () => {
    const rig = serverRig({ script: oneTable(`CREATE TABLE \`t\` (\n  \`note\` varchar(9) DEFAULT '${'가'.repeat(60_000)}'\n) ENGINE=InnoDB`) })
    const a = await start(rig)
    expect(a.ok, JSON.stringify(a)).toBe(true)
    await ended(rig, a.jobId)
    const end = endOf(rig, a.jobId)
    expect(end).toMatchObject({ counts: { tables: 1, views: 0, routines: 0, triggers: 0 }, leftOut: [], references: [] })
    let text = ''
    for (let offset = 0; ; ) {
      const p = await rig.ask({ v: 1, type: 'export.piece', exportId: end?.exportId, offset })
      expect(p.ok, JSON.stringify(p).slice(0, 200)).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThan(60_000)
      text += p.text
      offset += p.text.length
      if (offset >= p.total) break
    }
    expect(Buffer.byteLength(text)).toBe(end?.bytes)
    expect(text).toContain("'가가가")
    expect(text).toMatch(/^-- Astera Database Explorer: structure of database shop on MySQL 8\.4\.3/)
    expect(rig.calls().filter((c) => c.what === 'run')[0].sql).toBe('USE `shop`')
    expect(rig.calls().at(-1)).toEqual({ what: 'close' })
  })

  it('refuses a file over 10 MiB, and stops at 120 seconds', async () => {
    expect(EXPORT_MAX_BYTES).toBe(10 * 1024 * 1024)
    expect(EXPORT_MAX_MS).toBe(120_000)
    const big = serverRig({ script: oneTable(`CREATE TABLE \`t\` (c varchar(1) DEFAULT '${'x'.repeat(EXPORT_MAX_BYTES)}')`) })
    const a = await start(big)
    await ended(big, a.jobId)
    expect(endOf(big, a.jobId)).toMatchObject({ failure: 'too-large' })

    const slow = serverRig({ script: oneTable('hang') })
    const b = await start(slow)
    await slow.settle()
    for (let t = 0; t < 125_000; t += 10_000) {
      await slow.advance(10_000)
      await slow.ask({ v: 1, type: 'renew', view: VIEW, jobIds: [b.jobId] })
    }
    expect(endOf(slow, b.jobId)).toMatchObject({ failure: 'timeout' })
    expect(slow.calls().at(-1)).toEqual({ what: 'close' })
  })

  it('is cancelled when its view stops renewing it, and its connection is discarded', async () => {
    const rig = serverRig({ script: oneTable('hang') })
    const a = await start(rig)
    await rig.settle()
    await rig.advance(31_000)
    expect(endOf(rig, a.jobId)).toEqual({ v: 1, type: 'job.end', jobId: a.jobId, failure: 'cancelled', detail: 'lease' })
    expect(rig.calls().map((c) => c.what)).toEqual(expect.arrayContaining(['cancel', 'close']))
  })

  it('reads the scope and what to include, and lets a production profile export', async () => {
    const rig = serverRig({ script: oneTable('CREATE TABLE `t` (id int)') })
    expect(await start(rig, {})).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await start(rig, { database: 'shop', tables: 'all' })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await rig.ask({ v: 1, type: 'export.start', view: VIEW, profile: PROFILE, scope: { database: 'shop' }, include: { views: 'yes' } })).toMatchObject({ ok: false, problem: 'bad-input' })
    const prod = await rig.ask({ v: 1, type: 'export.start', view: VIEW, profile: { ...PROFILE, production: true }, scope: { database: 'shop', tables: ['t'] }, include: ALL })
    expect(prod.ok).toBe(true)
    expect(await rig.ask({ v: 1, type: 'export.piece', exportId: 'nope', offset: 0 })).toMatchObject({ ok: false, problem: 'no-result' })
  })
})

describe('the exports kept', () => {
  it('keeps one export per view and three in all, the oldest dropped first', () => {
    let n = 0
    const kept = createExports({ newId: () => `e${++n}` })
    const a = kept.keep('viewA', 'one')
    const b = kept.keep('viewA', 'two')
    expect(kept.piece(a, 0)).toBeNull()
    expect(kept.piece(b, 0)).toEqual({ text: 'two', total: 3 })
    const c = kept.keep('viewB', 'three')
    const d = kept.keep('viewC', 'four')
    const e = kept.keep('viewD', 'five')
    expect(kept.piece(b, 0)).toBeNull()
    expect([c, d, e].map((id) => kept.piece(id, 0)?.text)).toEqual(['three', 'four', 'five'])
    kept.drop('viewC')
    expect(kept.piece(d, 0)).toBeNull()
  })
})
