import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendFileSync, copyFileSync, promises as fs, renameSync, truncateSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LINE_SHOWN_MAX, readLogPage } from './logPages'
import { createHider } from './hider'

let dir: string
let file: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-pages-'))
  file = path.join(dir, 'host.log')
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const line = (n: number): string => `2026-12-26T05:00:00.${String(n).padStart(3, '0')}Z line ${n}`
const lines = (from: number, to: number): string => Array.from({ length: to - from }, (_, i) => `${line(from + i)}\n`).join('')
const read = async (ask: Parameters<typeof readLogPage>[1] = {}, values: string[] = []) => {
  const p = await readLogPage(file, ask, createHider(values))
  if (p === null) throw new Error('no page')
  return p
}
/** Every page from the last back to the first, joined in their order. */
const walkBack = async (max: number): Promise<string> => {
  let p = await read({ max })
  let text = p.text + (p.tail ?? '')
  for (let i = 0; !p.atStart && i < 10_000; i++) {
    p = await read({ before: p.start, max })
    text = p.text + text
  }
  return text
}

describe('readLogPage (remote logs and diagnosis design §5.3)', () => {
  it('gives the last lines, whole, and says what is before and after them', async () => {
    writeFileSync(file, lines(0, 100))
    const p = await read({ max: 200 })
    // 33 bytes a line: six of them, and the two bytes of the seventh are left to the page before
    expect(p.text).toBe(lines(94, 100))
    expect(p).toMatchObject({ atStart: false, atEnd: true })
    expect(p.reset).toBeUndefined()
  })
  it('a log that fits is one page, and an empty one is an empty page', async () => {
    writeFileSync(file, lines(0, 3))
    expect(await read()).toMatchObject({ text: lines(0, 3), atStart: true, atEnd: true })
    writeFileSync(file, '')
    expect(await read()).toMatchObject({ text: '', atStart: true, atEnd: true })
  })
  it('no file is null', async () => {
    expect(await readLogPage(file, {}, createHider([]))).toBeNull()
  })
  it('before walks back through the older part to the first line, and every line comes once', async () => {
    writeFileSync(`${file}.1`, lines(0, 60))
    writeFileSync(file, lines(60, 110))
    for (const max of [64, 150, 1000, 100_000]) expect(await walkBack(max)).toBe(lines(0, 110))
  })
  it('after gives only what came since, in pages when it is much', async () => {
    writeFileSync(file, lines(0, 5))
    const p = await read()
    expect(await read({ after: p.end })).toMatchObject({ text: '', atEnd: true, end: p.end })
    appendFileSync(file, lines(5, 40))
    let got = ''
    let at = p.end
    for (let i = 0; i < 100; i++) {
      const more = await read({ after: at, max: 100 })
      got += more.text
      at = more.end
      if (more.atEnd) break
    }
    expect(got).toBe(lines(5, 40))
  })
  it('after a rotation, after gives the rest of the old file and then the new one', async () => {
    writeFileSync(file, lines(0, 5))
    const p = await read()
    appendFileSync(file, lines(5, 8))
    renameSync(file, `${file}.1`)
    writeFileSync(file, lines(8, 10))
    const next = await read({ after: p.end })
    expect(next.text).toBe(lines(5, 10))
    expect(next.reset).toBeUndefined()
  })
  // Final review, minor 3
  const rotatedBetween = (next: string): Promise<Awaited<ReturnType<typeof readLogPage>>> => {
    let turned = false
    return readLogPage(file, {}, createHider([]), async () => {
      if (turned) return
      turned = true
      renameSync(file, `${file}.1`)
      writeFileSync(file, next)
    })
  }
  it('the first rotation, between the opening of the two parts, loses nothing', async () => {
    writeFileSync(file, lines(5, 8))
    expect((await rotatedBetween(lines(8, 10)))?.text).toBe(lines(5, 10))
  })
  // Windows does not rename over a file somebody reads, so a log cannot rotate there meanwhile
  it.runIf(process.platform !== 'win32')('nor does a later one', async () => {
    writeFileSync(`${file}.1`, lines(0, 5))
    writeFileSync(file, lines(5, 8))
    expect((await rotatedBetween(lines(8, 10)))?.text).toBe(lines(5, 10))
  })
  // Final review, minor 4: the Host's own stderr is copied to its older part and then cut (host/logBounds.ts)
  it('after a log was copied away and cut, after goes on from the copy', async () => {
    writeFileSync(file, lines(0, 5))
    const p = await read()
    appendFileSync(file, lines(5, 7))
    copyFileSync(file, `${file}.1`)
    truncateSync(file, 0)
    appendFileSync(file, lines(7, 9))
    const next = await read({ after: p.end })
    expect(next.text).toBe(lines(5, 9))
    expect(next.reset).toBeUndefined()
  })
  it('a cursor whose file is gone, or was cut to nothing, starts again and says so', async () => {
    writeFileSync(file, lines(0, 5))
    const p = await read()
    truncateSync(file, 0)
    appendFileSync(file, lines(5, 7))
    expect(await read({ after: p.end })).toMatchObject({ text: lines(5, 7), reset: true })
    // Grown past the old cursor again: still not the file it was
    appendFileSync(file, lines(7, 50))
    expect((await read({ after: p.end })).reset).toBe(true)
    expect((await read({ before: p.start === p.end ? 'x' : p.end })).reset).toBe(true)
  })
  it('a cursor that is not one starts again', async () => {
    writeFileSync(file, lines(0, 5))
    for (const bad of ['', 'x', '1:-5', '1:1e9', '../x:0', `${'9'.repeat(400)}:0`]) expect((await read({ after: bad })).reset, bad).toBe(true)
  })
  it('a line being written comes as tail, and whole once it ends', async () => {
    writeFileSync(file, `${lines(0, 2)}half a li`)
    const p = await read()
    expect(p).toMatchObject({ text: lines(0, 2), tail: 'half a li' })
    expect(await read({ after: p.end })).toMatchObject({ text: '', tail: 'half a li' })
    appendFileSync(file, 'ne\nnext\n')
    const done = await read({ after: p.end })
    expect(done.text).toBe('half a line\nnext\n')
    expect(done.tail).toBeUndefined()
  })
  it('a line longer than a page comes in one page, cut for the eye after its secrets are out', async () => {
    const long = `${'가'.repeat(30_000)} Tr0ub4dor ${'b'.repeat(30_000)}`
    writeFileSync(file, `${lines(0, 3)}${long}\n${lines(3, 5)}`)
    const text = await walkBack(500)
    const shown = text.split('\n')
    expect(shown).toHaveLength(7)
    expect(shown[3].startsWith('가가가')).toBe(true)
    expect(shown[3]).toMatch(/ … \[\d+ more characters\]$/)
    expect(shown[3].length).toBeLessThan(LINE_SHOWN_MAX + 60)
    // The secret stands exactly where the eye's cut falls
    writeFileSync(file, `${'a'.repeat(LINE_SHOWN_MAX - 4)}Tr0ub4dor${'b'.repeat(100)}\n`)
    expect((await read({ max: 100 }, ['Tr0ub4dor'])).text).not.toMatch(/Tr0u/)
  })
  it('bytes that are not UTF-8 do not move the cursors', async () => {
    writeFileSync(file, Buffer.concat([Buffer.from('a\n'), Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from('b\r\nc\n')]))
    const p = await read()
    expect(p.text).toBe('a\n\ufffd\ufffd\nb\nc\n')
    appendFileSync(file, 'd\n')
    expect((await read({ after: p.end })).text).toBe('d\n')
  })
  it('a key cut in two by the edge of a page is hidden on both sides', async () => {
    const at = '2026-12-26T05:03:21.000Z gateway: vault: '
    const key = ['-----BEGIN PRIVATE KEY-----', ...Array.from({ length: 30 }, (_, i) => `MIIE${String(i).padStart(2, '0')}${'Qa9+'.repeat(14)}`), '-----END PRIVATE KEY-----']
    writeFileSync(file, `${lines(0, 5)}${key.map((k) => `${at}${k}\n`).join('')}${lines(5, 10)}`)
    for (const max of [120, 700, 1500]) {
      const text = await walkBack(max)
      expect(text).not.toMatch(/MIIE|Qa9\+/)
      expect(text.endsWith(lines(5, 10))).toBe(true)
    }
    // And by two looks of a window that follows
    writeFileSync(file, `${lines(0, 2)}${key.slice(0, 10).map((k) => `${at}${k}\n`).join('')}`)
    const p = await read()
    appendFileSync(file, `${key.slice(10).map((k) => `${at}${k}\n`).join('')}done\n`)
    const next = await read({ after: p.end })
    expect(next.text).not.toMatch(/MIIE|Qa9\+/)
    expect(next.text.endsWith('done\n')).toBe(true)
  })
  it('asks for no more than a page may hold', async () => {
    writeFileSync(file, lines(0, 40_000))
    expect((await read({ max: 1e9 })).text.length).toBeLessThanOrEqual(1024 * 1024)
    expect((await read({ max: 0 })).text.length).toBeGreaterThan(0)
    expect((await read()).text.length).toBeLessThanOrEqual(256 * 1024)
  })
})
