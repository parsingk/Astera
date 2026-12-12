import { describe, expect, it } from 'vitest'
import { agentStateOf, createProgramStatusScanner, type ProgramStatusReport } from './programStatus'

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
const frame = (body: string, end = '\x07'): string => `\x1b]7501;${body}${end}`

describe('createProgramStatusScanner', () => {
  it('a report ending in BEL and one ending in ESC backslash both parse, msg decoded', () => {
    const body = `state=blocked:kind=permission:app=antigravity:msg=${b64('Approve Bash: rm x')}`
    const want = { state: 'blocked', kind: 'permission', app: 'antigravity', msg: 'Approve Bash: rm x' }
    expect(createProgramStatusScanner().push(frame(body))).toEqual([want])
    expect(createProgramStatusScanner().push(frame(body, '\x1b\\'))).toEqual([want])
  })

  it('decodes a UTF-8 title', () => {
    const r = createProgramStatusScanner().push(frame(`state=working:title=${b64('작업 중')}`))
    expect(r).toEqual([{ state: 'working', title: '작업 중' }])
  })

  it('a frame split at every byte position parses once', () => {
    for (const end of ['\x07', '\x1b\\']) {
      const text = `noise${frame(`state=done:app=antigravity:msg=${b64('ok')}`, end)}tail`
      for (let i = 0; i <= text.length; i++) {
        const s = createProgramStatusScanner()
        const out = [...s.push(text.slice(0, i)), ...s.push(text.slice(i))]
        expect(out).toEqual([{ state: 'done', app: 'antigravity', msg: 'ok' }])
      }
    }
  })

  it('a query, a bad value, an unknown state and a 5000-byte frame yield nothing and the next good frame still parses', () => {
    const s = createProgramStatusScanner()
    const bad = [
      frame('?'),
      frame('state=working:app=bad value'),
      frame('state=sleeping'),
      frame(`state=working:msg=${'A'.repeat(5000)}`),
      frame('state=blocked:kind=nonsense'),
      frame('state=working:msg=!!!notbase64'),
      frame(`state=working:title=${b64('x'.repeat(193))}`),
      frame(`state=working:msg=${b64('x'.repeat(2049))}`),
    ]
    for (const f of bad) expect(s.push(f)).toEqual([])
    expect(s.push(frame('state=idle:app=antigravity'))).toEqual([{ state: 'idle', app: 'antigravity' }])
  })

  it('an oversized partial frame is discarded and scanning resumes', () => {
    const s = createProgramStatusScanner()
    expect(s.push('\x1b]7501;state=working:msg=' + 'A'.repeat(5000))).toEqual([])
    expect(s.push('AAAA\x07' + frame('state=idle'))).toEqual([{ state: 'idle' }])
  })

  it('returns several reports from one chunk in order', () => {
    const r = createProgramStatusScanner().push(frame('state=working') + 'x' + frame('state=done'))
    expect(r.map((x) => x.state)).toEqual(['working', 'done'])
  })
})

describe('agentStateOf', () => {
  const of = (r: ProgramStatusReport) => agentStateOf(r)

  it('a child record carries id and agentStateOf ignores it', () => {
    const [r] = createProgramStatusScanner().push(frame('state=working:id=child1'))
    expect(r.id).toBe('child1')
    expect(of(r)).toBeNull()
  })

  it('maps the states as the Rulings table says', () => {
    expect(of({ state: 'working' })).toEqual({ state: 'working', prompt: null })
    for (const state of ['idle', 'done', 'error'] as const) {
      expect(of({ state })).toEqual({ state: 'waiting', prompt: null })
    }
    expect(of({ state: 'blocked', kind: 'permission' })).toEqual({ state: 'waiting', prompt: 'permission' })
    expect(of({ state: 'blocked', kind: 'question' })).toEqual({ state: 'waiting', prompt: 'question' })
    expect(of({ state: 'blocked', kind: 'auth' })).toEqual({ state: 'waiting', prompt: 'question' })
    expect(of({ state: 'blocked' })).toEqual({ state: 'waiting', prompt: 'question' })
    expect(of({ state: 'clear' })).toEqual({ state: 'unknown', prompt: null })
  })
})
