import { describe, it, expect, vi } from 'vitest'
import { AgentSendError, agentScheduleTap, hostAgentDriver, isAgentSessionId, ptyWriteOrThrow } from './agentSend'
import type { ScheduleConfig } from '../core/types'

const AGT = 'agt_0123456789ab'
const ACP = 'acp_0123456789ab'

const driverAnswering = (answer: { status: number; body: unknown } | Error) => {
  const calls: { cmd: string; args: { id: string; text: string; by: string } }[] = []
  const driver = hostAgentDriver(async (cmd, args) => {
    calls.push({ cmd, args })
    if (answer instanceof Error) throw answer
    return answer
  })
  return { driver, calls }
}

const codeOf = async (p: Promise<void>): Promise<string> => {
  try {
    await p
  } catch (e) {
    return e instanceof AgentSendError ? e.code : `not an AgentSendError: ${String(e)}`
  }
  return 'resolved'
}

describe('hostAgentDriver', () => {
  it('resolves on 200', async () => {
    const { driver, calls } = driverAnswering({ status: 200, body: { ok: true } })
    await expect(driver.deliver(AGT, 'go', undefined)).resolves.toBeUndefined()
    expect(calls).toEqual([{ cmd: 'agent-send', args: { id: AGT, text: 'go', by: 'schedule' } }])
  })

  it('sends by slack for a person, by schedule otherwise', async () => {
    const { driver, calls } = driverAnswering({ status: 200, body: { ok: true } })
    await driver.deliver(ACP, 'hi', { person: true })
    await driver.deliver(ACP, 'hi')
    expect(calls.map((c) => c.args.by)).toEqual(['slack', 'schedule'])
  })

  it('404 rejects NOT_FOUND', async () => {
    const { driver } = driverAnswering({ status: 404, body: { code: 'NOT_FOUND', error: 'unknown session' } })
    expect(await codeOf(driver.deliver(AGT, 'x'))).toBe('NOT_FOUND')
  })

  it('409 carries SESSION_ENDED and AGENT_BUSY through, with the reason in the message', async () => {
    const ended = driverAnswering({ status: 409, body: { code: 'SESSION_ENDED', error: 'ended' } })
    expect(await codeOf(ended.driver.deliver(AGT, 'x'))).toBe('SESSION_ENDED')
    const busy = driverAnswering({ status: 409, body: { code: 'AGENT_BUSY', error: 'not free', details: { reason: 'prompt' } } })
    const err = await busy.driver.deliver(AGT, 'x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AgentSendError)
    expect((err as AgentSendError).code).toBe('AGENT_BUSY')
    expect((err as AgentSendError).message).toContain('prompt')
  })

  it('400 EMPTY_TEXT keeps its code', async () => {
    const { driver } = driverAnswering({ status: 400, body: { code: 'EMPTY_TEXT', error: 'no text' } })
    expect(await codeOf(driver.deliver(AGT, 'x'))).toBe('EMPTY_TEXT')
  })

  it('any other answer, and a thrown call, reject HOST', async () => {
    expect(await codeOf(driverAnswering({ status: 403, body: { error: 'no' } }).driver.deliver(AGT, 'x'))).toBe('HOST')
    expect(await codeOf(driverAnswering({ status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'down' } }).driver.deliver(AGT, 'x'))).toBe('HOST')
    expect(await codeOf(driverAnswering({ status: 200, body: 'garbled' }).driver.deliver(AGT, 'x'))).toBe('HOST')
    expect(await codeOf(driverAnswering(new Error('socket')).driver.deliver(AGT, 'x'))).toBe('HOST')
  })
})

describe('isAgentSessionId', () => {
  it('takes agt_ and acp_ ids only', () => {
    expect(isAgentSessionId(AGT)).toBe(true)
    expect(isAgentSessionId(ACP)).toBe(true)
    expect(isAgentSessionId('sess_1')).toBe(false)
    expect(isAgentSessionId('agt_x')).toBe(false)
  })
})

describe('ptyWriteOrThrow', () => {
  it('writes to a running session', () => {
    const write = vi.fn()
    ptyWriteOrThrow({ isRunning: () => true, write })('s1', 'hi', { person: true })
    expect(write).toHaveBeenCalledWith('s1', 'hi', { person: true })
  })

  it('throws NOT_FOUND for an id that is not running, and writes nothing', () => {
    const write = vi.fn()
    const w = ptyWriteOrThrow({ isRunning: () => false, write })
    expect(() => w('gone', 'hi')).toThrow(AgentSendError)
    try {
      w('gone', 'hi')
    } catch (e) {
      expect((e as AgentSendError).code).toBe('NOT_FOUND')
    }
    expect(write).not.toHaveBeenCalled()
  })
})

describe('agentScheduleTap', () => {
  const cfg: ScheduleConfig = { rule: { kind: 'interval', minutes: 5 }, command: 'go' }
  const rig = (saved: ScheduleConfig | null) => {
    const live = new Set<string>()
    const calls: string[] = []
    const scheduler = {
      handleBusy: (id: string, busy: boolean) => void calls.push(`busy ${id} ${busy}`),
      handleExit: (e: { sessionId: string }) => {
        live.delete(e.sessionId)
        calls.push(`exit ${e.sessionId}`)
      },
      registerAgent: (id: string, _c: ScheduleConfig, kind: string) => {
        live.add(id)
        calls.push(`register ${id} ${kind}`)
      },
      stateOf: (id: string) => (live.has(id) ? ({ sessionId: id, state: 'active' } as never) : null)
    }
    const tap = agentScheduleTap({ scheduler, savedConfig: () => saved })
    return { tap, calls, live }
  }
  const push = (state: string, o: { prompt?: string | null; alive?: boolean } = {}) => ({
    id: AGT,
    state,
    prompt: o.prompt ?? null,
    alive: o.alive ?? true
  })

  it('idle push clears busy', () => {
    const r = rig(null)
    r.live.add(AGT)
    r.tap(push('waiting'), 'terminal')
    expect(r.calls).toEqual([`busy ${AGT} false`])
  })

  it('a working push, a prompt and an unknown state read busy', () => {
    const r = rig(null)
    r.live.add(AGT)
    r.tap(push('working'), 'terminal')
    r.tap(push('waiting', { prompt: 'permission' }), 'terminal')
    r.tap(push('unknown'), 'terminal')
    expect(r.calls).toEqual([`busy ${AGT} true`, `busy ${AGT} true`, `busy ${AGT} true`])
  })

  it('alive:false ends the entry', () => {
    const r = rig(cfg)
    r.live.add(AGT)
    r.tap(push('unknown', { alive: false }), 'terminal')
    expect(r.calls).toEqual([`exit ${AGT}`])
  })

  it('an alive push re-arms a saved schedule once', () => {
    const r = rig(cfg)
    r.tap(push('waiting'), 'terminal')
    r.tap(push('waiting'), 'terminal')
    expect(r.calls.filter((c) => c.startsWith('register'))).toEqual([`register ${AGT} terminal`])
    expect(r.calls[r.calls.length - 1]).toBe(`busy ${AGT} false`)
  })

  it('an alive push without a saved schedule registers nothing', () => {
    const r = rig(null)
    r.tap(push('waiting'), 'terminal')
    expect(r.calls.some((c) => c.startsWith('register'))).toBe(false)
  })
})
