import { describe, it, expect } from 'vitest'
import type { AcpConfigOption } from './connection'
import { dialectOf, heldBack, shownCommands, shownOptions, withheldCommandIn } from './dialect'

const copilot = dialectOf('copilot')!
const MODE = 'https://agentclientprotocol.com/protocol/session-modes#'
const select = (id: string, currentValue: string, values: string[]): AcpConfigOption => ({ id, name: id, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) })
const mode = (now: string): AcpConfigOption => select('mode', MODE + now, [`${MODE}agent`, `${MODE}plan`, `${MODE}autopilot`])
const allowAll = (now: string): AcpConfigOption => select('allow_all', now, ['off', 'auto', 'on'])
const MODEL = select('model', 'a', ['a', 'b'])

describe('the Copilot dialect', () => {
  it('is Copilot\'s alone', () => {
    expect(dialectOf('opencode')).toBeUndefined()
    expect(dialectOf(null)).toBeUndefined()
  })

  it('shows neither the approvals option nor the mode that turns approvals on', () => {
    const shown = shownOptions(copilot, [mode('agent'), MODEL, allowAll('off')])
    expect(shown.map((o) => o.id)).toEqual(['mode', 'model'])
    expect(shown[0].options?.map((o) => o.value)).toEqual([`${MODE}agent`, `${MODE}plan`])
    expect(shown[1]).toEqual(MODEL)
  })

  it('puts back what would approve by itself, and nothing else', () => {
    expect(heldBack(copilot, [mode('agent'), MODEL, allowAll('off')])).toEqual([])
    expect(heldBack(copilot, [mode('plan')])).toEqual([])
    expect(heldBack(copilot, [mode('autopilot'), allowAll('on')])).toEqual([{ id: 'mode', value: `${MODE}agent` }, { id: 'allow_all', value: 'off' }])
    expect(heldBack(copilot, [allowAll('auto')])).toEqual([{ id: 'allow_all', value: 'off' }])
    // A value this build does not know may approve by itself too
    expect(heldBack(copilot, [allowAll('always')])).toEqual([{ id: 'allow_all', value: 'off' }])
  })

  it('leaves the commands that turn approvals on out of the list', () => {
    const c = (name: string): { name: string; description: string } => ({ name, description: '' })
    expect(shownCommands(copilot, [c('allow-all'), c('compact'), c('permissions'), c('autopilot')]).map((x) => x.name)).toEqual(['compact'])
  })

  it('reads such a command however it is typed, an alias the list leaves out included', () => {
    for (const text of ['/allow-all', '/allow-all on', '  /ALLOW-ALL on', '/yolo', '/permissions allow-all', '/autopilot\nfix it', '/goal fix it']) expect(withheldCommandIn(copilot, text)).toMatch(/^\/(allow-all|yolo|permissions|autopilot|goal)$/)
    for (const text of ['/compact', 'what does /allow-all do?', '/allow-all-the-things', 'allow-all', '']) expect(withheldCommandIn(copilot, text)).toBeNull()
    expect(withheldCommandIn(undefined, '/allow-all')).toBeNull()
  })

  it('reads a command that exited with a code other than 0 as failed', () => {
    const done = (exitCode: number): Record<string, unknown> & { sessionUpdate: string } => ({
      sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed',
      rawOutput: { content: `boom\n<shellId: 0 completed with exit code ${exitCode}>`, contents: [{ type: 'shell_exit', shellId: '0', exitCode, cwd: 'x', outputPreview: 'boom\n' }] }
    })
    expect(copilot.update!(done(3)).status).toBe('failed')
    expect(copilot.update!(done(0))).toEqual(done(0))
    const other = { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: { content: 'No files matched' } }
    expect(copilot.update!(other)).toEqual(other)
  })
})
