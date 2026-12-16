import { describe, it, expect, vi } from 'vitest'
import { AgentSendError, acpSessionStateOf, agentScheduleTap, createAcpScheduleFeed, registerAgentSchedule, hostAgentDriver, isAgentSessionId, ptyWriteOrThrow } from './agentSend'
import type { ScheduleConfig } from '../core/types'
import { SchedulerCoordinator } from './scheduler'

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

  it('details.typed marks the error: the text is already in the agent\'s input', async () => {
    const busy = driverAnswering({ status: 409, body: { code: 'AGENT_BUSY', error: 'x', details: { reason: 'prompt', typed: true } } })
    const err = (await busy.driver.deliver(AGT, 'x').catch((e: unknown) => e)) as AgentSendError
    expect(err.typed).toBe(true)
    const ended = driverAnswering({ status: 409, body: { code: 'SESSION_ENDED', error: 'x', details: { typed: true } } })
    expect(((await ended.driver.deliver(AGT, 'x').catch((e: unknown) => e)) as AgentSendError).typed).toBe(true)
    const plain = driverAnswering({ status: 409, body: { code: 'AGENT_BUSY', error: 'x', details: { reason: 'working' } } })
    expect(((await plain.driver.deliver(AGT, 'x').catch((e: unknown) => e)) as AgentSendError).typed).toBeUndefined()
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

describe('registerAgentSchedule', () => {
  const cmd = { rule: { kind: 'interval', minutes: 5 }, command: 'go' }
  const rig = (last: { state: string; prompt: string | null; alive: boolean } | null) => {
    const calls: string[] = []
    const scheduler = {
      registerAgent: (id: string, _c: ScheduleConfig, kind: string) => void calls.push(`register ${id} ${kind}`),
      handleBusy: (id: string, busy: boolean) => void calls.push(`busy ${id} ${busy}`)
    }
    const run = (id: string, schedule: unknown, kind: unknown) => registerAgentSchedule({ scheduler, lastState: () => last }, id, schedule, kind)
    return { calls, run }
  }

  it('a known waiting state with no prompt starts the entry free', () => {
    const r = rig({ state: 'waiting', prompt: null, alive: true })
    expect(r.run(AGT, cmd, 'terminal')).toBe(true)
    expect(r.calls).toEqual([`register ${AGT} terminal`, `busy ${AGT} false`])
  })

  it('no known state leaves it busy (registerAgent starts busy)', () => {
    const r = rig(null)
    expect(r.run(AGT, cmd, 'terminal')).toBe(true)
    expect(r.calls).toEqual([`register ${AGT} terminal`])
  })

  it('a prompt or working state reads busy', () => {
    const r = rig({ state: 'waiting', prompt: 'permission', alive: true })
    r.run(AGT, cmd, 'terminal')
    expect(r.calls).toEqual([`register ${AGT} terminal`, `busy ${AGT} true`])
  })

  it('answers false for an invalid config, a bad kind, or an id of the other kind, and registers nothing', () => {
    const r = rig(null)
    expect(r.run(AGT, { rule: { kind: 'interval', minutes: 5 }, command: '  ' }, 'terminal')).toBe(false)
    expect(r.run(AGT, cmd, 'other')).toBe(false)
    expect(r.run(ACP, cmd, 'terminal')).toBe(false)
    expect(r.run(AGT, cmd, 'chat')).toBe(false)
    expect(r.calls).toEqual([])
  })
})

describe('the ACP session feed', () => {
  const OLD = 'acp_0ddba11ba11d'
  const cfg: ScheduleConfig = { rule: { kind: 'interval', minutes: 5 }, command: 'go' }
  const msg = (o: Record<string, unknown> = {}) => ({
    t: 'acp-session-state',
    id: ACP,
    status: 'idle',
    prompt: null,
    title: 'T',
    name: 'OpenCode',
    cwd: 'D:/p',
    slack: false,
    ...o
  })
  const rig = (saved: Record<string, ScheduleConfig> = {}, live: string[] = []) => {
    const calls: string[] = []
    const entries = new Set(live)
    const store = { ...saved }
    const scheduler = {
      handleBusy: (id: string, busy: boolean) => void calls.push(`busy ${id} ${busy}`),
      handleExit: (e: { sessionId: string }) => {
        entries.delete(e.sessionId)
        calls.push(`exit ${e.sessionId}`)
      },
      registerAgent: (id: string, _c: ScheduleConfig, kind: string) => {
        entries.add(id)
        calls.push(`register ${id} ${kind}`)
      },
      stateOf: (id: string) => (entries.has(id) ? ({ sessionId: id, state: 'active' } as never) : null),
      rekey: (a: string, b: string) => {
        entries.delete(a)
        entries.add(b)
        calls.push(`rekey ${a} ${b}`)
      },
      relearn: (id: string, key: string) => {
        // what the real one does for an entry keyed by its old id: delete that key, save the new one
        const old = [...Object.keys(store)].find((k) => k !== key && !entries.has(k))
        if (old !== undefined) {
          store[key] = store[old]
          delete store[old]
        }
        calls.push(`relearn ${id} ${key}`)
      }
    }
    const feed = createAcpScheduleFeed({
      scheduler,
      savedConfig: (id) => store[id] ?? null,
      saveConfig: (id, c) => {
        store[id] = c
        calls.push(`set ${id}`)
      },
      deleteConfig: (id) => {
        delete store[id]
        calls.push(`delete ${id}`)
      }
    })
    return { feed, calls, store }
  }

  it('narrows the wire message and refuses anything else', () => {
    expect(acpSessionStateOf(msg())).toMatchObject({ id: ACP, status: 'idle' })
    expect(acpSessionStateOf(msg({ id: AGT }))).toBeNull()
    expect(acpSessionStateOf(msg({ status: 'busy' }))).toBeNull()
    expect(acpSessionStateOf({ t: 'other' })).toBeNull()
  })

  it('restartOf moves the schedule: the entry is rekeyed and the saved config moves to the new id', () => {
    const r = rig({ [OLD]: cfg }, [OLD])
    r.feed.pushed(msg({ restartOf: OLD }))
    expect(r.calls.slice(0, 2)).toEqual([`rekey ${OLD} ${ACP}`, `relearn ${ACP} ${ACP}`])
    expect(r.store).toEqual({ [ACP]: cfg })
    expect(r.calls.filter((c) => c.startsWith('register'))).toEqual([])
    expect(r.calls.at(-1)).toBe(`busy ${ACP} false`)
  })

  it('restartOf follows a saved schedule whose entry already ended with the old session, and arms the new one', () => {
    const r = rig({ [OLD]: cfg }, [])
    r.feed.pushed(msg({ restartOf: OLD, status: 'working' }))
    expect(r.store).toEqual({ [ACP]: cfg })
    expect(r.calls).toEqual([`set ${ACP}`, `delete ${OLD}`, `register ${ACP} chat`, `busy ${ACP} true`])
  })

  it('restartOf with no schedule on the old session does nothing to the scheduler', () => {
    const r = rig()
    r.feed.pushed(msg({ restartOf: OLD }))
    expect(r.calls).toEqual([])
  })

  it('a later push of the restarted session does not move anything again', () => {
    const r = rig({ [OLD]: cfg }, [OLD])
    r.feed.pushed(msg({ restartOf: OLD }))
    r.calls.length = 0
    r.feed.pushed(msg({ restartOf: OLD, status: 'working' }))
    expect(r.calls).toEqual([`busy ${ACP} true`])
  })

  it('working is busy, idle is free, waiting with a permission prompt is busy', () => {
    const r = rig({}, [ACP])
    r.feed.pushed(msg({ status: 'working' }))
    r.feed.pushed(msg({ status: 'idle' }))
    r.feed.pushed(msg({ status: 'waiting', prompt: 'permission' }))
    expect(r.calls).toEqual([`busy ${ACP} true`, `busy ${ACP} false`, `busy ${ACP} true`])
  })

  it('ended reaches handleExit, and the saved schedule stays', () => {
    const r = rig({ [ACP]: cfg }, [ACP])
    r.feed.pushed(msg({ status: 'ended' }))
    expect(r.calls).toEqual([`exit ${ACP}`])
    expect(r.store).toEqual({ [ACP]: cfg })
  })

  it('stateOf answers what was last pushed, null once ended, and seeds a schedule registered afterwards', () => {
    const r = rig()
    expect(r.feed.stateOf(ACP)).toBeNull()
    r.feed.pushed(msg({ status: 'idle' }))
    expect(r.feed.stateOf(ACP)).toEqual({ state: 'waiting', prompt: null, alive: true })
    const calls: string[] = []
    const scheduler = {
      registerAgent: (id: string, _c: ScheduleConfig, kind: string) => void calls.push(`register ${id} ${kind}`),
      handleBusy: (id: string, busy: boolean) => void calls.push(`busy ${id} ${busy}`)
    }
    const cmd = { rule: { kind: 'interval', minutes: 5 }, command: 'go' }
    expect(registerAgentSchedule({ scheduler, lastState: (id, k) => (k === 'chat' ? r.feed.stateOf(id) : null) }, ACP, cmd, 'chat')).toBe(true)
    expect(calls).toEqual([`register ${ACP} chat`, `busy ${ACP} false`])
    r.feed.pushed(msg({ status: 'ended' }))
    expect(r.feed.stateOf(ACP)).toBeNull()
  })
})

describe('a schedule moved by an agent chat restart, on the real scheduler', () => {
  const OLD = 'acp_0ddba11ba11d'
  const cfg: ScheduleConfig = { rule: { kind: 'interval', minutes: 5 }, command: 'go' }
  const push = (o: Record<string, unknown>) => ({ t: 'acp-session-state', id: ACP, status: 'idle', prompt: null, title: 'T', name: 'OpenCode', cwd: 'D:/p', slack: false, ...o })

  it('is turned off under its new id: nothing stays saved and the next push does not re-arm it', () => {
    const store: Record<string, ScheduleConfig> = {}
    const scheduler = new SchedulerCoordinator({
      deliver: async () => {},
      readStatusPayload: async () => null,
      send: () => {},
      log: () => {},
      persistConfig: (k, c) => void (store[k] = c),
      deleteConfig: (k) => void delete store[k]
    })
    const feed = createAcpScheduleFeed({
      scheduler,
      savedConfig: (id) => store[id] ?? null,
      saveConfig: (id, c) => void (store[id] = c),
      deleteConfig: (id) => void delete store[id]
    })
    scheduler.registerAgent(OLD, cfg, 'chat')
    expect(Object.keys(store)).toEqual([OLD])
    feed.pushed(push({ restartOf: OLD }))
    expect(Object.keys(store)).toEqual([ACP])
    expect(scheduler.stateOf(ACP)).not.toBeNull()
    scheduler.disable(ACP)
    expect(store).toEqual({})
    feed.pushed(push({ restartOf: OLD, status: 'working' }))
    expect(scheduler.stateOf(ACP)).toBeNull()
    scheduler.stop()
  })
})
